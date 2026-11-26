from typing import Literal, Self

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

# Application limits in Unicode characters, independent of model token budgets.
MAX_COMPANY_NAME_LENGTH = 200
MAX_SOURCE_ID_LENGTH = 200
MAX_SOURCE_COUNT = 10
MAX_SOURCE_TEXT_LENGTH = 12_000
MAX_COMBINED_SOURCE_TEXT_LENGTH = 24_000
NON_BLANK_MESSAGE = "must contain a non-whitespace character"
DUPLICATE_SOURCE_IDS_MESSAGE = "source IDs must be unique"
COMBINED_SOURCE_TEXT_LIMIT_MESSAGE = (
    f"combined source text must be at most {MAX_COMBINED_SOURCE_TEXT_LENGTH} characters"
)


def _require_non_blank(value: str) -> str:
    if not value.strip():
        raise ValueError(NON_BLANK_MESSAGE)
    return value


class ResearchSource(BaseModel):
    source_id: str = Field(min_length=1, max_length=MAX_SOURCE_ID_LENGTH)
    text: str = Field(min_length=1, max_length=MAX_SOURCE_TEXT_LENGTH)

    _validate_non_blank = field_validator("source_id", "text")(_require_non_blank)


class ResearchAnalyzeRequest(BaseModel):
    company_name: str = Field(min_length=1, max_length=MAX_COMPANY_NAME_LENGTH)
    sources: list[ResearchSource] = Field(min_length=1, max_length=MAX_SOURCE_COUNT)

    @field_validator("company_name", mode="after")
    @classmethod
    def normalize_company_name(cls, value: str) -> str:
        # The field length constraint applies to the raw name before trimming.
        return _require_non_blank(value.strip())

    @model_validator(mode="after")
    def validate_sources(self) -> Self:
        source_ids = [source.source_id for source in self.sources]
        if len(source_ids) != len(set(source_ids)):
            raise ValueError(DUPLICATE_SOURCE_IDS_MESSAGE)
        if sum(len(source.text) for source in self.sources) > MAX_COMBINED_SOURCE_TEXT_LENGTH:
            raise ValueError(COMBINED_SOURCE_TEXT_LIMIT_MESSAGE)
        return self


class ResearchAnalyzeResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    company_name: str
    summary: str
    opportunities: list[str]
    risks: list[str]
    source_references: list[str]


class AIStatusResponse(BaseModel):
    status: Literal[
        "disabled",
        "ollama_unavailable",
        "model_unavailable",
        "model_available",
    ]
    model: str | None = None
