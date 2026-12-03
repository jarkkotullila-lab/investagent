"""SQLite connections and transaction ownership for research history."""

import os
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

from sqlalchemy import URL, Engine, create_engine
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

_PROJECT_ROOT = Path(__file__).resolve().parents[3]
_DEFAULT_DATABASE_PATH = _PROJECT_ROOT / "data" / "private" / "investagent.sqlite3"


class HistoryStorageUnavailable(RuntimeError):
    """History storage could not complete an operation."""


def history_database_path() -> Path:
    configured_path = os.getenv("INVESTAGENT_DATABASE_PATH")
    if configured_path is None:
        return _DEFAULT_DATABASE_PATH
    return _PROJECT_ROOT / configured_path


def _create_private_database_directory(path: Path) -> None:
    try:
        path.mkdir(mode=0o700, exist_ok=True)
    except FileNotFoundError:
        _create_private_database_directory(path.parent)
        path.mkdir(mode=0o700, exist_ok=True)


def _prepare_migration_path(path: Path) -> None:
    _create_private_database_directory(path.parent)
    if os.name == "posix":
        # SQLite inherits the database mode for its journal and WAL sidecars.
        try:
            descriptor = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        except FileExistsError:
            return
        os.close(descriptor)


def create_history_engine(path: Path, *, for_migration: bool = False) -> Engine:
    connect_args = {"timeout": 2}
    if for_migration:
        _prepare_migration_path(path)
        # sqlite3's legacy mode does not start a transaction for DDL.
        connect_args["autocommit"] = False
        url = URL.create("sqlite+pysqlite", database=str(path))
    else:
        # SQLite's read/write-only mode lets Alembic own file creation.
        url = URL.create(
            "sqlite+pysqlite",
            database=path.as_uri(),
            query={"mode": "rw", "uri": "true"},
        )
    return create_engine(url, hide_parameters=True, connect_args=connect_args)


@contextmanager
def history_transaction(path: Path) -> Iterator[Session]:
    try:
        engine = create_history_engine(path)
        try:
            with Session(engine) as session, session.begin():
                yield session
        finally:
            engine.dispose()
    except (SQLAlchemyError, OSError, ValueError):
        raise HistoryStorageUnavailable("Research history database is unavailable.") from None
