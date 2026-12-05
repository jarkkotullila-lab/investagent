import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import {
  getHistoryEntry,
  HISTORY_PAGE_SIZE,
  listHistory,
  MAX_HISTORY_OFFSET,
  type HistoryEntry,
  type HistoryError,
  type HistorySummary,
} from "./historyApi";
import ResearchAnalysisResult from "./ResearchAnalysisResult";
import type { DeletionReport, DeletionStatus } from "./useHistoryDeletion";
type ReadResult<T> = { state: "loaded"; data: T } | { state: "error"; error: HistoryError };

function HistoryTimestamp({ timestamp, id }: { timestamp: string; id?: string }) {
  const { i18n } = useTranslation();
  const formatter = new Intl.DateTimeFormat(i18n.resolvedLanguage === "fi" ? "fi-FI" : "en-GB", {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
    timeZone: "UTC",
    timeZoneName: "short",
  });
  return <time id={id} dateTime={timestamp}>{formatter.format(Date.parse(timestamp))}</time>;
}

interface HistoryListProps {
  offset: number;
  revision: number;
  reconcileEmptyPage: boolean;
  restoreEntry: string | null;
  heading: RefObject<HTMLHeadingElement | null>;
  onOpen: (entry: HistorySummary) => void;
  onPageChange: (offset: number) => void;
  onPageFallback: (offset: number) => void;
}

