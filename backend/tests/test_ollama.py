import asyncio
import json
from collections.abc import Callable

import httpx
import pytest

from investagent.configuration import (
    AIConfigurationError,
    create_ai_provider_from_environment,
)
from investagent.main import app, get_research_provider_factory
from investagent.ollama import DOCKER_DESKTOP_OLLAMA_URL, OllamaProvider
from investagent.providers import (
    AIProviderConnectionError,
    AIProviderResponseError,
    AIProviderTimeoutError,
)
from investagent.schemas import ResearchAnalyzeResponse

VALID_REQUEST = {
    "company_name": "Example Corporation",
    "sources": [
        {
            "source_id": "source-1",
            "text": "Synthetic source content for local Ollama tests.",
        }
    ],
}

VALID_ANALYSIS = {
    "company_name": "Example Corporation",
    "summary": "A summary supported by the synthetic source.",
    "opportunities": [],
    "risks": [],
    "source_references": ["source-1"],
}


def _provider(
    handler: Callable[[httpx.Request], httpx.Response],
    *,
    timeout: float = 2.0,
) -> OllamaProvider:
    return OllamaProvider(
        base_url="http://127.0.0.1:11434",
        model="qwen2.5:3b",
        timeout=timeout,
        transport=httpx.MockTransport(handler),
    )


def _generate(provider: OllamaProvider) -> str:
    return asyncio.run(provider.generate("synthetic prompt"))


async def _post_research(payload: dict[str, object]) -> httpx.Response:
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://127.0.0.1",
    ) as client:
        return await client.post("/api/v1/research/analyze", json=payload)


def _post_research_with_provider(
    provider: OllamaProvider,
    monkeypatch: pytest.MonkeyPatch,
    payload: dict[str, object] = VALID_REQUEST,
) -> httpx.Response:
    monkeypatch.setitem(
        app.dependency_overrides, get_research_provider_factory, lambda: lambda: provider
    )
    return asyncio.run(_post_research(payload))


def _raise_timeout(request: httpx.Request) -> httpx.Response:
    raise httpx.ReadTimeout("private prompt detail", request=request)


def _raise_connection_error(request: httpx.Request) -> httpx.Response:
    raise httpx.ConnectError("private connection detail", request=request)


def test_ollama_provider_sends_non_streaming_json_request() -> None:
    def handle(request: httpx.Request) -> httpx.Response:
        assert request.method == "POST"
        assert request.url == "http://127.0.0.1:11434/api/generate"
        assert json.loads(request.content) == {
            "model": "qwen2.5:3b",
            "prompt": "synthetic prompt",
            "stream": False,
            "format": "json",
        }
        return httpx.Response(200, json={"response": json.dumps(VALID_ANALYSIS)})

    provider = _provider(handle, timeout=3.5)

    assert json.loads(_generate(provider)) == VALID_ANALYSIS
    assert provider.timeout == 3.5


@pytest.mark.parametrize(
    "body",
    [
        b"not JSON",
        b'{"done": true}',
    ],
)
def test_ollama_provider_rejects_malformed_http_responses(body: bytes) -> None:
    provider = _provider(lambda request: httpx.Response(200, content=body))

    with pytest.raises(AIProviderResponseError):
        _generate(provider)


@pytest.mark.parametrize(
    ("error_type", "expected_error"),
    [
        (httpx.ReadTimeout, AIProviderTimeoutError),
        (httpx.ConnectError, AIProviderConnectionError),
    ],
)
def test_ollama_provider_maps_transport_errors(
    error_type: type[httpx.RequestError],
    expected_error: type[Exception],
) -> None:
    def handle(request: httpx.Request) -> httpx.Response:
        raise error_type("private request detail", request=request)

    with pytest.raises(expected_error) as error:
        _generate(_provider(handle))

    assert "private request detail" not in str(error.value)


def test_ollama_provider_hides_http_error_body() -> None:
    provider = _provider(
        lambda request: httpx.Response(500, text="private server details")
    )

    with pytest.raises(AIProviderResponseError) as error:
        _generate(provider)

    assert "private server details" not in str(error.value)


