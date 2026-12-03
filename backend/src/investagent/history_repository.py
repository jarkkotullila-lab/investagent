"""Database operations for explicitly saved research."""

from datetime import UTC, datetime
from pathlib import Path
from uuid import UUID, uuid4

from sqlalchemy import delete, select

from investagent.database import history_transaction
from investagent.history_models import ResearchEntryRow
from investagent.history_schemas import ResearchEntry, ResearchEntrySummary, SaveResearchEntry


class ResearchHistoryRepository:
    def __init__(self, path: Path) -> None:
        self._path = path

    def save(self, submission: SaveResearchEntry) -> ResearchEntry:
        provenance = submission.submitted_provenance
        row = ResearchEntryRow(
            id=uuid4(),
            company_name=submission.request.company_name,
            created_at=datetime.now(UTC).replace(tzinfo=None),
            sources=[source.model_dump(mode="json") for source in submission.request.sources],
            analysis=submission.analysis.model_dump(mode="json"),
            submitted_provenance=provenance.model_dump(mode="json") if provenance else None,
        )
        with history_transaction(self._path) as session:
            session.add(row)
            return self._entry(row)

    def get(self, entry_id: UUID) -> ResearchEntry | None:
        with history_transaction(self._path) as session:
            row = session.get(ResearchEntryRow, entry_id)
            return self._entry(row) if row is not None else None

    def list(self, *, limit: int, offset: int) -> list[ResearchEntrySummary]:
        statement = (
            select(
                ResearchEntryRow.id,
                ResearchEntryRow.company_name,
                ResearchEntryRow.created_at,
                ResearchEntryRow.submitted_provenance,
            )
            .order_by(ResearchEntryRow.created_at.desc(), ResearchEntryRow.id.desc())
            .limit(limit)
            .offset(offset)
        )
        with history_transaction(self._path) as session:
            return [
                ResearchEntrySummary(
                    id=entry_id,
                    company_name=company_name,
                    created_at=created_at.replace(tzinfo=UTC),
                    submitted_provenance=provenance,
                )
                for entry_id, company_name, created_at, provenance in session.execute(statement)
            ]

    def delete(self, entry_id: UUID) -> bool:
        statement = (
            delete(ResearchEntryRow)
            .where(ResearchEntryRow.id == entry_id)
            .returning(ResearchEntryRow.id)
        )
        with history_transaction(self._path) as session:
            return session.scalar(statement) is not None

    @staticmethod
    def _entry(row: ResearchEntryRow) -> ResearchEntry:
        return ResearchEntry(
            id=row.id,
            company_name=row.company_name,
            created_at=row.created_at.replace(tzinfo=UTC),
            sources=row.sources,
            analysis=row.analysis,
            submitted_provenance=row.submitted_provenance,
        )
