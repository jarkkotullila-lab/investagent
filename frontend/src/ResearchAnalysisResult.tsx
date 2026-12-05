import { useId, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { ResearchAnalysis } from "./researchValidation";

interface Props {
  analysis: ResearchAnalysis;
  metadata?: ReactNode;
}

export default function ResearchAnalysisResult({ analysis, metadata }: Props) {
  const { t } = useTranslation();
  const id = useId();
  const titleId = `${id}-title`;
  const summaryId = `${id}-summary`;
  const sourcesId = `${id}-sources`;

  return (
    <section
      className="research-result"
      aria-labelledby={titleId}
      data-testid="research-result"
    >
      <div className="analysis-result-heading">
        <p className="analysis-eyebrow">{t("research.result.title")}</p>
        <h3 id={titleId} data-testid="analysis-company-name">
          {analysis.company_name}
        </h3>
      </div>
      {metadata}
      <section className="analysis-summary" aria-labelledby={summaryId}>
        <h4 id={summaryId}>{t("research.result.summary")}</h4>
        <p data-testid="analysis-summary">{analysis.summary}</p>
      </section>
      <div className="analysis-cards">
        <section className="analysis-card analysis-card--opportunities">
          <h4>{t("research.result.opportunities")}</h4>
          {analysis.opportunities.length > 0 ? (
            <ul data-testid="analysis-opportunities">
              {analysis.opportunities.map((opportunity, index) => (
                <li key={index}>{opportunity}</li>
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
                <li key={index}>{risk}</li>
              ))}
            </ul>
          ) : (
            <p data-testid="analysis-risks-empty">
              {t("research.result.noRisks")}
            </p>
          )}
        </section>
      </div>
      <section className="analysis-sources" aria-labelledby={sourcesId}>
        <h4 id={sourcesId}>{t("research.result.sourceReferences")}</h4>
        <p className="research-count">{t("research.result.referencesNote")}</p>
        <ul data-testid="analysis-source-references">
          {analysis.source_references.map((reference, index) => (
            <li key={index}>{reference}</li>
          ))}
        </ul>
      </section>
    </section>
  );
}
