import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import type { CompletedResearch } from "./historyApi";
import ResearchAnalysisResult from "./ResearchAnalysisResult";
import ResearchSave from "./ResearchSave";
import ResearchSourceEditor from "./ResearchSourceEditor";
import {
  isResearchAnalysis,
  RESEARCH_LIMITS,
  validateResearch,
  type ResearchRequest,
  type ResearchSource,
} from "./researchValidation";

type ResearchState =
  | "idle"
  | "loading"
  | "success"
  | "validation-error"
  | "request-rejected"
  | "backend-unavailable"
  | "provider-disabled"
  | "api-error";

interface SourceEntry {
  editorId: string;
  source: ResearchSource;
}

const EXAMPLE_RESEARCH: ResearchRequest = {
  company_name: "Example Technologies",
  sources: [
    {
      source_id: "annual-report-2025",
      text: "Example Technologies reported revenue growth of 12 percent in 2025. Operating costs decreased by 5 percent. The company plans to expand into European markets in 2027. Increasing competition and dependence on a single major customer remain significant risks.",
    },
    {
      source_id: "strategy-update-2026",
      text: "In a synthetic strategy update, Example Technologies reported a pilot program with two new distributors. Both pilots have yet to convert into long-term agreements.",
    },
  ],
};

interface Props {
  onHistoryChanged: () => void;
  isSavedEntryAbsent: (id: string) => boolean;
}

