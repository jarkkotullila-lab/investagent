from importlib.metadata import version

from fastapi import Depends, FastAPI, HTTPException

from investagent.configuration import AIConfigurationError, create_ai_provider_from_environment
from investagent.ollama import OllamaProvider
from investagent.providers import (
    AIProvider,
    AIProviderConnectionError,
    AIProviderResponseError,
    AIProviderTimeoutError,
)
from investagent.research_service import ResearchProviderResponseError, ResearchService
from investagent.schemas import AIStatusResponse, ResearchAnalyzeRequest, ResearchAnalyzeResponse

app = FastAPI(title="InvestAgent API", version=version("investagent"))


def get_ai_provider() -> AIProvider | None:
    try:
        return create_ai_provider_from_environment()
    except AIConfigurationError:
        raise HTTPException(
            status_code=500,
            detail="AI provider configuration is invalid.",
        ) from None


@app.get("/api/v1/ai/status", response_model=AIStatusResponse)
async def ai_status(
    provider: AIProvider | None = Depends(get_ai_provider),
) -> AIStatusResponse:
    if provider is None:
        return AIStatusResponse(status="disabled")
    if not isinstance(provider, OllamaProvider):
        raise HTTPException(
            status_code=503,
            detail="Configured AI provider status is unavailable.",
        )

    try:
        available_models = await provider.get_available_models()
    except (AIProviderConnectionError, AIProviderResponseError, AIProviderTimeoutError):
        return AIStatusResponse(status="ollama_unavailable", model=provider.model)

    if provider.model not in available_models:
        return AIStatusResponse(status="model_unavailable", model=provider.model)
    return AIStatusResponse(status="model_available", model=provider.model)


@app.post(
    "/api/v1/research/analyze",
    response_model=ResearchAnalyzeResponse,
    responses={
        500: {"description": "AI provider configuration is invalid."},
        501: {"description": "Research analysis is not implemented yet."},
        502: {"description": "Local Ollama returned an invalid response."},
        503: {"description": "Local Ollama service is unavailable."},
        504: {"description": "Local Ollama request timed out."},
    },
)
async def analyze_research(
    request: ResearchAnalyzeRequest,
    provider: AIProvider | None = Depends(get_ai_provider),
) -> ResearchAnalyzeResponse:
    if provider is None:
        raise HTTPException(
            status_code=501,
            detail="Research analysis is not implemented yet.",
        )

    try:
        return await ResearchService(provider).analyze(request)
    except AIProviderTimeoutError:
        raise HTTPException(
            status_code=504,
            detail="Local Ollama request timed out.",
        ) from None
    except AIProviderConnectionError:
        raise HTTPException(
            status_code=503,
            detail="Local Ollama service is unavailable.",
        ) from None
    except (AIProviderResponseError, ResearchProviderResponseError):
        raise HTTPException(
            status_code=502,
            detail="Local Ollama returned an invalid response.",
        ) from None


@app.get("/api/v1/health")
def health() -> dict[str, str]:
    return {
        "status": "ok",
        "service": "investagent-api",
        "version": app.version,
    }
