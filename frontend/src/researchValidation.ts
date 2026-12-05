// Mirror the request limits in backend/src/investagent/schemas.py.
export const RESEARCH_LIMITS = {
  companyName: 200,
  sourceId: 200,
  sourceText: 12_000,
  sourceCount: 10,
  combinedSourceText: 24_000,
};

export interface ResearchSource {
  source_id: string;
  text: string;
}

export interface ResearchRequest {
  company_name: string;
  sources: ResearchSource[];
}

type FieldError = "blank" | "tooLong" | "duplicate" | "invalidUnicode";

function characterCount(value: string): number {
  return Array.from(value).length;
}

function fieldError(value: string, count: number, limit: number): FieldError | null {
  // In Unicode mode this range matches isolated surrogates, leaving valid pairs intact.
  if (/[\uD800-\uDFFF]/u.test(value)) {
    return "invalidUnicode";
  }
  // Python str.strip also recognizes U+001C through U+001F as whitespace.
  // eslint-disable-next-line no-control-regex
  if (!/[^\p{White_Space}\u001c-\u001f]/u.test(value)) {
    return "blank";
  }
  return count > limit ? "tooLong" : null;
}

export function validateResearch(companyName: string, sources: ResearchSource[]) {
  const idCounts = new Map<string, number>();
  for (const { source_id } of sources) {
    idCounts.set(source_id, (idCounts.get(source_id) ?? 0) + 1);
  }

  const companyError = fieldError(companyName, characterCount(companyName), RESEARCH_LIMITS.companyName);
  const fields = sources.map(({ source_id, text }) => {
    const textCount = characterCount(text);
    const idError = fieldError(source_id, characterCount(source_id), RESEARCH_LIMITS.sourceId)
      ?? ((idCounts.get(source_id) ?? 0) > 1 ? "duplicate" : null);
    return {
      idError,
      textError: fieldError(text, textCount, RESEARCH_LIMITS.sourceText),
      textCount,
    };
  });

  const textCount = fields.reduce((total, field) => total + field.textCount, 0);
  const combinedTooLong = textCount > RESEARCH_LIMITS.combinedSourceText;
  return {
    companyError,
    fields,
    textCount,
    combinedTooLong,
    invalid:
      companyError !== null ||
      sources.length < 1 ||
      sources.length > RESEARCH_LIMITS.sourceCount ||
      combinedTooLong ||
      fields.some(({ idError, textError }) => idError !== null || textError !== null),
  };
}

export interface ResearchAnalysis {
  company_name: string;
  summary: string;
  opportunities: string[];
  risks: string[];
  source_references: string[];
}

export function isResearchAnalysis(value: unknown): value is ResearchAnalysis {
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
