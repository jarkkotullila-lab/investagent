import {
  isResearchAnalysis,
  validateResearch,
  type ResearchAnalysis,
  type ResearchRequest,
  type ResearchSource,
} from "./researchValidation";

const HISTORY_PATH = "/api/v1/research/history";
const HISTORY_TIMEOUT_MS = 10_000;
export const HISTORY_PAGE_SIZE = 20;
export const MAX_HISTORY_OFFSET = 2_147_483_647;

interface SubmittedProvenance {
  provider: string | null;
  model: string | null;
  prompt_version: string | null;
}

export interface HistorySummary {
  id: string;
  company_name: string;
  created_at: string;
  submitted_provenance: SubmittedProvenance | null;
}

export interface HistoryEntry extends HistorySummary {
  sources: ResearchSource[];
  analysis: ResearchAnalysis;
}

interface HistoryPage {
  items: HistorySummary[];
  limit: number;
  offset: number;
}

export interface CompletedResearch {
  request: ResearchRequest;
  analysis: ResearchAnalysis;
}

export type HistoryError = "missing" | "rejected" | "storage" | "network" | "unexpected";
type HistoryResult<T> = { ok: true; value: T } | { ok: false; error: HistoryError };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isProvenance(value: unknown): value is SubmittedProvenance | null {
  return value === null || (
    isRecord(value) &&
    [value.provider, value.model, value.prompt_version].every(
      (field) => field === null || typeof field === "string",
    )
  );
}

function isUtcTimestamp(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|\+00:00)$/.test(value)
  ) {
    return false;
  }
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 19) === value.slice(0, 19);
}

function isHistorySummary(value: unknown): value is HistorySummary {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value.id) &&
    typeof value.company_name === "string" &&
    isUtcTimestamp(value.created_at) &&
    isProvenance(value.submitted_provenance)
  );
}

function isSource(value: unknown): value is ResearchSource {
  return isRecord(value) && typeof value.source_id === "string" && typeof value.text === "string";
}

function isHistoryEntry(value: unknown): value is HistoryEntry {
  if (
    !isRecord(value) || !isHistorySummary(value) ||
    !Array.isArray(value.sources) || !value.sources.every(isSource) ||
    !isResearchAnalysis(value.analysis)
  ) {
    return false;
  }
  const { company_name, sources, analysis } = value;
  const sourceIds = new Set(sources.map(({ source_id }) => source_id));
  return (
    !validateResearch(company_name, sources).invalid &&
    analysis.company_name === company_name &&
    analysis.source_references.length > 0 &&
    analysis.source_references.every((id) => sourceIds.has(id))
  );
}

function matchesSubmission(entry: HistoryEntry, { request, analysis }: CompletedResearch): boolean {
  return (
    entry.analysis.company_name === analysis.company_name &&
    entry.analysis.summary === analysis.summary &&
    JSON.stringify(entry.analysis.opportunities) === JSON.stringify(analysis.opportunities) &&
    JSON.stringify(entry.analysis.risks) === JSON.stringify(analysis.risks) &&
    JSON.stringify(entry.analysis.source_references) === JSON.stringify(analysis.source_references) &&
    entry.sources.length === request.sources.length &&
    entry.sources.every(({ source_id, text }, index) =>
      source_id === request.sources[index].source_id && text === request.sources[index].text,
    )
  );
}

function isHistoryPage(value: unknown, offset: number): value is HistoryPage {
  return (
    isRecord(value) &&
    value.limit === HISTORY_PAGE_SIZE && value.offset === offset &&
    Array.isArray(value.items) && value.items.length <= HISTORY_PAGE_SIZE &&
    value.items.every(isHistorySummary) &&
    new Set(value.items.map(({ id }) => id)).size === value.items.length
  );
}

async function historyRequest<T>(
  path: string,
  status: number,
  read: (response: Response) => Promise<T>,
  init: RequestInit = {},
): Promise<HistoryResult<T>> {
  const callerSignal = init.signal;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let abort: (() => void) | undefined;
  try {
    const controller = new AbortController();
    if (callerSignal?.aborted) {
      return { ok: false, error: "network" };
    }
    abort = () => controller.abort();
    callerSignal?.addEventListener("abort", abort);
    timeout = setTimeout(abort, HISTORY_TIMEOUT_MS);

    const response = await fetch(`${HISTORY_PATH}${path}`, {
      ...init, signal: controller.signal, cache: "no-store",
    });
    if (controller.signal.aborted) {
      return { ok: false, error: "network" };
    }
    if (response.status !== status) {
      switch (response.status) {
        case 404: return { ok: false, error: path.startsWith("/") ? "missing" : "unexpected" };
        case 422: return { ok: false, error: "rejected" };
        case 503: return { ok: false, error: "storage" };
        default: return { ok: false, error: "unexpected" };
      }
    }

    try {
      const value = await read(response);
      return controller.signal.aborted
        ? { ok: false, error: "network" }
        : { ok: true, value };
    } catch {
      return { ok: false, error: controller.signal.aborted ? "network" : "unexpected" };
    }
  } catch {
    return { ok: false, error: "network" };
  } finally {
    clearTimeout(timeout);
    if (abort) {
      callerSignal?.removeEventListener("abort", abort);
    }
  }
}

async function readEntry(response: Response): Promise<HistoryEntry> {
  const value: unknown = await response.json();
  if (!isHistoryEntry(value)) {
    throw new Error("Invalid history entry.");
  }
  return value;
}

export function saveResearch(research: CompletedResearch) {
  return historyRequest("", 201, async (response) => {
    const entry = await readEntry(response);
    if (!matchesSubmission(entry, research)) {
      throw new Error("Saved entry did not match submitted research.");
    }
    return entry;
  }, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ request: research.request, analysis: research.analysis }),
  });
}

export function listHistory(offset: number, signal: AbortSignal) {
  return historyRequest(`?limit=${HISTORY_PAGE_SIZE}&offset=${offset}`, 200, async (response) => {
    const value: unknown = await response.json();
    if (!isHistoryPage(value, offset)) {
      throw new Error("Invalid history page.");
    }
    return value;
  }, { signal });
}

export function getHistoryEntry(id: string, signal: AbortSignal) {
  return historyRequest(`/${encodeURIComponent(id)}`, 200, async (response) => {
    const entry = await readEntry(response);
    if (entry.id !== id) {
      throw new Error("History entry did not match requested ID.");
    }
    return entry;
  }, { signal });
}

export function deleteHistoryEntry(id: string) {
  return historyRequest(`/${encodeURIComponent(id)}`, 204, async () => undefined, {
    method: "DELETE",
  });
}
