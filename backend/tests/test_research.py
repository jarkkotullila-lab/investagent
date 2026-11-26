import asyncio
from unittest.mock import Mock

import httpx
import pytest
from pydantic import ValidationError

from investagent.main import app, get_research_provider_factory
from investagent.schemas import ResearchAnalyzeRequest, ResearchAnalyzeResponse

VALID_REQUEST = {
    "company_name": "Example Corporation",
    "sources": [
        {
            "source_id": "synthetic-source-1",
            "text": "Synthetic research note for API contract testing.",
        }
    ],
}


async def _post_research_response(payload: dict[str, object]) -> httpx.Response:
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://testserver",
    ) as client:
        return await client.post("/api/v1/research/analyze", json=payload)


def _post_research(payload: dict[str, object]) -> httpx.Response:
    return asyncio.run(_post_research_response(payload))


def _request_with_source(**changes: str) -> dict[str, object]:
    return {**VALID_REQUEST, "sources": [{**VALID_REQUEST["sources"][0], **changes}]}


def _request_with_source_lengths(*lengths: int) -> dict[str, object]:
    return {
        **VALID_REQUEST,
        "sources": [
            {"source_id": f"source-{index}", "text": "x" * length}
            for index, length in enumerate(lengths)
        ],
    }


def test_research_request_accepts_company_and_sources() -> None:
    request = ResearchAnalyzeRequest.model_validate(VALID_REQUEST)

    assert request.company_name == "Example Corporation"
    assert request.sources[0].source_id == "synthetic-source-1"


def test_research_request_preserves_source_ids_and_text() -> None:
    payload = {
        "company_name": " Example Corporation ",
        "sources": [
            {"source_id": " source-1 ", "text": "  Synthetic note.\n"},
            {"source_id": "source-1", "text": "\tAnother synthetic note. "},
        ],
    }

    assert ResearchAnalyzeRequest.model_validate(payload).model_dump() == {
        **payload,
        "company_name": "Example Corporation",
    }


def test_research_request_accepts_padded_company_name_at_raw_length_limit() -> None:
    company_name = "a" * 198
    request = ResearchAnalyzeRequest.model_validate(
        {**VALID_REQUEST, "company_name": f" {company_name} "}
    )

    assert request.company_name == company_name


@pytest.mark.parametrize(
    "payload",
    [
        {**VALID_REQUEST, "company_name": "😀" * 200},
        _request_with_source(source_id="a" * 200),
        _request_with_source_lengths(*([1] * 10)),
        _request_with_source_lengths(12_000, 12_000),
    ],
    ids=["company-name", "source-id", "source-count", "individual-and-combined-text"],
)
def test_research_request_accepts_exact_limits(payload: dict[str, object]) -> None:
    assert ResearchAnalyzeRequest.model_validate(payload).model_dump() == payload


@pytest.mark.parametrize(
    ("payload", "location"),
    [
        ({**VALID_REQUEST, "company_name": ""}, ["company_name"]),
        ({**VALID_REQUEST, "company_name": " \t\n"}, ["company_name"]),
        ({**VALID_REQUEST, "company_name": "😀" * 201}, ["company_name"]),
        ({**VALID_REQUEST, "company_name": "😀" * 200 + " "}, ["company_name"]),
        ({**VALID_REQUEST, "sources": []}, ["sources"]),
        (_request_with_source_lengths(*([1] * 11)), ["sources"]),
        (_request_with_source(source_id=""), ["sources", 0, "source_id"]),
        (_request_with_source(source_id=" \t\n"), ["sources", 0, "source_id"]),
        (_request_with_source(source_id="a" * 201), ["sources", 0, "source_id"]),
        (_request_with_source(text=""), ["sources", 0, "text"]),
        (_request_with_source(text=" \t\n"), ["sources", 0, "text"]),
        (_request_with_source_lengths(12_001), ["sources", 0, "text"]),
        (_request_with_source_lengths(12_000, 12_000, 1), []),
    ],
    ids=[
        "empty-company", "blank-company", "long-company", "long-padded-company",
        "empty-sources", "too-many-sources",
        "empty-id", "blank-id", "long-id", "empty-text", "blank-text", "long-text",
        "long-combined-text",
    ],
)
def test_research_analyze_rejects_invalid_requests_before_resolving_provider(
    payload: dict[str, object], location: list[str | int], monkeypatch: pytest.MonkeyPatch
) -> None:
    provider_factory = Mock(side_effect=AssertionError("Provider must not be resolved"))
    monkeypatch.setitem(
        app.dependency_overrides, get_research_provider_factory, lambda: provider_factory
    )

    response = _post_research(payload)

    assert response.status_code == 422
    assert response.json()["detail"][0]["loc"] == ["body", *location]
    provider_factory.assert_not_called()


