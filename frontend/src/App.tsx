import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import ResearchPanel from "./ResearchPanel";
import "./i18n";
import "./App.css";

type BackendStatus = "loading" | "online" | "offline";
type AIProviderStatus =
  | "disabled"
  | "ollama_unavailable"
  | "model_unavailable"
  | "model_available";
type AIStatus = AIProviderStatus | "loading" | "check_failed";

interface AIStatusResponse {
  status: AIProviderStatus;
  model: string | null;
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
  const language = i18n.resolvedLanguage === "fi" ? "fi" : "en";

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

        <ResearchPanel />
      </main>
    </div>
  );
}

export default App;