def test_provider_defaults_to_disabled(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("INVESTAGENT_AI_PROVIDER", raising=False)
    monkeypatch.setenv("INVESTAGENT_OLLAMA_TIMEOUT", "invalid-but-ignored")

    assert create_ai_provider_from_environment() is None


def test_ollama_provider_uses_environment_configuration(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("INVESTAGENT_AI_PROVIDER", "ollama")
    monkeypatch.setenv("INVESTAGENT_OLLAMA_BASE_URL", "http://localhost:11435/")
    monkeypatch.setenv("INVESTAGENT_OLLAMA_MODEL", "qwen2.5:1.5b")
    monkeypatch.setenv("INVESTAGENT_OLLAMA_TIMEOUT", "17.5")

    provider = create_ai_provider_from_environment()

    assert isinstance(provider, OllamaProvider)
    assert provider.base_url == "http://localhost:11435"
    assert provider.model == "qwen2.5:1.5b"
    assert provider.timeout == 17.5


@pytest.mark.parametrize("base_url", ["https://example.com", DOCKER_DESKTOP_OLLAMA_URL])
def test_ollama_configuration_rejects_non_local_base_url(
    monkeypatch: pytest.MonkeyPatch, base_url: str,
) -> None:
    monkeypatch.setenv("INVESTAGENT_AI_PROVIDER", "ollama")
    monkeypatch.setenv("INVESTAGENT_OLLAMA_BASE_URL", base_url)

    with pytest.raises(AIConfigurationError):
        create_ai_provider_from_environment()


def test_desktop_ollama_opt_in_uses_fixed_endpoint(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("INVESTAGENT_AI_PROVIDER", "ollama-docker-desktop")
    monkeypatch.delenv("INVESTAGENT_OLLAMA_BASE_URL", raising=False)
    monkeypatch.setenv("INVESTAGENT_OLLAMA_MODEL", "synthetic-model")
    monkeypatch.setenv("INVESTAGENT_OLLAMA_TIMEOUT", "15")

    provider = create_ai_provider_from_environment()

    assert isinstance(provider, OllamaProvider)
    assert provider.base_url == DOCKER_DESKTOP_OLLAMA_URL
    assert provider.model == "synthetic-model"
    assert provider.timeout == 15


@pytest.mark.parametrize("base_url", ["https://example.com", DOCKER_DESKTOP_OLLAMA_URL])
def test_desktop_ollama_disallows_url_override(
    monkeypatch: pytest.MonkeyPatch, base_url: str,
) -> None:
    monkeypatch.setenv("INVESTAGENT_AI_PROVIDER", "ollama-docker-desktop")
    monkeypatch.setenv("INVESTAGENT_OLLAMA_BASE_URL", base_url)

    with pytest.raises(AIConfigurationError, match="fixed endpoint"):
        create_ai_provider_from_environment()


@pytest.mark.parametrize("base_url", [
    "https://host.docker.internal:11434",
    "http://host.docker.internal:11435",
    "http://host.docker.internal:11434/path",
    "http://host.docker.internal:11434@remote.invalid",
])
def test_desktop_ollama_transport_accepts_only_the_fixed_url(base_url: str) -> None:
    with pytest.raises(ValueError, match="fixed endpoint"):
        OllamaProvider(base_url, "synthetic-model", 1, docker_desktop=True)


def test_desktop_ollama_keeps_loopback_host_and_does_not_follow_redirects(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    requests = []
    real_client = httpx.AsyncClient

    def create_client(**kwargs):
        assert kwargs["trust_env"] is False
        assert kwargs["follow_redirects"] is False
        return real_client(**kwargs)

    def handle(request: httpx.Request) -> httpx.Response:
        requests.append((request.method, str(request.url)))
        assert request.headers["Host"] == "127.0.0.1:11434"
        if request.method == "GET":
            return httpx.Response(200, json={"models": [{"name": "synthetic-model"}]})
        return httpx.Response(307, headers={"Location": "http://remote.invalid/api/generate"})

    monkeypatch.setattr(httpx, "AsyncClient", create_client)
    provider = OllamaProvider(
        DOCKER_DESKTOP_OLLAMA_URL, "synthetic-model", 1,
        transport=httpx.MockTransport(handle), docker_desktop=True,
    )

    assert asyncio.run(provider.get_available_models()) == {"synthetic-model"}
    with pytest.raises(AIProviderResponseError):
        _generate(provider)
    assert requests == [
        ("GET", f"{DOCKER_DESKTOP_OLLAMA_URL}/api/tags"),
        ("POST", f"{DOCKER_DESKTOP_OLLAMA_URL}/api/generate"),
    ]


@pytest.mark.parametrize(
    "company_name",
    [
        "Example Corporation",
        "Example Corporation ",
        " Example Corporation",
        "\tExample Corporation \n",
    ],
    ids=["plain", "trailing", "leading", "surrounding"],
)
def test_research_endpoint_returns_validated_local_analysis(
    company_name: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    provider = _provider(
        lambda request: httpx.Response(200, json={"response": json.dumps(VALID_ANALYSIS)})
    )

    response = _post_research_with_provider(
        provider, monkeypatch, {**VALID_REQUEST, "company_name": company_name}
    )

    assert response.status_code == 200
    assert response.json() == ResearchAnalyzeResponse.model_validate(VALID_ANALYSIS).model_dump()


@pytest.mark.parametrize(
    ("handler", "status_code", "detail"),
    [
        (
            lambda request: httpx.Response(200, content=b"not JSON"),
            502,
            "Local Ollama returned an invalid response.",
        ),
        (
            lambda request: httpx.Response(200, json={"response": "not JSON"}),
            502,
            "Local Ollama returned an invalid response.",
        ),
        (
            _raise_timeout,
            504,
            "Local Ollama request timed out.",
        ),
        (
            _raise_connection_error,
            503,
            "Local Ollama service is unavailable.",
        ),
    ],
)
def test_research_endpoint_returns_safe_provider_errors(
    handler: Callable[[httpx.Request], httpx.Response],
    status_code: int,
    detail: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    response = _post_research_with_provider(_provider(handler), monkeypatch)

    assert response.status_code == status_code
    assert response.json() == {"detail": detail}
    assert "private" not in response.text


@pytest.mark.parametrize(
    "response_changes",
    [
        {"company_name": "example Corporation"},
        {"company_name": "Example Corporation "},
        {"extra_field": "unexpected content"},
        {"source_references": []},
        {"source_references": ["source-1", "unknown-source"]},
        {"risks": "not a list"},
    ],
    ids=["different-case", "extra-whitespace", "extra-field", "no-citations", "unknown-id", "type"],
)
def test_research_endpoint_rejects_invalid_analysis(
    response_changes: dict[str, object],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    invalid_analysis = {**VALID_ANALYSIS, **response_changes}
    provider = _provider(
        lambda request: httpx.Response(200, json={"response": json.dumps(invalid_analysis)})
    )

    response = _post_research_with_provider(
        provider, monkeypatch, {**VALID_REQUEST, "company_name": "Example Corporation "}
    )

    assert response.status_code == 502
    assert response.json() == {"detail": "Local Ollama returned an invalid response."}


@pytest.mark.parametrize("provider_name", ["ollama", "ollama-docker-desktop"])
@pytest.mark.parametrize("model", [
    "gpt-oss:120b-cloud",
    "gpt-oss:120b:cloud",
    "  registry.example:5000/library/gpt-oss:CLOUD  ",
    "deepseek-v3.1:671b-Cloud",
])
def test_cloud_model_reference_never_generates(
    monkeypatch: pytest.MonkeyPatch, provider_name: str, model: str,
) -> None:
    monkeypatch.setenv("INVESTAGENT_AI_PROVIDER", provider_name)
    monkeypatch.setenv("INVESTAGENT_OLLAMA_MODEL", model)
    monkeypatch.delenv("INVESTAGENT_OLLAMA_BASE_URL", raising=False)

    def unexpected_client(**_kwargs):
        pytest.fail("A cloud model configuration tried to contact Ollama.")

    async def exercise():
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1",
        ) as client:
            monkeypatch.setattr(httpx, "AsyncClient", unexpected_client)
            metadata = await client.get("/api/v1/ai/status")
            generation = await client.post("/api/v1/research/analyze", json=VALID_REQUEST)
        for response in (metadata, generation):
            assert response.status_code == 500
            assert response.json() == {"detail": "AI provider configuration is invalid."}

    with pytest.raises(AIConfigurationError, match="Cloud model references"):
        create_ai_provider_from_environment()
    asyncio.run(exercise())


@pytest.mark.parametrize("model", [
    "qwen2.5:3b",
    "cloud-review:stable",
    "registry.example:5000/team/cloud-review:stable",
    "qwen2.5:3b:local",
])
def test_local_model_names_remain_usable(model: str) -> None:
    def respond(request: httpx.Request) -> httpx.Response:
        assert json.loads(request.content)["model"] == model
        return httpx.Response(200, json={"response": "synthetic"})

    provider = OllamaProvider("http://127.0.0.1:11434", model, 120, httpx.MockTransport(respond))
    assert _generate(provider) == "synthetic"


@pytest.mark.parametrize("timeout", ["0.1", "120"])
def test_desktop_accepts_timeout_boundaries(monkeypatch: pytest.MonkeyPatch, timeout: str) -> None:
    monkeypatch.setenv("INVESTAGENT_AI_PROVIDER", "ollama-docker-desktop")
    monkeypatch.setenv("INVESTAGENT_OLLAMA_MODEL", "synthetic-model")
    monkeypatch.setenv("INVESTAGENT_OLLAMA_TIMEOUT", timeout)
    monkeypatch.delenv("INVESTAGENT_OLLAMA_BASE_URL", raising=False)
    assert create_ai_provider_from_environment().timeout == float(timeout)


@pytest.mark.parametrize("timeout", ["0.099", "120.01", "0", "-1", "NaN", "inf", "invalid"])
def test_desktop_rejects_unsupported_timeout(monkeypatch: pytest.MonkeyPatch, timeout: str) -> None:
    monkeypatch.setenv("INVESTAGENT_AI_PROVIDER", "ollama-docker-desktop")
    monkeypatch.setenv("INVESTAGENT_OLLAMA_MODEL", "synthetic-model")
    monkeypatch.setenv("INVESTAGENT_OLLAMA_TIMEOUT", timeout)
    monkeypatch.delenv("INVESTAGENT_OLLAMA_BASE_URL", raising=False)
    with pytest.raises(AIConfigurationError, match="timeout"):
        create_ai_provider_from_environment()


def test_native_retains_longer_timeout(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("INVESTAGENT_AI_PROVIDER", "ollama")
    monkeypatch.setenv("INVESTAGENT_OLLAMA_MODEL", "synthetic-model")
    monkeypatch.setenv("INVESTAGENT_OLLAMA_TIMEOUT", "180")
    monkeypatch.delenv("INVESTAGENT_OLLAMA_BASE_URL", raising=False)
    assert create_ai_provider_from_environment().timeout == 180


def test_desktop_total_deadline_cancels_stalled_request_without_retry(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[str] = []

    async def wait_on_model(request: httpx.Request) -> httpx.Response:
        calls.append(request.url.path)
        await asyncio.Event().wait()
        pytest.fail("The synthetic model must be cancelled by the overall deadline.")

    provider = OllamaProvider(DOCKER_DESKTOP_OLLAMA_URL, "synthetic-model", 0.1,
                              httpx.MockTransport(wait_on_model), docker_desktop=True)
    response = _post_research_with_provider(provider, monkeypatch)
    assert response.status_code == 504
    assert response.json() == {"detail": "Local Ollama request timed out."}
    assert calls == ["/api/generate"]
