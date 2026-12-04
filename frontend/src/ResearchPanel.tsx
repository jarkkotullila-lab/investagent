import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import ResearchSourceEditor from "./ResearchSourceEditor";
import {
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

interface ResearchAnalysis {
  company_name: string;
  summary: string;
  opportunities: string[];
  risks: string[];
  source_references: string[];
}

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

export default function ResearchPanel() {
  const { t } = useTranslation();
  const nextEditorId = useRef(1);
  const submitting = useRef(false);
  const [focusTarget, setFocusTarget] = useState<{ id: string } | null>(null);
  const [companyName, setCompanyName] = useState("");
  const [sources, setSources] = useState<SourceEntry[]>([
    { editorId: "research-source-0", source: { source_id: "", text: "" } },
  ]);
  const [researchState, setResearchState] = useState<ResearchState>("idle");
  const [completedResearch, setCompletedResearch] = useState<{
    request: ResearchRequest;
    analysis: ResearchAnalysis;
  } | null>(null);
  const analysis = completedResearch?.analysis;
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
    if (submitting.current) {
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
    if (submitting.current) {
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
    if (submitting.current) {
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

      setCompletedResearch({ request, analysis: result });
      setResearchState("success");
    } finally {
      submitting.current = false;
    }
  }

  return (
    <section className="research-card" aria-labelledby="research-title">
      <div className="research-heading">
        <h2 id="research-title">{t("research.title")}</h2>
        <p>{t("research.description")}</p>
      </div>
      <form
        data-testid="research-form"
        noValidate
        onSubmit={(event) => void submitResearch(event)}
      >
        <fieldset className="research-fields" disabled={loading}>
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
            <p className="research-count">{t("research.result.referencesNote")}</p>
            <ul data-testid="analysis-source-references">
              {analysis.source_references.map((reference, index) => (
                <li key={`${reference}-${index}`}>{reference}</li>
              ))}
            </ul>
          </section>
        </section>
      )}
    </section>
  );
}
