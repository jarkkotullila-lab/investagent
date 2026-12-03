import os
import sqlite3
import stat
from contextlib import closing
from datetime import UTC, datetime, timedelta
from pathlib import Path
from unittest.mock import AsyncMock, Mock
from uuid import UUID, uuid4

import httpx
import pytest
from alembic import command
from alembic.config import Config
from alembic.runtime.migration import MigrationContext
from sqlalchemy import inspect, select, text, update

from investagent.database import (
    HistoryStorageUnavailable,
    create_history_engine,
    history_database_path,
    history_transaction,
)
from investagent.history_models import ResearchEntryRow
from investagent.history_repository import ResearchHistoryRepository
from investagent.history_schemas import SaveResearchEntry
from investagent.main import app, get_research_provider_factory

HISTORY_URL = "/api/v1/research/history"
ANALYZE_URL = "/api/v1/research/analyze"
PRIVATE_MARKER = "SYNTHETIC_PRIVATE_HISTORY_MARKER"
ALEMBIC_CONFIG = Path(__file__).resolve().parents[1] / "alembic.ini"


def _migrate() -> None:
    command.upgrade(Config(str(ALEMBIC_CONFIG)), "head")


@pytest.fixture(autouse=True)
def isolated_database_path(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    path = tmp_path / "synthetic history ? test.sqlite3"
    monkeypatch.setenv("INVESTAGENT_DATABASE_PATH", str(path))
    return path


@pytest.fixture
def database_path(isolated_database_path: Path) -> Path:
    _migrate()
    return isolated_database_path


@pytest.fixture
def payload() -> dict:
    return {
        "request": {
            "company_name": " Example Corporation ",
            "sources": [{"source_id": " source-1 ", "text": f"  {PRIVATE_MARKER}\n"}],
        },
        "analysis": {
            "company_name": "Example Corporation",
            "summary": "Synthetic analysis.",
            "opportunities": [],
            "risks": [],
            "source_references": [" source-1 "],
        },
    }


@pytest.fixture
def anyio_backend() -> str:
    return "asyncio"


@pytest.fixture
async def client():
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1"
    ) as api_client:
        yield api_client


def test_migration_creates_expected_schema_and_can_rerun(database_path: Path) -> None:
    _migrate()
    command.check(Config(str(ALEMBIC_CONFIG)))
    engine = create_history_engine(database_path)
    try:
        inspector = inspect(engine)
        assert set(inspector.get_table_names()) == {"alembic_version", "research_entries"}
        assert inspector.get_pk_constraint("research_entries")["constrained_columns"] == ["id"]
        assert {
            column["name"]: column["nullable"]
            for column in inspector.get_columns("research_entries")
        } == {
            "id": False,
            "company_name": False,
            "created_at": False,
            "sources": False,
            "analysis": False,
            "submitted_provenance": True,
        }
        assert inspector.get_indexes("research_entries")[0]["column_names"] == [
            "created_at",
            "id",
        ]
    finally:
        engine.dispose()