@pytest.mark.parametrize(
    ("source_text_lengths", "expected_detail"),
    [
        (
            [12_001],
            {
                "loc": ["body", "sources", 0, "text"],
                "type": "string_too_long",
                "msg": "String should have at most 12000 characters",
            },
        ),
        (
            [12_000, 12_000, 1],
            {
                "loc": ["body"],
                "type": "value_error",
                "msg": "Value error, combined source text must be at most 24000 characters",
            },
        ),
    ],
    ids=["field-limit", "aggregate-limit"],
)
def test_research_validation_errors_exclude_submitted_values(
    source_text_lengths: list[int],
    expected_detail: dict[str, object],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    marker = "SYNTHETIC_PRIVATE_RESEARCH_MARKER"
    payload = {
        "company_name": f"{marker}-company",
        "sources": [
            {
                "source_id": f"{marker}-source-{index}",
                "text": marker.ljust(length, "x") if index == 0 else "x" * length,
            }
            for index, length in enumerate(source_text_lengths)
        ],
    }
    provider_factory = Mock(side_effect=AssertionError("Provider must not be resolved"))
    monkeypatch.setitem(
        app.dependency_overrides, get_research_provider_factory, lambda: provider_factory
    )

    response = _post_research(payload)

    assert response.status_code == 422
    assert response.json() == {"detail": [expected_detail]}
    assert marker not in response.text
    provider_factory.assert_not_called()


def test_research_request_rejects_duplicate_source_ids() -> None:
    invalid_request = {
        **VALID_REQUEST,
        "sources": [
            {"source_id": "duplicate", "text": "Synthetic note one."},
            {"source_id": "duplicate", "text": "Synthetic note two."},
        ],
    }

    with pytest.raises(ValidationError, match="source IDs must be unique"):
        ResearchAnalyzeRequest.model_validate(invalid_request)


def test_research_response_model_matches_contract() -> None:
    response = ResearchAnalyzeResponse(
        company_name="Example Corporation",
        summary="Synthetic summary.",
        opportunities=[],
        risks=[],
        source_references=["synthetic-source-1"],
    )

    assert response.model_dump() == {
        "company_name": "Example Corporation",
        "summary": "Synthetic summary.",
        "opportunities": [],
        "risks": [],
        "source_references": ["synthetic-source-1"],
    }


def test_research_analyze_returns_501_when_ai_is_disabled(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("INVESTAGENT_AI_PROVIDER", "disabled")
    response = _post_research(VALID_REQUEST)

    assert response.status_code == 501
    assert response.json() == {"detail": "Research analysis is not implemented yet."}


def test_research_analyze_rejects_duplicate_source_ids(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("INVESTAGENT_AI_PROVIDER", "invalid-provider")
    invalid_request = {
        **VALID_REQUEST,
        "sources": [
            {"source_id": "duplicate", "text": "Synthetic note one."},
            {"source_id": "duplicate", "text": "Synthetic note two."},
        ],
    }

    response = _post_research(invalid_request)

    assert response.status_code == 422
    assert "source IDs must be unique" in response.json()["detail"][0]["msg"]
