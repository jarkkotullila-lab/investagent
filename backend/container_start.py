"""Migrate and serve the database mounted by the Compose backend."""

import fcntl
import os
import sqlite3
import stat
import sys
from collections.abc import Iterator
from contextlib import closing, contextmanager
from pathlib import Path

from alembic import command
from alembic.config import Config
from alembic.script import ScriptDirectory
from alembic.util import CommandError

from investagent.configuration import create_ai_provider_from_environment

LOCK_NAME = ".investagent.lock"
MARKER_NAME = ".investagent-compose-v1"
SQLITE_SUFFIXES = ("", "-journal", "-wal", "-shm")


def check_private_file(path: Path) -> bool:
    try:
        info = path.lstat()
    except FileNotFoundError:
        return False
    verify_private_file(info, path.name)
    return True


def verify_private_file(info: os.stat_result, name: str) -> None:
    if (
        not stat.S_ISREG(info.st_mode)
        or stat.S_IMODE(info.st_mode) != 0o600
        or info.st_uid != os.geteuid()
        or info.st_nlink != 1
    ):
        raise ValueError(f"{name} must be a single-link regular file owned by the backend (0600).")


def verify_private_directory(path: Path) -> None:
    info = path.lstat()
    if (
        not stat.S_ISDIR(info.st_mode)
        or stat.S_IMODE(info.st_mode) != 0o700
        or info.st_uid != os.geteuid()
    ):
        raise ValueError(f"{path.name} must be a directory owned by the backend (0700).")


@contextmanager
def lock_directory(directory: Path) -> Iterator[int]:
    verify_private_directory(directory)
    lock_path = directory / LOCK_NAME
    check_private_file(lock_path)
    lock = os.open(lock_path, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    try:
        verify_private_file(os.fstat(lock), LOCK_NAME)
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise ValueError("Another container is using the history directory.") from None
        yield lock
    finally:
        os.close(lock)


def verify_snapshot(database: Path, config: Config) -> None:
    # A standalone snapshot must have no sidecars. Immutable read-only mode prevents
    # SQLite from taking locks or creating files while inspecting the snapshot.
    try:
        with closing(sqlite3.connect(database.as_uri() + "?mode=ro&immutable=1", uri=True)) as db:
            integrity = db.execute("PRAGMA quick_check").fetchall()
            revisions = db.execute("SELECT version_num FROM alembic_version").fetchall()
        scripts = ScriptDirectory.from_config(config)
        if integrity == [("ok",)] and len(revisions) == 1 and scripts.get_revision(revisions[0][0]):
            return
    except (sqlite3.Error, CommandError):
        pass
    raise ValueError("Adoption requires an intact InvestAgent SQLite snapshot with a known schema.")


def prepare_directory(database: Path, config: Config, *, adopt: bool) -> None:
    directory = database.parent
    marker = directory / MARKER_NAME
    entries = {path.name for path in directory.iterdir()} - {LOCK_NAME}
    if MARKER_NAME in entries:
        verify_private_directory(marker)
        if any(marker.iterdir()):
            raise ValueError("The Compose history marker must be empty.")
        if adopt:
            raise ValueError("The history directory is already initialized.")
        files = [database.with_name(database.name + suffix) for suffix in SQLITE_SUFFIXES]
        if entries - {MARKER_NAME, *(file.name for file in files)}:
            raise ValueError("The Compose history directory contains unexpected files.")
        present = [check_private_file(file) for file in files]
        if any(present[1:]) and not present[0]:
            raise ValueError("The history directory contains SQLite sidecars without a database.")
        return

    if adopt:
        if entries != {database.name} or not check_private_file(database):
            raise ValueError("Place only a standalone database snapshot in the new directory.")
        verify_snapshot(database, config)
    elif entries:
        raise ValueError(
            "Unrecognized history directory. Use a fresh directory or adopt a snapshot."
        )

    # mkdir publishes the versioned marker atomically. An interruption leaves
    # either an unmarked directory or a marked directory safe to start again.
    marker.mkdir(mode=0o700)


def start(database: Path, *, adopt: bool = False) -> None:
    if os.geteuid() == 0:
        raise ValueError("Set the Compose UID to a non-root account.")
    if not adopt:
        create_ai_provider_from_environment()
    config = Config("alembic.ini")
    with lock_directory(database.parent) as lock:
        prepare_directory(database, config, adopt=adopt)
        if adopt:
            return

        command.upgrade(config, "head")

        # Keep the mount lock across exec until the single Uvicorn process exits.
        os.set_inheritable(lock, True)
        os.execv(
            sys.executable,
            [
                sys.executable,
                "-m",
                "uvicorn",
                "investagent.main:app",
                "--host",
                "0.0.0.0",
                "--port",
                "8000",
                "--workers",
                "1",
                "--no-proxy-headers",
                "--no-access-log",
                "--timeout-graceful-shutdown",
                "10",
            ],
        )


if __name__ == "__main__":
    os.umask(0o077)
    try:
        if sys.argv[1:] not in ([], ["adopt-snapshot"]):
            raise ValueError("Usage: container_start.py [adopt-snapshot]")
        start(Path(os.environ["INVESTAGENT_DATABASE_PATH"]), adopt=len(sys.argv) == 2)
    except KeyError:
        sys.exit("Set INVESTAGENT_DATABASE_PATH to the database in the mounted history directory.")
    except ValueError as error:
        sys.exit(f"Could not start InvestAgent. {error}")
    except CommandError:
        sys.exit("Could not migrate research history. Check the database schema and permissions.")
    except OSError:
        sys.exit(
            "Could not access the history mount. Check its ownership, mode and Compose UID/GID."
        )