def test_failed_migration_rolls_back_schema_and_revision(
    isolated_database_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    run_migrations = MigrationContext.run_migrations

    def fail_before_commit(context: MigrationContext) -> None:
        run_migrations(context)
        assert context.connection is not None
        assert "research_entries" in inspect(context.connection).get_table_names()
        assert context.connection.scalar(text("SELECT version_num FROM alembic_version")) == (
            "0001_research_history"
        )
        raise RuntimeError("Injected migration failure before commit.")

    with monkeypatch.context() as scoped:
        scoped.setattr(MigrationContext, "run_migrations", fail_before_commit)
        with pytest.raises(RuntimeError, match="Injected migration failure"):
            _migrate()

    engine = create_history_engine(isolated_database_path)
    try:
        with engine.connect() as connection:
            assert inspect(connection).get_table_names() == []
            assert MigrationContext.configure(connection).get_current_heads() == ()

        _migrate()
        _migrate()
        with engine.connect() as connection:
            assert MigrationContext.configure(connection).get_current_heads() == (
                "0001_research_history",
            )
    finally:
        engine.dispose()


@pytest.mark.skipif(os.name != "posix", reason="POSIX filesystem permission bits required")
def test_migration_creates_private_database_and_sqlite_sidecars(
    tmp_path: Path, payload: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = tmp_path / "new-parent" / "new-private-directory" / "history.sqlite3"
    monkeypatch.setenv("INVESTAGENT_DATABASE_PATH", str(path))
    old_umask = os.umask(0)
    try:
        _migrate()
        assert stat.S_IMODE(path.parent.parent.stat().st_mode) == 0o700
        assert stat.S_IMODE(path.parent.stat().st_mode) == 0o700
        assert stat.S_IMODE(path.stat().st_mode) == 0o600

        ResearchHistoryRepository(path).save(SaveResearchEntry.model_validate(payload))
        with closing(sqlite3.connect(path)) as connection:
            connection.execute("UPDATE research_entries SET company_name = 'Synthetic update'")
            assert stat.S_IMODE(path.with_suffix(".sqlite3-journal").stat().st_mode) & 0o077 == 0
            connection.rollback()
            assert connection.execute("PRAGMA journal_mode=WAL").fetchone() == ("wal",)
            connection.execute("UPDATE research_entries SET company_name = 'Synthetic update'")
            for suffix in (".sqlite3-wal", ".sqlite3-shm"):
                assert stat.S_IMODE(path.with_suffix(suffix).stat().st_mode) & 0o077 == 0
            connection.rollback()
    finally:
        os.umask(old_umask)


@pytest.mark.skipif(os.name != "posix", reason="POSIX filesystem permission bits required")
def test_migration_preserves_existing_directory_and_database_modes(
    isolated_database_path: Path,
) -> None:
    directory = isolated_database_path.parent
    directory.chmod(0o750)
    isolated_database_path.touch()
    isolated_database_path.chmod(0o640)

    _migrate()

    assert stat.S_IMODE(directory.stat().st_mode) == 0o750
    assert stat.S_IMODE(isolated_database_path.stat().st_mode) == 0o640


def test_database_paths_do_not_depend_on_cwd(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    project_root = ALEMBIC_CONFIG.parents[1]
    monkeypatch.delenv("INVESTAGENT_DATABASE_PATH", raising=False)
    monkeypatch.chdir(tmp_path)
    assert history_database_path() == project_root / "data/private/investagent.sqlite3"
    monkeypatch.setenv("INVESTAGENT_DATABASE_PATH", "data/private/alternate.sqlite3")
    assert history_database_path() == project_root / "data/private/alternate.sqlite3"
    monkeypatch.setenv("INVESTAGENT_DATABASE_PATH", str(tmp_path / "other.sqlite3"))
    assert history_database_path() == tmp_path / "other.sqlite3"


def test_repositories_reopen_saved_entries_and_isolate_databases(
    database_path: Path, tmp_path: Path, payload: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    repository = ResearchHistoryRepository(database_path)
    submission = SaveResearchEntry.model_validate(payload)
    assert repository.list(limit=20, offset=0) == []
    first = repository.save(submission)
    second = repository.save(submission)
    _migrate()

    reopened = ResearchHistoryRepository(database_path)
    assert first.id != second.id
    assert reopened.get(first.id) == first
    assert reopened.get(second.id) == second
    assert first.created_at.utcoffset() == timedelta(0)
    assert first.company_name == "Example Corporation"
    assert [source.model_dump() for source in first.sources] == payload["request"]["sources"]
    assert first.analysis.model_dump() == payload["analysis"]
    assert first.submitted_provenance is None

    isolated_path = tmp_path / "isolated.sqlite3"
    monkeypatch.setenv("INVESTAGENT_DATABASE_PATH", str(isolated_path))
    _migrate()
    isolated = ResearchHistoryRepository(isolated_path)
    assert isolated.list(limit=20, offset=0) == []
    assert isolated.get(first.id) is None
    assert isolated.delete(first.id) is False
    assert reopened.delete(first.id) is True
    assert reopened.get(first.id) is None
    assert reopened.get(second.id) == second


def test_failed_write_rolls_back_earlier_changes(database_path: Path, payload: dict) -> None:
    repository = ResearchHistoryRepository(database_path)
    original = repository.save(SaveResearchEntry.model_validate(payload))
    request_sources = payload["request"]["sources"]

    def row(entry_id: UUID) -> ResearchEntryRow:
        return ResearchEntryRow(
            id=entry_id,
            company_name="Example Corporation",
            created_at=datetime.now(UTC).replace(tzinfo=None),
            sources=request_sources,
            analysis=payload["analysis"],
        )

    rolled_back_id = uuid4()
    with pytest.raises(HistoryStorageUnavailable) as failure:
        with history_transaction(database_path) as session:
            session.add(row(rolled_back_id))
            session.flush()
            session.add(row(original.id))
    assert PRIVATE_MARKER not in str(failure.value)
    assert "INSERT" not in str(failure.value)
    assert database_path.name not in str(failure.value)
    with history_transaction(database_path) as session:
        assert list(session.scalars(select(ResearchEntryRow.id))) == [original.id]


def test_repository_list_orders_newest_first_with_uuid_tiebreaker(
    database_path: Path, payload: dict
) -> None:
    repository = ResearchHistoryRepository(database_path)
    submission = SaveResearchEntry.model_validate(payload)
    first, second, third = (repository.save(submission) for _ in range(3))
    with history_transaction(database_path) as session:
        session.execute(update(ResearchEntryRow).values(created_at=datetime(2026, 1, 1)))
        session.execute(
            update(ResearchEntryRow)
            .where(ResearchEntryRow.id == first.id)
            .values(created_at=datetime(2026, 1, 2))
        )

    expected_order = [first.id, *sorted([second.id, third.id], reverse=True)]
    assert [entry.id for entry in repository.list(limit=3, offset=0)] == expected_order
    assert [entry.id for entry in repository.list(limit=1, offset=1)] == expected_order[1:2]
    assert [entry.id for entry in repository.list(limit=2, offset=2)] == expected_order[2:]
    assert repository.list(limit=2, offset=3) == []


@pytest.mark.anyio
async def test_history_lifecycle_with_ai_disabled(
    client: httpx.AsyncClient, database_path: Path, payload: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("INVESTAGENT_AI_PROVIDER", "disabled")
    provider_factory_dependency = Mock(side_effect=AssertionError("History must not resolve AI"))
    monkeypatch.setitem(
        app.dependency_overrides, get_research_provider_factory, provider_factory_dependency
    )
    assert (await client.get(HISTORY_URL)).json() == {"items": [], "limit": 20, "offset": 0}
    assert (await client.get("/api/v1/ai/status")).json()["status"] == "disabled"
    payload["submitted_provenance"] = {"provider": "caller example", "model": "synthetic-model"}

    response = await client.post(HISTORY_URL, json=payload)
    assert response.status_code == 201
    saved = response.json()
    entry_url = f"{HISTORY_URL}/{saved['id']}"
    assert saved["submitted_provenance"] == {
        "provider": "caller example",
        "model": "synthetic-model",
        "prompt_version": None,
    }
    assert saved["sources"] == payload["request"]["sources"]
    assert saved["analysis"] == payload["analysis"]
    assert saved["company_name"] == "Example Corporation"
    assert datetime.fromisoformat(saved["created_at"]).utcoffset() == timedelta(0)
    assert UUID(saved["id"]).version == 4

    listing = await client.get(HISTORY_URL, params={"limit": 1, "offset": 0})
    assert listing.status_code == 200
    assert listing.json() == {
        "items": [
            {key: value for key, value in saved.items() if key not in {"sources", "analysis"}}
        ],
        "limit": 1,
        "offset": 0,
    }
    assert PRIVATE_MARKER not in listing.text
    assert (await client.get(HISTORY_URL, params={"limit": 100, "offset": 1})).json()["items"] == []
    retrieved = await client.get(entry_url)
    assert retrieved.status_code == 200
    assert retrieved.json() == saved
    deleted = await client.delete(entry_url)
    assert deleted.status_code == 204
    assert deleted.content == b""
    assert (await client.get(entry_url)).status_code == 404
    assert (await client.delete(entry_url)).status_code == 404
    provider_factory_dependency.assert_not_called()


@pytest.mark.parametrize(
    ("subject", "field", "value", "location", "error_type"),
    [
        ("request", "sources", [], ["body", "request", "sources"], "too_short"),
        ("analysis", "source_references", [PRIVATE_MARKER], ["body"], "value_error"),
        ("analysis", "source_references", [], ["body"], "value_error"),
        ("analysis", "company_name", PRIVATE_MARKER, ["body"], "value_error"),
        (
            "analysis",
            "summary",
            {PRIVATE_MARKER: "x"},
            ["body", "analysis", "summary"],
            "string_type",
        ),
        ("analysis", PRIVATE_MARKER, "x", ["body", "analysis"], "extra_forbidden"),
    ],
)
@pytest.mark.anyio
async def test_history_rejects_invalid_saves_without_reflecting_input(
    client: httpx.AsyncClient,
    database_path: Path,
    payload: dict,
    subject: str,
    field: str,
    value: object,
    location: list[str],
    error_type: str,
) -> None:
    payload[subject][field] = value
    response = await client.post(HISTORY_URL, json=payload)
    assert response.status_code == 422
    assert PRIVATE_MARKER not in response.text
    error = response.json()["detail"][0]
    assert set(error) == {"loc", "type", "msg"}
    assert error["loc"] == location
    assert error["type"] == error_type
    assert (await client.get(HISTORY_URL)).json()["items"] == []


@pytest.mark.parametrize("query", ["limit=0", "limit=101", "offset=-1", "offset=2147483648"])
@pytest.mark.anyio
async def test_history_rejects_invalid_pagination(
    client: httpx.AsyncClient, isolated_database_path: Path, query: str
) -> None:
    assert history_database_path() == isolated_database_path
    assert (await client.get(f"{HISTORY_URL}?{query}")).status_code == 422
    assert not isolated_database_path.exists()


@pytest.mark.parametrize("method", ["GET", "DELETE"])
@pytest.mark.anyio
async def test_history_rejects_invalid_ids(
    client: httpx.AsyncClient, isolated_database_path: Path, method: str
) -> None:
    assert history_database_path() == isolated_database_path
    response = await client.request(method, f"{HISTORY_URL}/{PRIVATE_MARKER}")
    assert response.status_code == 422
    assert PRIVATE_MARKER not in response.text
    assert not isolated_database_path.exists()


@pytest.mark.parametrize("host", ["localhost", "localhost:5173", "127.0.0.1:8000", "[::1]:8000"])
@pytest.mark.anyio
async def test_history_and_swagger_accept_local_hosts(
    client: httpx.AsyncClient, database_path: Path, host: str
) -> None:
    assert (await client.get(HISTORY_URL, headers={"Host": host})).status_code == 200
    assert (await client.get("/docs", headers={"Host": host})).status_code == 200


@pytest.mark.parametrize("host", ["example.invalid", "localhost.example.invalid", "127.0.0.1.evil"])
@pytest.mark.anyio
async def test_unrelated_hosts_cannot_list_read_or_delete_history(
    client: httpx.AsyncClient, database_path: Path, payload: dict, host: str
) -> None:
    saved = await client.post(HISTORY_URL, json=payload)
    assert saved.status_code == 201
    entry_url = f"{HISTORY_URL}/{saved.json()['id']}"
    for method, url in (("GET", HISTORY_URL), ("GET", entry_url), ("DELETE", entry_url)):
        rejected = await client.request(method, url, headers={"Host": host})
        assert rejected.status_code == 400
        assert PRIVATE_MARKER not in rejected.text
    assert (await client.get(entry_url)).json() == saved.json()


@pytest.mark.parametrize("initialized", [False, True])
@pytest.mark.anyio
async def test_analysis_never_saves_or_requires_database(
    client: httpx.AsyncClient,
    tmp_path: Path,
    payload: dict,
    monkeypatch: pytest.MonkeyPatch,
    initialized: bool,
) -> None:
    path = tmp_path / "unavailable-or-empty.sqlite3"
    monkeypatch.setenv("INVESTAGENT_DATABASE_PATH", str(path))
    if initialized:
        _migrate()
    response_model = SaveResearchEntry.model_validate(payload).analysis
    provider = Mock()
    provider.generate = AsyncMock(return_value=response_model.model_dump_json())
    monkeypatch.setitem(
        app.dependency_overrides, get_research_provider_factory, lambda: lambda: provider
    )

    analysis = await client.post(ANALYZE_URL, json=payload["request"])
    assert analysis.status_code == 200
    assert analysis.json() == payload["analysis"]
    provider.generate.assert_awaited_once()
    if initialized:
        assert (await client.get(HISTORY_URL)).json()["items"] == []
    else:
        assert not path.exists()
        unavailable = await client.post(HISTORY_URL, json=payload)
        assert unavailable.status_code == 503
        assert unavailable.json() == {"detail": "Research history database is unavailable."}
        assert not path.exists()
        provider.generate.assert_awaited_once()


@pytest.mark.anyio
async def test_database_error_response_and_logs_exclude_sql_path_and_research(
    client: httpx.AsyncClient,
    tmp_path: Path,
    payload: dict,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    # SQLite can connect, but the history table is missing.
    path = tmp_path / f"{PRIVATE_MARKER}.sqlite3"
    path.touch()
    monkeypatch.setenv("INVESTAGENT_DATABASE_PATH", str(path))

    result = await client.post(HISTORY_URL, json=payload)

    assert result.status_code == 503
    assert result.json() == {"detail": "Research history database is unavailable."}
    assert PRIVATE_MARKER not in result.text
    assert PRIVATE_MARKER not in caplog.text
    assert "INSERT INTO" not in caplog.text