function HistoryList({
  offset, revision, reconcileEmptyPage, restoreEntry, heading, onOpen, onPageChange, onPageFallback,
}: HistoryListProps) {
  const { t } = useTranslation();
  const [refresh, setRefresh] = useState(0);
  const [loaded, setLoaded] = useState<{
    offset: number;
    revision: number;
    refresh: number;
    result: ReadResult<HistorySummary[]>;
  } | null>(null);
  const result = loaded?.offset === offset && loaded.revision === revision && loaded.refresh === refresh
    ? loaded.result : null;
  const items = result?.state === "loaded" ? result.data : null;
  const previous = Math.max(0, offset - HISTORY_PAGE_SIZE);
  const next = offset + HISTORY_PAGE_SIZE;
  const canGoNext = items?.length === HISTORY_PAGE_SIZE && next <= MAX_HISTORY_OFFSET;

  useEffect(() => {
    const controller = new AbortController();
    void listHistory(offset, controller.signal).then((response) => {
      if (controller.signal.aborted) {
        return;
      }
      if (response.ok && response.value.items.length === 0 && offset > 0 && reconcileEmptyPage) {
        onPageFallback(previous);
        return;
      }
      setLoaded({
        offset,
        revision,
        refresh,
        result: response.ok
          ? { state: "loaded", data: response.value.items }
          : { state: "error", error: response.error },
      });
    });
    return () => controller.abort();
  }, [offset, previous, revision, refresh, reconcileEmptyPage, onPageFallback]);

  useLayoutEffect(() => {
    if (items && restoreEntry && document.activeElement === heading.current) {
      document.getElementById(`history-entry-${restoreEntry}`)?.focus();
    }
  }, [items, restoreEntry, heading]);

  function changePage(nextOffset: number) {
    setRefresh((current) => current + 1);
    onPageChange(nextOffset);
  }

  return (
    <>
      <div className="research-actions">
        <button
          className="example-button"
          type="button"
          data-testid="history-refresh"
          onClick={() => setRefresh((current) => current + 1)}
        >
          {t(result?.state === "error" ? "history.list.retry" : "history.list.refresh")}
        </button>
      </div>
      {result === null && <p className="research-status" role="status">{t("history.list.loading")}</p>}
      {result?.state === "error" && (
        <p className="research-feedback" role="alert" data-testid="history-list-error">
          {t(`history.errors.${result.error}`)}
        </p>
      )}
      {items?.length === 0 && (
        <p className="research-status" role="status" data-testid="history-empty">
          {t(offset === 0 ? "history.list.empty" : "history.list.emptyPage")}
        </p>
      )}
      {items && items.length > 0 && (
        <ul className="history-list" aria-label={t("history.list.entries")}>
          {items.map((entry) => (
            <li key={entry.id}>
              <button
                className="example-button history-entry-button"
                id={`history-entry-${entry.id}`}
                aria-labelledby={`history-company-${entry.id} history-time-${entry.id}`}
                data-testid="history-entry"
                type="button"
                onClick={() => onOpen(entry)}
              >
                <span className="history-company" id={`history-company-${entry.id}`}>{entry.company_name}</span>
                <HistoryTimestamp timestamp={entry.created_at} id={`history-time-${entry.id}`} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <nav className="research-actions" aria-label={t("history.list.pagination")}>
        <button
          className="example-button"
          aria-disabled={offset === 0}
          type="button"
          onClick={() => { if (offset > 0) changePage(previous); }}
        >
          {t("history.list.previous")}
        </button>
        <span className="research-count">{t("history.list.page", { number: offset / HISTORY_PAGE_SIZE + 1 })}</span>
        <button
          className="example-button"
          aria-disabled={!canGoNext}
          type="button"
          onClick={() => { if (canGoNext) changePage(next); }}
        >
          {t("history.list.next")}
        </button>
      </nav>
    </>
  );
}

function EntryContent({ entry }: { entry: HistoryEntry }) {
  const { t } = useTranslation();
  const saved = entry.submitted_provenance;
  const provenance = [
    { label: "provider", value: saved?.provider },
    { label: "model", value: saved?.model },
    { label: "promptVersion", value: saved?.prompt_version },
  ].filter(({ value }) => value != null);

  return (
    <>
      <ResearchAnalysisResult
        analysis={entry.analysis}
        metadata={
          <p className="research-count">
            {t("history.detail.created")} <HistoryTimestamp timestamp={entry.created_at} />
          </p>
        }
      />
      <section className="history-sources" aria-labelledby="history-sources-title">
        <h3 id="history-sources-title">{t("history.detail.sources")}</h3>
        <ul>
          {entry.sources.map((source) => (
            <li key={source.source_id} data-testid="history-source">
              <h4 className="preserved-text" data-testid="history-source-id">{source.source_id}</h4>
              <p className="preserved-text" data-testid="history-source-text">{source.text}</p>
            </li>
          ))}
        </ul>
      </section>
      {provenance.length > 0 && (
        <section className="history-provenance" aria-labelledby="history-provenance-title">
          <h3 id="history-provenance-title">{t("history.detail.provenance")}</h3>
          <dl>
            {provenance.map(({ label, value }) => (
              <div key={label}>
                <dt>{t(`history.detail.${label}`)}</dt>
                <dd className="preserved-text">{value}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}
    </>
  );
}

interface DeleteDialogProps {
  entry: HistoryEntry;
  onCancel: () => void;
  onConfirm: () => void;
}

function DeleteDialog({ entry, onCancel, onConfirm }: DeleteDialogProps) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);

  useLayoutEffect(() => {
    const element = dialog.current;
    if (element && !element.open) {
      element.showModal();
      cancel.current?.focus();
    }
  }, []);

  function close(action: () => void) {
    if (dialog.current?.open) {
      dialog.current.close();
      action();
    }
  }

  return (
    <dialog
      className="history-dialog"
      aria-labelledby="history-delete-title"
      aria-describedby="history-delete-description history-delete-note"
      onCancel={(event) => {
        event.preventDefault();
        close(onCancel);
      }}
      ref={dialog}
      data-testid="history-delete-dialog"
    >
      <h3 id="history-delete-title">{t("history.delete.title")}</h3>
      <p className="preserved-text" id="history-delete-description">
        {t("history.delete.confirmEntry", { company: entry.company_name })}
        {" "}<HistoryTimestamp timestamp={entry.created_at} />
      </p>
      <p id="history-delete-note">{t("history.delete.note")}</p>
      <div className="research-actions">
        <button
          className="example-button"
          type="button"
          onClick={() => close(onCancel)}
          ref={cancel}
          data-testid="history-delete-cancel"
        >
          {t("history.delete.cancel")}
        </button>
        <button
          className="delete-button"
          type="button"
          onClick={() => close(onConfirm)}
          data-testid="history-delete-confirm"
        >
          {t("history.delete.confirm")}
        </button>
      </div>
    </dialog>
  );
}

interface HistoryDetailProps {
  entry: HistorySummary;
  deletionStatus?: DeletionStatus;
  onBack: (missing: boolean) => void;
  onDelete: (entry: HistorySummary) => void;
  onEntryChecked: (entry: HistorySummary, exists: boolean, rechecked: boolean) => void;
}

function HistoryDetail({ entry, deletionStatus, onBack, onDelete, onEntryChecked }: HistoryDetailProps) {
  const { t } = useTranslation();
  const [result, setResult] = useState<ReadResult<HistoryEntry> | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [confirming, setConfirming] = useState(false);
  const deleteButton = useRef<HTMLButtonElement>(null);
  const backButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    void getHistoryEntry(entry.id, controller.signal).then((response) => {
      if (controller.signal.aborted) {
        return;
      }
      setResult(response.ok
        ? { state: "loaded", data: response.value }
        : { state: "error", error: response.error });
      if (response.ok || response.error === "missing") {
        onEntryChecked(entry, response.ok, refresh > 0);
      }
    });
    return () => controller.abort();
  }, [entry, refresh, onEntryChecked]);

  function refreshEntry() {
    backButton.current?.focus();
    setResult(null);
    setRefresh((current) => current + 1);
  }

  function closeConfirmation() {
    setConfirming(false);
    deleteButton.current?.focus();
  }

  const missing = result?.state === "error" && result.error === "missing";
  const canDelete = deletionStatus !== "pending" && deletionStatus !== "uncertain";

  return (
    <>
      <div className="research-actions">
        <button
          className="example-button"
          type="button"
          data-testid="history-back"
          onClick={() => onBack(missing)}
          ref={backButton}
        >
          {t("history.detail.back")}
        </button>
        {((result?.state === "error" && !missing) || deletionStatus === "uncertain") && (
          <button className="example-button" type="button" onClick={refreshEntry}>
            {t("history.detail.refresh")}
          </button>
        )}
      </div>
      {result === null && <p className="research-status" role="status">{t("history.detail.loading")}</p>}
      {result?.state === "error" && (
        <p className="research-feedback" role="alert">{t(`history.errors.${result.error}`)}</p>
      )}
      {result?.state === "loaded" && (
        <>
          <EntryContent entry={result.data} />
          <div className="research-actions">
            <button
              className="delete-button"
              type="button"
              data-testid="history-delete"
              aria-disabled={!canDelete}
              onClick={() => {
                if (canDelete) {
                  setConfirming(true);
                }
              }}
              ref={deleteButton}
            >
              {t("history.delete.action")}
            </button>
          </div>
          {confirming && (
            <DeleteDialog
              entry={result.data}
              onCancel={closeConfirmation}
              onConfirm={() => {
                closeConfirmation();
                onDelete(entry);
              }}
            />
          )}
        </>
      )}
    </>
  );
}

interface HistoryPanelProps {
  offset: number;
  revision: number;
  reconcileAfterDeletion: boolean;
  deletions: ReadonlyMap<string, DeletionReport>;
  onDelete: HistoryDetailProps["onDelete"];
  onEntryChecked: HistoryDetailProps["onEntryChecked"];
  onPageChange: (offset: number) => void;
  onPageFallback: (offset: number) => void;
}

export default function HistoryPanel({
  offset, revision, reconcileAfterDeletion, deletions, onDelete, onEntryChecked, onPageChange, onPageFallback,
}: HistoryPanelProps) {
  const { t } = useTranslation();
  const [selected, setSelected] = useState<HistorySummary | null>(null);
  const [restoreEntry, setRestoreEntry] = useState<string | null>(null);
  const [reconcileEmptyPage, setReconcileEmptyPage] = useState(false);
  const panel = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const focusHeading = useRef(false);
  const deletionStatus = selected ? deletions.get(selected.id)?.status : undefined;

  useLayoutEffect(() => {
    if (selected && (deletionStatus === "deleted" || deletionStatus === "missing")) {
      // Capture focus while the deleted entry's controls are still mounted.
      focusHeading.current = Boolean(panel.current?.contains(document.activeElement));
      // eslint-disable-next-line react/set-state-in-effect
      setRestoreEntry(null);
      setSelected(null);
      return;
    }
    if (focusHeading.current) {
      heading.current?.focus();
      focusHeading.current = false;
    }
  }, [selected, deletionStatus]);

  function openEntry(entry: HistorySummary) {
    focusHeading.current = true;
    setSelected(entry);
  }

  function backToList(missing: boolean) {
    focusHeading.current = true;
    setRestoreEntry(missing ? null : selected?.id ?? null);
    setReconcileEmptyPage(missing);
    setSelected(null);
  }

  function changePage(next: number) {
    setRestoreEntry(null);
    setReconcileEmptyPage(false);
    onPageChange(next);
  }

  return (
    <section ref={panel} className="research-card history-card" aria-labelledby="history-title" data-testid="history-panel">
      <div className="research-heading">
        <h2 id="history-title" ref={heading} tabIndex={-1}>
          {t(selected ? "history.detail.title" : "history.list.title")}
        </h2>
      </div>
      {selected ? (
        <HistoryDetail
          entry={selected}
          deletionStatus={deletionStatus}
          onBack={backToList}
          onDelete={onDelete}
          onEntryChecked={onEntryChecked}
        />
      ) : (
        <HistoryList
          offset={offset}
          revision={revision}
          reconcileEmptyPage={reconcileEmptyPage || reconcileAfterDeletion}
          restoreEntry={restoreEntry}
          heading={heading}
          onOpen={openEntry}
          onPageChange={changePage}
          onPageFallback={onPageFallback}
        />
      )}
    </section>
  );
}
