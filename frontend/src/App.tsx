import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import HistoryPanel from "./HistoryPanel";
import ResearchPanel from "./ResearchPanel";
import { isEntryAbsent, useHistoryDeletion } from "./useHistoryDeletion";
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
  const [view, setView] = useState<"research" | "history">("research");
  const [historyOffset, setHistoryOffset] = useState(0);
  const [historyRevision, setHistoryRevision] = useState(0);
  const [reconcileAfterDeletion, setReconcileAfterDeletion] = useState(false);
  const deletions = useHistoryDeletion(() => {
    setReconcileAfterDeletion(true);
    setHistoryRevision((current) => current + 1);
  });
  const deletionReports = Array.from(deletions.results.values());
  const pendingDeletions = deletionReports.filter(({ status }) => status === "pending");
  const latestDeletion = deletionReports.findLast(({ status }) => status !== "pending" && status !== "absent");
  const deletionFeedback = latestDeletion ? [...pendingDeletions, latestDeletion] : pendingDeletions;
  const focusView = useRef(false);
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

  useLayoutEffect(() => {
    if (focusView.current) {
      document.getElementById(`${view}-title`)?.focus();
      focusView.current = false;
    }
  }, [view]);

  function openView(next: "research" | "history") {
    if (next !== view) {
      focusView.current = true;
      setView(next);
    }
  }

  function invalidateHistory() {
    setHistoryRevision((current) => current + 1);
  }

  function changeHistoryPage(offset: number) {
    setReconcileAfterDeletion(false);
    setHistoryOffset(offset);
  }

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

        <nav className="workspace-nav research-actions" aria-label={t("history.navigation.label")}>
          <button
            className="example-button"
            aria-current={view === "research" ? "page" : undefined}
            data-testid="nav-research"
            type="button"
            onClick={() => openView("research")}
          >
            {t("history.navigation.research")}
          </button>
          <button
            className="example-button"
            aria-current={view === "history" ? "page" : undefined}
            data-testid="nav-history"
            type="button"
            onClick={() => openView("history")}
          >
            {t("history.navigation.history")}
          </button>
        </nav>
        {deletionFeedback.length > 0 && (
          <section className="workspace-feedback" aria-label={t("history.delete.feedback")}>
            {deletionFeedback.map(({ entry, status }) => {
              const isError = status === "rejected" || status === "storage" || status === "uncertain";
              return (
                <div key={entry.id}>
                  <span className="history-company" id={`deletion-company-${entry.id}`}>{entry.company_name}</span>
                  <p
                    className={`research-status research-status--${isError ? "error" : "normal"}`}
                    role={isError ? "alert" : "status"}
                    aria-describedby={`deletion-company-${entry.id}`}
                    data-testid={status === "pending" ? "history-delete-pending" : "history-delete-status"}
                  >
                    {t(`history.delete.${status}`)}
                  </p>
                </div>
              );
            })}
          </section>
        )}
        <div className="research-workspace" hidden={view !== "research"}>
          <ResearchPanel
            onHistoryChanged={invalidateHistory}
            isSavedEntryAbsent={(id) => isEntryAbsent(deletions.results.get(id)?.status)}
          />
        </div>
        {view === "history" && (
          <HistoryPanel
            offset={historyOffset}
            revision={historyRevision}
            reconcileAfterDeletion={reconcileAfterDeletion}
            deletions={deletions.results}
            onDelete={(entry) => void deletions.remove(entry)}
            onEntryChecked={deletions.checkEntry}
            onPageChange={changeHistoryPage}
            onPageFallback={setHistoryOffset}
          />
        )}
      </main>
    </div>
  );
}

export default App;
