import asyncio
from collections.abc import Callable

import httpx
import pytest

from investagent.main import app, get_ai_provider
from investagent.ollama import OllamaProvider

CONFIGURED_MODEL = "qwen2.5:3b"


def _provider(handler: Callable[[httpx.Request], httpx.Response]) -> OllamaProvider:
    return OllamaProvider(
        base_url="http://127.0.0.1:11434",
        model=CONFIGURED_MODEL,
        timeout=120,
        transport=httpx.MockTransport(handler),
    )


async def _get_ai_status() -> httpx.Response:
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://testserver",
    ) as client:
        return await client.get("/api/v1/ai/status")


def _request_ai_status(
    provider: OllamaProvider | None,
    monkeypatch: pytest.MonkeyPatch,
) -> httpx.Response:
    monkeypatch.setitem(app.dependency_overrides, get_ai_provider, lambda: provider)
    return asyncio.run(_get_ai_status())


def test_ai_status_reports_disabled_provider(monkeypatch: pytest.MonkeyPatch) -> None:
    response = _request_ai_status(None, monkeypatch)

    assert response.status_code == 200
    assert response.json() == {"status": "disabled", "model": None}


def test_ai_status_reports_unavailable_ollama(monkeypatch: pytest.MonkeyPatch) -> None:
    def unavailable(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("private connection detail", request=request)

    response = _request_ai_status(_provider(unavailable), monkeypatch)

    assert response.status_code == 200
    assert response.json() == {
        "status": "ollama_unavailable",
        "model": CONFIGURED_MODEL,
    }
    assert "private connection detail" not in response.text


def test_ai_status_reports_missing_configured_model(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    provider = _provider(
        lambda request: httpx.Response(
            200,
            json={"models": [{"name": "other-model:1b"}]},
        )
    )

    response = _request_ai_status(provider, monkeypatch)

    assert response.status_code == 200
    assert response.json() == {
        "status": "model_unavailable",
        "model": CONFIGURED_MODEL,
    }


def test_ai_status_reports_available_configured_model(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def handle(request: httpx.Request) -> httpx.Response:
        assert request.method == "GET"
        assert request.url.path == "/api/tags"
        return httpx.Response(
            200,
            json={"models": [{"name": CONFIGURED_MODEL}, {"name": "other-model:1b"}]},
        )

    response = _request_ai_status(_provider(handle), monkeypatch)

    assert response.status_code == 200
    assert response.json() == {
        "status": "model_available",
        "model": CONFIGURED_MODEL,
    }


def test_ai_status_reports_timeout_as_ollama_unavailable(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def timeout(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("private timeout detail", request=request)

    response = _request_ai_status(_provider(timeout), monkeypatch)

    assert response.status_code == 200
    assert response.json() == {
        "status": "ollama_unavailable",
        "model": CONFIGURED_MODEL,
    }
    assert "private timeout detail" not in response.text


def test_ai_status_reports_malformed_metadata_as_ollama_unavailable(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    provider = _provider(lambda request: httpx.Response(200, content=b"not JSON"))

    response = _request_ai_status(provider, monkeypatch)

    assert response.status_code == 200
    assert response.json() == {
        "status": "ollama_unavailable",
        "model": CONFIGURED_MODEL,
    }
