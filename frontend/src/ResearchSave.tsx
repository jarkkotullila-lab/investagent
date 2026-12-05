import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { saveResearch, type CompletedResearch } from "./historyApi";

type SaveState = "idle" | "saving" | "saved" | "rejected" | "storage" | "uncertain";

interface Props {
  research: CompletedResearch;
  onHistoryChanged: () => void;
  isSavedEntryAbsent: (id: string) => boolean;
  onPendingChange: (pending: boolean) => void;
}

export default function ResearchSave({ research, onHistoryChanged, isSavedEntryAbsent, onPendingChange }: Props) {
  const { t } = useTranslation();
  const requestLocked = useRef(false);
  const [savedId, setSavedId] = useState<string | null>(null);
  const [state, setState] = useState<SaveState>("idle");
  const failed = state === "rejected" || state === "storage";
  const locked = state === "saving" || state === "saved" || state === "uncertain";
  const isError = failed || state === "uncertain";
  const feedback = savedId && isSavedEntryAbsent(savedId) ? "removed" : state;

  async function save() {
    if (requestLocked.current) {
      return;
    }
    requestLocked.current = true;
    onPendingChange(true);
    setState("saving");

    const result = await saveResearch(research);
    if (result.ok) {
      setSavedId(result.value.id);
      setState("saved");
      onHistoryChanged();
    } else if (result.error === "rejected" || result.error === "storage") {
      requestLocked.current = false;
      setState(result.error);
    } else {
      setState("uncertain");
      onHistoryChanged();
    }
    onPendingChange(false);
  }

  return (
    <div className="save-research">
      <p className="research-count" id="research-save-note">{t("history.save.note")}</p>
      <button
        className="example-button"
        type="button"
        data-testid="research-save"
        aria-describedby="research-save-note"
        aria-disabled={locked}
        onClick={() => void save()}
      >
        {t(failed ? "history.save.retry" : "history.save.action")}
      </button>
      {state !== "idle" && (
        <p
          className={`research-status research-status--${isError ? "error" : "normal"}`}
          data-testid="research-save-status"
          role={isError ? "alert" : "status"}
        >
          {t(`history.save.${feedback}`)}
        </p>
      )}
    </div>
  );
}
