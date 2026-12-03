"""Validated inputs and outputs for explicit saves and history reads."""

from datetime import datetime
from typing import Self
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator

from investagent.research_validation import validate_analysis_for_request
from investagent.schemas import ResearchAnalyzeRequest, ResearchAnalyzeResponse, ResearchSource

DEFAULT_HISTORY_LIMIT = 20
MAX_HISTORY_LIMIT = 100
MAX_HISTORY_OFFSET = 2_147_483_647


class SubmittedProvenance(BaseModel):
    """Optional caller metadata. The server does not verify its origin."""

    model_config = ConfigDict(extra="forbid")
    provider: str | None = Field(default=None, min_length=1, max_length=200)
    model: str | None = Field(default=None, min_length=1, max_length=200)
    prompt_version: str | None = Field(default=None, min_length=1, max_length=200)


class SaveResearchEntry(BaseModel):
    model_config = ConfigDict(extra="forbid")
    request: ResearchAnalyzeRequest
    analysis: ResearchAnalyzeResponse
    submitted_provenance: SubmittedProvenance | None = None

    @model_validator(mode="after")
    def check_analysis(self) -> Self:
        validate_analysis_for_request(self.request, self.analysis)
        return self


class ResearchEntrySummary(BaseModel):
    id: UUID
    company_name: str
    created_at: datetime
    submitted_provenance: SubmittedProvenance | None


class ResearchEntry(ResearchEntrySummary):
    sources: list[ResearchSource]
    analysis: ResearchAnalyzeResponse


class ResearchHistoryPage(BaseModel):
    items: list[ResearchEntrySummary]
    limit: int
    offset: int
