"""SQLAlchemy mapping for saved research and caller-supplied provenance."""

from datetime import datetime
from uuid import UUID

from sqlalchemy import JSON, DateTime, Index, String, Uuid
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


class Base(DeclarativeBase):
    pass


class ResearchEntryRow(Base):
    __tablename__ = "research_entries"

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    company_name: Mapped[str] = mapped_column(String(200))
    # Store UTC without an offset, including on SQLite. The API adds it back.
    created_at: Mapped[datetime] = mapped_column(DateTime)
    sources: Mapped[list[dict[str, str]]] = mapped_column(JSON)
    analysis: Mapped[dict[str, object]] = mapped_column(JSON)
    submitted_provenance: Mapped[dict[str, str | None] | None] = mapped_column(
        JSON(none_as_null=True)
    )

    __table_args__ = (Index("ix_research_entries_created_at_id", created_at.desc(), id.desc()),)
