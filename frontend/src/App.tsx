import { useEffect, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import "./i18n";
import "./App.css";

type BackendStatus = "loading" | "online" | "offline";
type AIProviderStatus =
  | "disabled"
  | "ollama_unavailable"
  | "model_unavailable"
  | "model_available";
type AIStatus = AIProviderStatus | "loading" | "check_failed";
type ResearchState =
  | "idle"
  | "loading"
  | "success"
  | "validation-error"
  | "backend-unavailable"
  | "provider-disabled"
  | "api-error";

interface ResearchAnalysis {
  company_name: string;
  summary: string;
  opportunities: string[];
  risks: string[];
  source_references: string[];
}

interface AIStatusResponse {
  status: AIProviderStatus;
  model: string | null;
}

// Match the single-source request limits in the backend research contract.
const RESEARCH_LIMITS = {
  companyName: 200,
  sourceId: 200,
  sourceText: 12_000,
};

function isValidResearchField(value: string, limit: number): boolean {
  // Count Unicode code points and match Python's whitespace check.
  // eslint-disable-next-line no-control-regex
  return /[^\p{White_Space}\u001c-\u001f]/u.test(value) && Array.from(value).length <= limit;
}

const EXAMPLE_RESEARCH = {
  companyName: "Example Technologies",
  sourceId: "annual-report-2025",
  sourceText:
    "Example Technologies reported revenue growth of 12 percent in 2025. Operating costs decreased by 5 percent. The company plans to expand into European markets in 2027. Increasing competition and dependence on a single major customer remain significant risks.",
};

function isResearchAnalysis(value: unknown): value is ResearchAnalysis {
  return (
    typeof value === "object" &&
    value !== null &&
    "company_name" in value &&
    typeof value.company_name === "string" &&
    "summary" in value &&
    typeof value.summary === "string" &&
    "opportunities" in value &&
    Array.isArray(value.opportunities) &&
    value.opportunities.every((item) => typeof item === "string") &&
    "risks" in value &&
    Array.isArray(value.risks) &&
    value.risks.every((item) => typeof item === "string") &&
    "source_references" in value &&
    Array.isArray(value.source_references) &&
    value.source_references.every((item) => typeof item === "string")
  );
}

function isAIStatusResponse(value: unknown): value is AIStatusResponse {
  return (
    typeof value === "object" &&
    value !== null &&
    "status" in value &&
    (value.status === "disabled" ||
      value.status === "ollama_unavailable" ||
      value.status === "model_unavailable" ||
      value.status === "model_available") &&
    "model" in value &&
    (typeof value.model === "string" || value.model === null)
  );
}

function App() {
  const { i18n, t } = useTranslation();
  const [backendStatus, setBackendStatus] = useState<BackendStatus>("loading");
  const [healthCheckSequence, setHealthCheckSequence] = useState(0);
  const [aiStatus, setAIStatus] = useState<{
    status: AIStatus;
    model: string | null;
  }>({ status: "loading", model: null });
  const [aiStatusSequence, setAIStatusSequence] = useState(0);
  const [companyName, setCompanyName] = useState("");
  const [sourceId, setSourceId] = useState("");
  const [sourceText, setSourceText] = useState("");
  const [researchState, setResearchState] = useState<ResearchState>("idle");
  const [analysis, setAnalysis] = useState<ResearchAnalysis | null>(null);
  const language = i18n.resolvedLanguage === "fi" ? "fi" : "en";
  const invalidCompanyName = !isValidResearchField(companyName, RESEARCH_LIMITS.companyName);
  const invalidSourceId = !isValidResearchField(sourceId, RESEARCH_LIMITS.sourceId);
  const invalidSourceText = !isValidResearchField(sourceText, RESEARCH_LIMITS.sourceText);

  useEffect(() => {
    const controller = new AbortController();

    fetch("/api/v1/health", { signal: controller.signal })
      .then((response) => {
        if (!controller.signal.aborted) {
          setBackendStatus(response.ok ? "online" : "offline");
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setBackendStatus("offline");
        }
      });

    return () => controller.abort();
  }, [healthCheckSequence]);

  useEffect(() => {
    const controller = new AbortController();

    async function checkAIAvailability() {
      try {
        const response = await fetch("/api/v1/ai/status", {
          signal: controller.signal,
        });
        if (!response.ok) {
          throw new Error("AI status request failed.");
        }
        const payload: unknown = await response.json();
        if (!isAIStatusResponse(payload)) {
          throw new Error("AI status response was invalid.");
        }
        if (!controller.signal.aborted) {
          setAIStatus(payload);
        }
      } catch {
        if (!controller.signal.aborted) {
          setAIStatus({ status: "check_failed", model: null });
        }
      }
    }

    void checkAIAvailability();
    return () => controller.abort();
  }, [aiStatusSequence]);

  useEffect(() => {
    document.documentElement.lang = language;
  }, [language]);

  function retryHealthCheck() {
    setBackendStatus("loading");
    setHealthCheckSequence((sequence) => sequence + 1);
  }

  function refreshAIStatus() {
    setAIStatus({ status: "loading", model: null });
    setAIStatusSequence((sequence) => sequence + 1);
  }

  function fillExampleData() {
    if (researchState === "loading") {
      return;
    }
    const hasResearchData = [companyName, sourceId, sourceText].some(
      (value) => value.trim().length > 0,
    );
    if (
      hasResearchData &&
      !window.confirm(t("research.example.confirmReplace"))
    ) {
      return;
    }

    setCompanyName(EXAMPLE_RESEARCH.companyName);
    setSourceId(EXAMPLE_RESEARCH.sourceId);
    setSourceText(EXAMPLE_RESEARCH.sourceText);
    setAnalysis(null);
    setResearchState("idle");
  }

  async function submitResearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (researchState === "loading") {
      return;
    }

    const request = {
      company_name: companyName,
      sources: [{ source_id: sourceId, text: sourceText }],
    };
    setAnalysis(null);
    if (invalidCompanyName || invalidSourceId || invalidSourceText) {
      setResearchState("validation-error");
      return;
    }

    setResearchState("loading");
    let response: Response;
    try {
      response = await fetch("/api/v1/research/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request),
      });
    } catch {
      setResearchState("backend-unavailable");
      return;
    }

    if (response.status === 501) {
      setResearchState("provider-disabled");
      return;
    }
    if (response.status === 422) {
      setResearchState("validation-error");
      return;
    }
    if (response.status === 503) {
      setResearchState("backend-unavailable");
      return;
    }
    if (!response.ok) {
      setResearchState("api-error");
      return;
    }

    let result: unknown;
    try {
      result = await response.json();
    } catch {
      setResearchState("api-error");
      return;
    }
    if (!isResearchAnalysis(result)) {
      setResearchState("api-error");
      return;
    }

    setAnalysis(result);
    setResearchState("success");
  }

  const hasResearchError =
    researchState === "validation-error" ||
    researchState === "backend-unavailable" ||
    researchState === "provider-disabled" ||
    researchState === "api-error";

  return (
    <div className="app-shell">
      <header className="app-header">
        <h1 data-testid="app-name">{t("appName")}</h1>
        <div className="language-control">
          <label htmlFor="language-selector">{t("language.label")}</label>
          <select
            id="language-selector"
            data-testid="language-selector"
            value={language}
            onChange={(event) => void i18n.changeLanguage(event.currentTarget.value)}
          >
            <option value="en">{t("language.english")}</option>
            <option value="fi">{t("language.finnish")}</option>
          </select>
        </div>
      </header>

      <main className="dashboard">
        <section className="welcome-panel" aria-labelledby="dashboard-title">
          <p className="eyebrow">{t("dashboard.eyebrow")}</p>
          <h2 id="dashboard-title" data-testid="dashboard-title">
            {t("dashboard.title")}
          </h2>
          <p className="dashboard-description">{t("dashboard.description")}</p>
        </section>

        <section className="connection-card" aria-labelledby="backend-title">
          <div>
            <h2 id="backend-title">{t("backend.title")}</h2>
            <p className="connection-description">{t("backend.description")}</p>
          </div>
          <div
            className={`backend-status backend-status--${backendStatus}`}
            data-testid="backend-status"
            data-status={backendStatus}
            role="status"
            aria-live="polite"
          >
            <span className="status-indicator" aria-hidden="true" />
            <span>{t(`backend.status.${backendStatus}`)}</span>
          </div>
          <button
            className="retry-button"
            data-testid="retry-status"
            type="button"
            disabled={backendStatus === "loading"}
            onClick={retryHealthCheck}
          >
            {t("backend.retry")}
          </button>
          <div className="ai-availability" aria-labelledby="ai-status-title">
            <div>
              <h3 id="ai-status-title">{t("ai.title")}</h3>
              <p className="connection-description">{t("ai.description")}</p>
            </div>
            <div
              className={`ai-status ai-status--${aiStatus.status}`}
              data-testid="ai-status"
              data-status={aiStatus.status}
              role="status"
              aria-live="polite"
              aria-busy={aiStatus.status === "loading"}
            >
              <span className="ai-status-indicator" aria-hidden="true" />
              <span>{t(`ai.status.${aiStatus.status}`)}</span>
            </div>
            {aiStatus.model !== null && (
              <p className="ai-model" data-testid="ai-model">
                {t("ai.model", { model: aiStatus.model })}
              </p>
            )}
            <p className="ai-status-note">{t("ai.note")}</p>
            <button
              className="retry-button"
              data-testid="ai-status-refresh"
              type="button"
              disabled={aiStatus.status === "loading"}
              onClick={refreshAIStatus}
            >
              {aiStatus.status === "loading" ? t("ai.refreshing") : t("ai.refresh")}
            </button>
          </div>
        </section>

        <section className="research-card" aria-labelledby="research-title">
          <div className="research-heading">
            <h2 id="research-title">{t("research.title")}</h2>
            <p>{t("research.description")}</p>
          </div>
          <form
            className="research-form"
            data-testid="research-form"
            noValidate
            onSubmit={(event) => void submitResearch(event)}
          >
            <div className="research-field">
              <label htmlFor="research-company-name">{t("research.companyName")}</label>
              <input
                id="research-company-name"
                data-testid="research-company-name"
                type="text"
                required
                value={companyName}
                aria-invalid={researchState === "validation-error" && invalidCompanyName}
                aria-describedby={
                  researchState === "validation-error" && invalidCompanyName
                    ? "research-status"
                    : undefined
                }
                onChange={(event) => setCompanyName(event.currentTarget.value)}
              />
            </div>
            <div className="research-field">
              <label htmlFor="research-source-id">{t("research.sourceId")}</label>
              <input
                id="research-source-id"
                data-testid="research-source-id"
                type="text"
                required
                value={sourceId}
                aria-invalid={researchState === "validation-error" && invalidSourceId}
                aria-describedby={
                  researchState === "validation-error" && invalidSourceId
                    ? "research-status"
                    : undefined
                }
                onChange={(event) => setSourceId(event.currentTarget.value)}
              />
            </div>
            <div className="research-field research-field--wide">
              <label htmlFor="research-source-text">{t("research.sourceText")}</label>
              <textarea
                id="research-source-text"
                data-testid="research-source-text"
                required
                rows={5}
                value={sourceText}
                aria-invalid={researchState === "validation-error" && invalidSourceText}
                aria-describedby={
                  researchState === "validation-error" && invalidSourceText
                    ? "research-status"
                    : undefined
                }
                onChange={(event) => setSourceText(event.currentTarget.value)}
              />
            </div>
            <div className="research-actions">
              <button
                className="example-button"
                data-testid="research-fill-example"
                type="button"
                disabled={researchState === "loading"}
                onClick={fillExampleData}
              >
                {t("research.example.fill")}
              </button>
              <button
                className="analyze-button"
                data-testid="research-submit"
                type="submit"
                disabled={researchState === "loading"}
              >
                {researchState === "loading" && (
                  <span
                    className="loading-indicator"
                    data-testid="research-loading-indicator"
                    aria-hidden="true"
                  />
                )}
                <span>
                  {researchState === "loading"
                    ? t("research.analyzing")
                    : t("research.analyze")}
                </span>
              </button>
            </div>
          </form>

          <p
            className={`research-status research-status--${hasResearchError ? "error" : "normal"}`}
            data-testid="research-status"
            data-state={researchState}
            role={hasResearchError ? "alert" : "status"}
            aria-live="polite"
          >
            {t(`research.status.${researchState}`, RESEARCH_LIMITS)}
          </p>

          {analysis && (
            <section
              className="research-result"
              aria-labelledby="research-result-title"
              data-testid="research-result"
            >
              <div className="analysis-result-heading">
                <p className="analysis-eyebrow">{t("research.result.title")}</p>
                <h3 id="research-result-title" data-testid="analysis-company-name">
                  {analysis.company_name}
                </h3>
              </div>
              <section className="analysis-summary" aria-labelledby="summary-title">
                <h4 id="summary-title">{t("research.result.summary")}</h4>
                <p data-testid="analysis-summary">{analysis.summary}</p>
              </section>
              <div className="analysis-cards">
                <section className="analysis-card analysis-card--opportunities">
                  <h4>{t("research.result.opportunities")}</h4>
                  {analysis.opportunities.length > 0 ? (
                    <ul data-testid="analysis-opportunities">
                      {analysis.opportunities.map((opportunity, index) => (
                        <li key={`${opportunity}-${index}`}>{opportunity}</li>
                      ))}
                    </ul>
                  ) : (
                    <p data-testid="analysis-opportunities-empty">
                      {t("research.result.noOpportunities")}
                    </p>
                  )}
                </section>
                <section className="analysis-card analysis-card--risks">
                  <h4>{t("research.result.risks")}</h4>
                  {analysis.risks.length > 0 ? (
                    <ul data-testid="analysis-risks">
                      {analysis.risks.map((risk, index) => (
                        <li key={`${risk}-${index}`}>{risk}</li>
                      ))}
                    </ul>
                  ) : (
                    <p data-testid="analysis-risks-empty">
                      {t("research.result.noRisks")}
                    </p>
                  )}
                </section>
              </div>
              <section className="analysis-sources" aria-labelledby="sources-title">
                <h4 id="sources-title">{t("research.result.sourceReferences")}</h4>
                <ul data-testid="analysis-source-references">
                  {analysis.source_references.map((reference, index) => (
                    <li key={`${reference}-${index}`}>{reference}</li>
                  ))}
                </ul>
              </section>
            </section>
          )}
        </section>
      </main>
    </div>
  );
}

export default App;