export default function ResearchPanel({ onHistoryChanged, isSavedEntryAbsent }: Props) {
  const { t } = useTranslation();
  const nextEditorId = useRef(1);
  const submitting = useRef(false);
  const saving = useRef(false);
  const [savePending, setSavePending] = useState(false);
  const [focusTarget, setFocusTarget] = useState<{ id: string } | null>(null);
  const [companyName, setCompanyName] = useState("");
  const [sources, setSources] = useState<SourceEntry[]>([
    { editorId: "research-source-0", source: { source_id: "", text: "" } },
  ]);
  const [researchState, setResearchState] = useState<ResearchState>("idle");
  const completedCount = useRef(0);
  const [completedResearch, setCompletedResearch] = useState<(CompletedResearch & { sequence: number }) | null>(null);
  const sourceValues = sources.map(({ source }) => source);
  const validation = validateResearch(companyName, sourceValues);
  const loading = researchState === "loading";
  const showErrors = researchState === "validation-error";
  const companyError = showErrors && validation.companyError;
  const combinedErrorId = validation.combinedTooLong ? "research-combined-error" : undefined;
  const visibleState = showErrors && !validation.invalid ? "idle" : researchState;
  const hasResearchError =
    visibleState === "validation-error" ||
    visibleState === "request-rejected" ||
    visibleState === "backend-unavailable" ||
    visibleState === "provider-disabled" ||
    visibleState === "api-error";

  useLayoutEffect(() => {
    if (focusTarget) {
      document.getElementById(focusTarget.id)?.focus();
    }
  }, [focusTarget]);

  function newEntry(source: ResearchSource): SourceEntry {
    return { editorId: `research-source-${nextEditorId.current++}`, source };
  }

  function startEditing() {
    if (submitting.current || saving.current) {
      return false;
    }
    setCompletedResearch(null);
    setResearchState((current) => current === "validation-error" ? current : "idle");
    return true;
  }

  function addSource() {
    if (sources.length >= RESEARCH_LIMITS.sourceCount || !startEditing()) {
      return;
    }
    const entry = newEntry({ source_id: "", text: "" });
    setFocusTarget({ id: `${entry.editorId}-id` });
    setSources([...sources, entry]);
  }

  function removeSource(editorId: string) {
    if (sources.length <= 1 || !startEditing()) {
      return;
    }
    const index = sources.findIndex((entry) => entry.editorId === editorId);
    const neighbor = sources[index + 1] ?? sources[index - 1];
    setFocusTarget({ id: `${neighbor.editorId}-id` });
    setSources(sources.filter((entry) => entry.editorId !== editorId));
  }

  function fillExampleData() {
    if (submitting.current || saving.current) {
      return;
    }
    const hasResearchData = companyName.length > 0 ||
      sourceValues.some(({ source_id, text }) => source_id.length > 0 || text.length > 0);
    if (hasResearchData && !window.confirm(t("research.example.confirmReplace"))) {
      return;
    }

    setCompanyName(EXAMPLE_RESEARCH.company_name);
    setSources(EXAMPLE_RESEARCH.sources.map(newEntry));
    setCompletedResearch(null);
    setResearchState("idle");
  }

  async function submitResearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || saving.current) {
      return;
    }

    setCompletedResearch(null);
    if (validation.invalid) {
      setResearchState("validation-error");
      const firstInvalidSource = validation.fields.findIndex(({ idError, textError }) =>
        idError !== null || textError !== null,
      );
      if (validation.companyError) {
        setFocusTarget({ id: "research-company-name" });
      } else if (firstInvalidSource >= 0) {
        const field = validation.fields[firstInvalidSource].idError ? "id" : "text";
        setFocusTarget({ id: `${sources[firstInvalidSource].editorId}-${field}` });
      } else if (combinedErrorId) {
        setFocusTarget({ id: "research-combined-summary" });
      }
      return;
    }

    // The backend checks the raw company length before trimming the name.
    const request: ResearchRequest = { company_name: companyName, sources: sourceValues };
    submitting.current = true;
    setResearchState("loading");
    try {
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
        setResearchState("request-rejected");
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

      setCompletedResearch({ request, analysis: result, sequence: ++completedCount.current });
      setResearchState("success");
    } finally {
      submitting.current = false;
    }
  }

  return (
    <section className="research-card" aria-labelledby="research-title">
      <div className="research-heading">
        <h2 id="research-title" tabIndex={-1}>{t("research.title")}</h2>
        <p>{t("research.description")}</p>
      </div>
      <form
        data-testid="research-form"
        noValidate
        onSubmit={(event) => void submitResearch(event)}
      >
        <fieldset className="research-fields" disabled={loading || savePending}>
          <div className="research-field research-field--company">
            <label htmlFor="research-company-name">{t("research.companyName")}</label>
            <input
              id="research-company-name"
              data-testid="research-company-name"
              type="text"
              required
              value={companyName}
              aria-invalid={Boolean(companyError)}
              aria-describedby={companyError ? "research-company-error" : undefined}
              onChange={(event) => {
                if (startEditing()) {
                  setCompanyName(event.currentTarget.value);
                }
              }}
            />
            {companyError && (
              <p className="research-feedback" id="research-company-error">
                {t(`research.validation.${companyError}`, { limit: RESEARCH_LIMITS.companyName })}
              </p>
            )}
          </div>
          <p className="research-count" role="status">
            {t("research.source.count", { used: sources.length, limit: RESEARCH_LIMITS.sourceCount })}
          </p>
          {sources.map(({ editorId, source }, index) => (
            <ResearchSourceEditor
              key={editorId}
              editorId={editorId}
              number={index + 1}
              source={source}
              feedback={validation.fields[index]}
              combinedErrorId={combinedErrorId}
              showErrors={showErrors}
              canRemove={sources.length > 1}
              onChange={(updated) => {
                if (startEditing()) {
                  setSources((current) => current.map((entry) =>
                    entry.editorId === editorId ? { editorId, source: updated } : entry,
                  ));
                }
              }}
              onRemove={() => removeSource(editorId)}
            />
          ))}
          {combinedErrorId ? (
            <div
              id="research-combined-summary"
              role="group"
              tabIndex={-1}
              aria-labelledby={combinedErrorId}
            >
              <p className="research-feedback" id={combinedErrorId}>
                {t("research.validation.combinedTooLong", {
                  used: validation.textCount,
                  limit: RESEARCH_LIMITS.combinedSourceText,
                })}
              </p>
            </div>
          ) : (
            <p className="research-count">
              {t("research.source.combinedCount", {
                used: validation.textCount,
                limit: RESEARCH_LIMITS.combinedSourceText,
              })}
            </p>
          )}
          <div className="research-actions">
            <button
              className="example-button"
              data-testid="research-add-source"
              type="button"
              disabled={sources.length >= RESEARCH_LIMITS.sourceCount}
              onClick={addSource}
            >
              {t("research.source.add")}
            </button>
            <button
              className="example-button"
              data-testid="research-fill-example"
              type="button"
              onClick={fillExampleData}
            >
              {t("research.example.fill")}
            </button>
            <button
              className="analyze-button"
              data-testid="research-submit"
              type="submit"
            >
              {loading && (
                <span
                  className="loading-indicator"
                  data-testid="research-loading-indicator"
                  aria-hidden="true"
                />
              )}
              <span>
                {loading
                  ? t("research.analyzing")
                  : t("research.analyze")}
              </span>
            </button>
          </div>
        </fieldset>
      </form>

      <p
        className={`research-status research-status--${hasResearchError ? "error" : "normal"}`}
        data-testid="research-status"
        data-state={visibleState}
        role={visibleState === "validation-error" ? undefined : hasResearchError ? "alert" : "status"}
      >
        {t(`research.status.${visibleState}`)}
      </p>

      {completedResearch && (
        <>
          <ResearchAnalysisResult analysis={completedResearch.analysis} />
          <ResearchSave
            key={completedResearch.sequence}
            research={completedResearch}
            onHistoryChanged={onHistoryChanged}
            isSavedEntryAbsent={isSavedEntryAbsent}
            onPendingChange={(pending) => {
              saving.current = pending;
              setSavePending(pending);
            }}
          />
        </>
      )}
    </section>
  );
}
