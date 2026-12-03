"""REST routes for local research history."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response

from investagent.database import history_database_path
from investagent.history_repository import ResearchHistoryRepository
from investagent.history_schemas import (
    DEFAULT_HISTORY_LIMIT,
    MAX_HISTORY_LIMIT,
    MAX_HISTORY_OFFSET,
    ResearchEntry,
    ResearchHistoryPage,
    SaveResearchEntry,
)

router = APIRouter(
    prefix="/api/v1/research/history",
    tags=["research history"],
    responses={503: {"description": "Research history database is unavailable."}},
)


def get_history_repository() -> ResearchHistoryRepository:
    return ResearchHistoryRepository(history_database_path())


HistoryRepository = Annotated[ResearchHistoryRepository, Depends(get_history_repository)]
_NOT_FOUND = {404: {"description": "Research history entry not found."}}


@router.post("", status_code=201)
def save_history_entry(
    submission: SaveResearchEntry, repository: HistoryRepository
) -> ResearchEntry:
    return repository.save(submission)


@router.get("")
def list_history_entries(
    repository: HistoryRepository,
    limit: Annotated[int, Query(ge=1, le=MAX_HISTORY_LIMIT)] = DEFAULT_HISTORY_LIMIT,
    offset: Annotated[int, Query(ge=0, le=MAX_HISTORY_OFFSET)] = 0,
) -> ResearchHistoryPage:
    return ResearchHistoryPage(
        items=repository.list(limit=limit, offset=offset), limit=limit, offset=offset
    )


@router.get("/{entry_id}", responses=_NOT_FOUND)
def get_history_entry(entry_id: UUID, repository: HistoryRepository) -> ResearchEntry:
    entry = repository.get(entry_id)
    if entry is None:
        raise HTTPException(status_code=404, detail="Research history entry not found.")
    return entry


@router.delete("/{entry_id}", status_code=204, responses=_NOT_FOUND)
def delete_history_entry(entry_id: UUID, repository: HistoryRepository) -> Response:
    if not repository.delete(entry_id):
        raise HTTPException(status_code=404, detail="Research history entry not found.")
    return Response(status_code=204)
