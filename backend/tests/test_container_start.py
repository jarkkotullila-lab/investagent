import fcntl
import os
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config

import container_start
from container_start import LOCK_NAME, MARKER_NAME, start


@pytest.fixture
def database(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.chdir(Path(container_start.__file__).resolve().parent)
    monkeypatch.setenv("INVESTAGENT_AI_PROVIDER", "disabled")
    directory = tmp_path / "mount"
    directory.mkdir(mode=0o700)
    db = directory / "investagent.sqlite3"
    monkeypatch.setenv("INVESTAGENT_DATABASE_PATH", str(db))
    monkeypatch.setattr(os, "execv", lambda *_: None)
    previous = os.umask(0o077)
    try:
        yield db
    finally:
        os.umask(previous)


def test_fresh_directory_and_repeat_start_preserve_private_files(database: Path) -> None:
    start(database)
    marker = database.parent / MARKER_NAME
    lock = database.parent / LOCK_NAME
    before = {path.name: path.stat().st_ino for path in (database, marker, lock)}
    assert database.stat().st_mode & 0o777 == lock.stat().st_mode & 0o777 == 0o600
    assert marker.stat().st_mode & 0o777 == database.parent.stat().st_mode & 0o777 == 0o700
    start(database)
    assert {path.name: path.stat().st_ino for path in (database, marker, lock)} == before


def test_native_layout_rejected_before_migration_and_explicit_snapshot_adoption(
    database: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    command.upgrade(Config("alembic.ini"), "head")
    original = database.read_bytes()
    migration = command.upgrade
    calls: list[str] = []

    def spy(config, revision):
        calls.append(revision)
        migration(config, revision)

    monkeypatch.setattr(command, "upgrade", spy)
    with pytest.raises(ValueError, match="Unrecognized history directory"):
        start(database)
    assert calls == []
    assert database.read_bytes() == original
    assert not (database.parent / MARKER_NAME).exists()
    assert {path.name for path in database.parent.iterdir()} == {database.name, LOCK_NAME}
    start(database, adopt=True)
    assert calls == []
    assert database.read_bytes() == original
    start(database)
    assert calls == ["head"]


@pytest.mark.parametrize("kind", ["sidecar", "invalid", "hardlink"])
def test_failed_adoption_cannot_publish_marker(database: Path, tmp_path: Path, kind: str) -> None:
    if kind == "invalid":
        database.write_bytes(b"synthetic invalid snapshot")
    else:
        command.upgrade(Config("alembic.ini"), "head")
        if kind == "sidecar":
            database.with_suffix(".sqlite3-wal").touch()
        else:
            (tmp_path / "original.sqlite3").hardlink_to(database)
    original = database.read_bytes()
    with pytest.raises(ValueError):
        start(database, adopt=True)
    assert database.read_bytes() == original and not (database.parent / MARKER_NAME).exists()


@pytest.mark.parametrize("kind", ["file", "symlink", "nonempty", "wrong-mode", "orphan-sidecar"])
def test_marker_and_mount_state_checked_before_database_access(
    database: Path,
    monkeypatch: pytest.MonkeyPatch,
    kind: str,
) -> None:
    marker = database.parent / MARKER_NAME
    if kind == "symlink":
        marker.symlink_to(database.parent, target_is_directory=True)
    elif kind == "file":
        marker.touch()
    else:
        marker.mkdir()
        if kind == "nonempty":
            (marker / "unexpected").touch()
        if kind == "wrong-mode":
            marker.chmod(0o755)
        if kind == "orphan-sidecar":
            database.with_suffix(".sqlite3-wal").touch()

    def fail_on_migration(*_):
        pytest.fail("Migration started before directory validation.")

    monkeypatch.setattr(command, "upgrade", fail_on_migration)
    with pytest.raises(ValueError):
        start(database)
    assert not database.exists()


def test_interrupted_initialization_preserves_lock_and_allows_restart(
    database: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    marker = database.parent / MARKER_NAME
    lock = database.parent / LOCK_NAME
    with monkeypatch.context() as patch:
        original_mkdir = Path.mkdir

        def interrupt_marker(path, *args, **kwargs):
            if path == marker:
                raise KeyboardInterrupt
            original_mkdir(path, *args, **kwargs)

        patch.setattr(Path, "mkdir", interrupt_marker)
        with pytest.raises(KeyboardInterrupt):
            start(database)
    inode = lock.stat().st_ino
    assert not marker.exists() and not database.exists()

    with monkeypatch.context() as patch:

        def interrupt_migration(*_):
            raise KeyboardInterrupt

        patch.setattr(command, "upgrade", interrupt_migration)
        with pytest.raises(KeyboardInterrupt):
            start(database)
    assert marker.is_dir() and not database.exists()
    start(database)
    assert database.exists() and lock.stat().st_ino == inode


def test_competing_start_rejected_while_lock_is_inherited_by_server(
    database: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    lock = database.parent / LOCK_NAME

    def serve(_path, _args):
        matching_fds = []
        # The second open must conflict even in this process because flock
        # follows the open file description, which also survives exec.
        with lock.open("r+") as other:
            with pytest.raises(BlockingIOError):
                fcntl.flock(other, fcntl.LOCK_EX | fcntl.LOCK_NB)
            for fd in range(other.fileno()):
                try:
                    if os.path.samestat(os.fstat(fd), lock.stat()) and os.get_inheritable(fd):
                        matching_fds.append(fd)
                except OSError:
                    pass
        assert matching_fds
        with pytest.raises(ValueError, match="Another container is using"):
            start(database)

    monkeypatch.setattr(os, "execv", serve)
    start(database)
    with lock.open("r+") as other:
        fcntl.flock(other, fcntl.LOCK_EX | fcntl.LOCK_NB)


def test_insecure_existing_permissions_are_not_changed(database: Path) -> None:
    marker = database.parent / MARKER_NAME
    marker.mkdir()
    database.touch()
    database.chmod(0o644)
    with pytest.raises(ValueError, match="0600"):
        start(database)
    assert database.stat().st_mode & 0o777 == 0o644
