import { useTranslation } from "react-i18next";
import { RESEARCH_LIMITS, type ResearchSource, type validateResearch } from "./researchValidation";

interface Props {
  source: ResearchSource;
  editorId: string;
  number: number;
  feedback: ReturnType<typeof validateResearch>["fields"][number];
  combinedErrorId?: string;
  showErrors: boolean;
  canRemove: boolean;
  onChange: (source: ResearchSource) => void;
  onRemove: () => void;
}

export default function ResearchSourceEditor({
  source,
  editorId: id,
  number,
  feedback,
  combinedErrorId,
  showErrors,
  canRemove,
  onChange,
  onRemove,
}: Props) {
  const { t } = useTranslation();
  const idError = showErrors && feedback.idError;
  const textError = showErrors && feedback.textError;
  const textDescriptions = [`${id}-count`];
  if (textError) {
    textDescriptions.push(`${id}-text-error`);
  }
  if (combinedErrorId) {
    textDescriptions.push(combinedErrorId);
  }

  return (
    <fieldset className="source-editor" data-testid="research-source">
      <legend>{t("research.source.number", { number })}</legend>
      <div className="research-field">
        <label htmlFor={`${id}-id`}>{t("research.sourceId")}</label>
        <input
          id={`${id}-id`}
          data-testid="research-source-id"
          type="text"
          required
          value={source.source_id}
          aria-invalid={Boolean(idError)}
          aria-describedby={idError ? `${id}-id-error` : undefined}
          onChange={(event) => onChange({ ...source, source_id: event.currentTarget.value })}
        />
        {idError && (
          <p className="research-feedback" id={`${id}-id-error`}>
            {t(`research.validation.${idError}`, { limit: RESEARCH_LIMITS.sourceId })}
          </p>
        )}
      </div>
      <div className="research-field">
        <label htmlFor={`${id}-text`}>{t("research.sourceText")}</label>
        <textarea
          id={`${id}-text`}
          data-testid="research-source-text"
          required
          rows={5}
          value={source.text}
          aria-invalid={Boolean(textError)}
          aria-describedby={textDescriptions.join(" ")}
          onChange={(event) => onChange({ ...source, text: event.currentTarget.value })}
        />
        <p className="research-count" id={`${id}-count`}>
          {t("research.source.textCount", { used: feedback.textCount, limit: RESEARCH_LIMITS.sourceText })}
        </p>
        {textError && (
          <p className="research-feedback" id={`${id}-text-error`}>
            {t(`research.validation.${textError}`, { limit: RESEARCH_LIMITS.sourceText })}
          </p>
        )}
      </div>
      <button
        className="example-button source-remove"
        data-testid="research-remove-source"
        type="button"
        disabled={!canRemove}
        onClick={onRemove}
      >
        {t("research.source.remove", { number })}
      </button>
    </fieldset>
  );
}
