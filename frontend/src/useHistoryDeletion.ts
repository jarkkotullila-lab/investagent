import { useCallback, useRef, useState } from "react";
import { deleteHistoryEntry, type HistorySummary } from "./historyApi";

type DeleteStatus = "pending" | "deleted" | "missing" | "storage" | "rejected" | "uncertain";
export type DeletionStatus = DeleteStatus | "absent";

export interface DeletionReport {
  entry: HistorySummary;
  status: DeletionStatus;
}

export function isEntryAbsent(status?: DeletionStatus) {
  return status === "deleted" || status === "missing" || status === "absent";
}

export function useHistoryDeletion(onRemoved: () => void) {
  const inFlight = useRef(new Set<string>());
  const [results, setResults] = useState(new Map<string, DeletionReport>());

  async function remove(entry: HistorySummary) {
    if (inFlight.current.has(entry.id)) {
      return;
    }
    inFlight.current.add(entry.id);
    setResults((current) => new Map(current).set(entry.id, { entry, status: "pending" }));

    const result = await deleteHistoryEntry(entry.id);
    const status: DeleteStatus = result.ok ? "deleted"
      : result.error === "missing" || result.error === "storage" || result.error === "rejected"
        ? result.error : "uncertain";

    setResults((current) => {
      const next = new Map(current);
      next.delete(entry.id);
      next.set(entry.id, { entry, status });
      return next;
    });
    inFlight.current.delete(entry.id);
    if (isEntryAbsent(status)) {
      onRemoved();
    }
  }

  const checkEntry = useCallback((entry: HistorySummary, exists: boolean, rechecked: boolean) => {
    if (inFlight.current.has(entry.id)) {
      return;
    }
    setResults((current) => {
      const status = current.get(entry.id)?.status;
      if (!exists && !isEntryAbsent(status)) {
        return new Map(current).set(entry.id, { entry, status: "absent" });
      }
      if (exists && rechecked && status === "uncertain") {
        const next = new Map(current);
        next.delete(entry.id);
        return next;
      }
      return current;
    });
  }, []);

  return { results, remove, checkEntry };
}
