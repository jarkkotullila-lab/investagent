from collections.abc import Callable
from importlib.metadata import version

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.middleware.trustedhost import TrustedHostMiddleware

from investagent.configuration import AIConfigurationError, create_ai_provider_from_environment
from investagent.database import HistoryStorageUnavailable
from investagent.history_api import router as history_router
from investagent.ollama import OllamaProvider
from investagent.providers import (
    AIProvider,
    AIProviderConnectionError,
    AIProviderResponseError,
    AIProviderTimeoutError,
)
from investagent.research_service import ResearchProviderResponseError, ResearchService
from investagent.research_validation import (
    COMPANY_MISMATCH_MESSAGE,
    MISSING_REFERENCES_MESSAGE,
    UNKNOWN_REFERENCES_MESSAGE,
)
from investagent.schemas import (
    COMBINED_SOURCE_TEXT_LIMIT_MESSAGE,
    DUPLICATE_SOURCE_IDS_MESSAGE,
    NON_BLANK_MESSAGE,
    AIStatusResponse,
    ResearchAnalyzeRequest,
    ResearchAnalyzeResponse,
)

app = FastAPI(title="InvestAgent API", version=version("investagent"))
app.add_middleware(
    TrustedHostMiddleware,
    allowed_hosts=["localhost", "127.0.0.1", "[::1]"],
    www_redirect=False,
)
app.include_router(history_router)

# These Pydantic messages describe types and schema constraints only.
_SAFE_VALIDATION_TYPES = frozenset({
    "missing", "model_attributes_type", "list_type", "string_type", "string_unicode",
    "string_too_short", "string_too_long", "too_short", "too_long",
    "int_parsing", "int_type", "greater_than_equal", "less_than_equal",
})
_SAFE_VALUE_ERROR_MESSAGES = frozenset(
    f"Value error, {message}"
    for message in (
        NON_BLANK_MESSAGE,
        DUPLICATE_SOURCE_IDS_MESSAGE,
        COMBINED_SOURCE_TEXT_LIMIT_MESSAGE,
        COMPANY_MISMATCH_MESSAGE,
        MISSING_REFERENCES_MESSAGE,
        UNKNOWN_REFERENCES_MESSAGE,
    )
)


@app.exception_handler(RequestValidationError)
async def request_validation_error_response(
    _request: Request, exc: RequestValidationError
) -> JSONResponse:
    details = []
    for error in exc.errors():
        error_type = error["type"]
        location = error["loc"]
        message = error["msg"]
        if error_type == "json_invalid":
            message = "Invalid JSON."
        elif error_type == "extra_forbidden":
            # The last location segment is the caller's unexpected field name.
            location = location[:-1]
            message = "Unexpected field."
        elif error_type == "uuid_parsing":
            message = "Expected a valid UUID."
        elif error_type not in _SAFE_VALIDATION_TYPES and not (
            error_type == "value_error" and message in _SAFE_VALUE_ERROR_MESSAGES
        ):
            message = "Invalid request value."
        details.append({"loc": location, "type": error_type, "msg": message})
    return JSONResponse(status_code=422, content={"detail": details})


@app.exception_handler(HistoryStorageUnavailable)
async def history_storage_error_response(
    _request: Request, _exc: HistoryStorageUnavailable
) -> JSONResponse:
    return JSONResponse(
        status_code=503, content={"detail": "Research history database is unavailable."}
    )


def get_ai_provider() -> AIProvider | None:
    try:
        return create_ai_provider_from_environment()
    except AIConfigurationError:
        raise HTTPException(
            status_code=500,
            detail="AI provider configuration is invalid.",
        ) from None


def get_research_provider_factory() -> Callable[[], AIProvider | None]:
    # FastAPI resolves dependencies before validating the body. Defer provider
    # configuration until the request has passed validation.
    return get_ai_provider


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
    provider_factory: Callable[[], AIProvider | None] = Depends(get_research_provider_factory),
) -> ResearchAnalyzeResponse:
    provider = provider_factory()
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
