import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { listHistory, type CompletedResearch, type HistoryEntry } from "./historyApi";
import i18n from "./i18n";

const historyPath = "/api/v1/research/history";
const analyzePath = "/api/v1/research/analyze";
const firstPage = `${historyPath}?limit=20&offset=0`;
const secondPage = `${historyPath}?limit=20&offset=20`;
const timestamp = "2026-11-25T10:15:30.123456Z";
const request = {
  company_name: " Synthetic Company ",
  sources: [
    { source_id: " report ", text: " Original text\n  <script>test()</script> " },
    { source_id: "strategy", text: "Synthetic follow-up." },
  ],
};
const analysis = {
  company_name: "Synthetic Company",
  summary: "Summary\n  <img src=x onerror=alert(1)>",
  opportunities: ["Synthetic opportunity."],
  risks: ["Synthetic risk."],
  source_references: ["strategy", " report "],
};

function entry(index = 1, company = analysis.company_name, research = { request, analysis }): HistoryEntry {
  return {
    id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    company_name: company,
    created_at: timestamp,
    submitted_provenance: null,
    sources: research.request.sources,
    analysis: { ...research.analysis, company_name: company },
  };
}

function fullFirstPage() {
  // The backend orders timestamps newest first and breaks ties by descending UUID.
  return Array.from({ length: 20 }, (_, index) => ({
    ...entry(20 - index, `Company ${(index * 7) % 20}`),
    created_at: `2026-11-25T10:15:${30 - Math.floor(index / 2)}.123456Z`,
  }));
}

function olderEntry(company: string) {
  return { ...entry(21, company), created_at: "2026-11-25T10:15:20.123456Z" };
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

function page(entries: HistoryEntry[], offset = 0) {
  return json({
    items: entries.map(({ id, company_name, created_at, submitted_provenance }) =>
      ({ id, company_name, created_at, submitted_provenance }),
    ),
    limit: 20,
    offset,
  });
}

function deferredResponse() {
  let resolve!: (value: Response) => void;
  const promise = new Promise<Response>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function httpError(status: number) {
  return json({ detail: "SECRET: original source text, SQL, and database path" }, status);
}

const mockFetch = vi.fn<typeof fetch>();
const readHistory = vi.fn<(path: string, init?: RequestInit) => Response | Promise<Response>>();

function wireNetwork({ aiStatus = "disabled", analyze = () => json(analysis) }: {
  aiStatus?: string;
  analyze?: () => Response | Promise<Response>;
} = {}) {
  mockFetch.mockImplementation(async (input, init) => {
    const path = String(input);
    if (path === "/api/v1/health") {
      return new Response(null);
    }
    if (path === "/api/v1/ai/status") {
      return json({ status: aiStatus, model: null });
    }
    if (path === analyzePath) {
      return analyze();
    }
    if (path.startsWith(historyPath)) {
      return readHistory(path, init);
    }
    throw new Error(`Unexpected request for ${path}`);
  });
}

function writes(method: "POST" | "DELETE") {
  return readHistory.mock.calls.filter(([, init]) => init?.method === method);
}

function button(name: string | RegExp) {
  return screen.getByRole("button", { name });
}

function fillResearch() {
  fireEvent.change(screen.getByRole("textbox", { name: "Company name" }), {
    target: { value: request.company_name },
  });
  fireEvent.click(button("Add source"));
  request.sources.forEach((source, index) => {
    const editor = within(screen.getByRole("group", { name: `Source ${index + 1}` }));
    fireEvent.change(editor.getByRole("textbox", { name: "Source ID" }), {
      target: { value: source.source_id },
    });
    fireEvent.change(editor.getByRole("textbox", { name: "Source text" }), {
      target: { value: source.text },
    });
  });
}

async function generateResearch() {
  fillResearch();
  fireEvent.click(button("Analyze research"));
  await screen.findByText("Research analysis complete.");
}

async function showEntry(company: string | RegExp = /^Synthetic Company /) {
  fireEvent.click(button("History"));
  fireEvent.click(await screen.findByRole("button", { name: company }));
  await screen.findByRole("heading", { name: "Original sources" });
}

function useOneEntry({ item = entry(), remove }: {
  item?: HistoryEntry;
  remove?: () => Response | Promise<Response>;
} = {}) {
  let exists = true;
  readHistory.mockImplementation(async (path, init) => {
    if (path === firstPage) {
      return page(exists ? [item] : []);
    }
    if (path === `${historyPath}/${item.id}`) {
      if (init?.method === "DELETE") {
        const response = await (remove?.() ?? new Response(null, { status: 204 }));
        if (response.status === 204 || response.status === 404) {
          exists = false;
        }
        return response;
      }
      return exists ? json(item) : httpError(404);
    }
    return httpError(500);
  });
}

beforeAll(() => {
  // jsdom provides HTMLDialogElement without the native modal methods.
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: { configurable: true, value(this: HTMLDialogElement) { this.open = true; } },
    close: { configurable: true, value(this: HTMLDialogElement) { this.open = false; } },
  });
});

afterAll(() => {
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
});

beforeEach(async () => {
  await i18n.changeLanguage("en");
  mockFetch.mockReset();
  readHistory.mockReset().mockImplementation(() => page([]));
  vi.stubGlobal("fetch", mockFetch);
  wireNetwork();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("explicit research saving", () => {
  it("saves the exact multi-source snapshot once and refreshes an open history view", async () => {
    const response = deferredResponse();
    const staleList = deferredResponse();
    let saveCompleted = false;
    readHistory.mockImplementation((path, init) => {
      if (path === historyPath && init?.method === "POST") {
        return response.promise;
      }
      return saveCompleted ? page([entry()]) : staleList.promise;
    });
    render(<App />);
    await generateResearch();

    expect(writes("POST")).toHaveLength(0);
    const save = button("Save research");
    expect(save).toHaveAccessibleDescription(/original source text and analysis.*local plaintext database/i);
    fireEvent.click(save);
    fireEvent.click(save);
    expect(save).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByText("Saving research…")).toHaveRole("status");
    expect(screen.getByRole("textbox", { name: "Company name" })).toBeDisabled();
    expect(writes("POST")).toHaveLength(1);
    expect(JSON.parse(String(writes("POST")[0][1]?.body))).toStrictEqual({ request, analysis });

    fireEvent.click(button("History"));
    expect(screen.getByRole("heading", { name: "Research history" })).toHaveFocus();
    expect(screen.getByText("Loading research history…")).toHaveRole("status");
    saveCompleted = true;
    await act(async () => response.resolve(json(entry(), 201)));
    expect(await screen.findByRole("button", { name: /^Synthetic Company / })).toBeVisible();
    expect(readHistory.mock.calls.find(([path]) => path === firstPage)?.[1]?.signal?.aborted).toBe(true);
    await act(async () => staleList.resolve(page([])));
    expect(screen.queryByText("No saved research yet.")).not.toBeInTheDocument();

    fireEvent.click(button("Research"));
    expect(screen.getByRole("heading", { name: "Research analysis" })).toHaveFocus();
    expect(screen.getByText("Research saved.")).toHaveRole("status");
    fireEvent.click(button("Save research"));
    expect(writes("POST")).toHaveLength(1);
    expect(mockFetch.mock.calls.filter(([path]) => path === analyzePath)).toHaveLength(1);
  });

  it.each([
    [422, /save request was rejected/i],
    [503, /research was not saved/i],
  ])("keeps the result and permits explicit retry after HTTP %i", async (status, feedback) => {
    readHistory.mockReturnValueOnce(httpError(status)).mockReturnValueOnce(json(entry(), 201));
    render(<App />);
    await generateResearch();
    fireEvent.click(button("Save research"));
    expect(await screen.findByRole("alert")).toHaveTextContent(feedback);
    expect(screen.queryByText(/SECRET/)).not.toBeInTheDocument();
    expect(screen.getByTestId("analysis-summary").textContent).toBe(analysis.summary);
    expect(writes("POST")).toHaveLength(1);

    fireEvent.click(button("Retry save"));
    expect(await screen.findByText("Research saved.")).toBeVisible();
    expect(writes("POST").map(([, init]) => JSON.parse(String(init?.body)))).toStrictEqual([
      { request, analysis }, { request, analysis },
    ]);
  });

  it.each(["network rejection", "malformed 201", "mismatched 201", "HTTP 500"])(
    "treats %s as an uncertain save without repeating the request",
    async (failure) => {
      readHistory.mockImplementation(() => {
        if (failure === "network rejection") {
          throw new TypeError("SECRET network failure");
        }
        if (failure === "malformed 201") {
          return new Response("broken JSON", { status: 201 });
        }
        return failure === "HTTP 500" ? httpError(500) : json(entry(1, "Another company"), 201);
      });
      render(<App />);
      await generateResearch();
      fireEvent.click(button("Save research"));
      expect(await screen.findByRole("alert")).toHaveTextContent(/save could not be confirmed.*check history/i);
      fireEvent.click(button("Save research"));
      expect(writes("POST")).toHaveLength(1);
      expect(screen.queryByText(/SECRET/)).not.toBeInTheDocument();
      expect(screen.getByTestId("analysis-summary").textContent).toBe(analysis.summary);
    },
  );

  it("clears the save action when the draft diverges and pairs a new result with the new snapshot", async () => {
    const revised = { ...analysis, summary: "Revised result." };
    const newRequest = { ...request, sources: [{ ...request.sources[0], text: "New text" }, request.sources[1]] };
    const analyze = vi.fn().mockImplementationOnce(() => json(analysis)).mockImplementationOnce(() => json(revised));
    wireNetwork({ analyze });
    readHistory.mockImplementation((_path, init) => {
      const completed: CompletedResearch = JSON.parse(String(init?.body));
      return json(entry(2, revised.company_name, completed), 201);
    });
    render(<App />);
    await generateResearch();

    const source = within(screen.getByRole("group", { name: "Source 1" }));
    fireEvent.change(source.getByRole("textbox", { name: "Source text" }), { target: { value: "New text" } });
    expect(screen.queryByRole("button", { name: "Save research" })).not.toBeInTheDocument();
    expect(writes("POST")).toHaveLength(0);

    fireEvent.click(button("Analyze research"));
    await screen.findByText("Revised result.");
    fireEvent.click(button("Save research"));
    expect(await screen.findByText("Research saved.")).toBeVisible();
    expect(JSON.parse(String(writes("POST")[0][1]?.body))).toStrictEqual({ request: newRequest, analysis: revised });
  });
});

describe("research history browsing", () => {
  it("loads ordered pages and restores focus and pagination after inspecting a saved entry", async () => {
    const first = fullFirstPage();
    const last = olderEntry("Another company");
    readHistory.mockImplementation((path) => {
      if (path === firstPage) return page(first);
      if (path === secondPage) return page([last], 20);
      return json(last);
    });
    render(<App />);
    fireEvent.click(button("History"));
    expect(screen.getByText("Loading research history…")).toBeVisible();
    const entries = await screen.findByRole("list", { name: "Saved research entries" });
    expect(within(entries).getAllByRole("button").map((item) => item.firstChild?.textContent))
      .toEqual(first.map((item) => item.company_name));
    const time = entries.querySelector("time");
    expect(time).toHaveAttribute("datetime", timestamp);
    expect(time).toHaveTextContent(/25 Nov 2026.*10:15:30.*UTC/);
    expect(button("Previous page")).toHaveAttribute("aria-disabled", "true");

    fireEvent.click(button("Next page"));
    const open = await screen.findByRole("button", { name: /^Another company / });
    expect(screen.getByText("Page 2")).toBeVisible();
    expect(button("Next page")).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(open);
    expect(screen.getByRole("heading", { name: "Saved research" })).toHaveFocus();
    await screen.findByRole("heading", { name: "Original sources" });
    fireEvent.click(button("Back to history"));
    expect(await screen.findByRole("button", { name: /^Another company / })).toHaveFocus();
    expect(screen.getByText("Page 2")).toBeVisible();
    fireEvent.click(button("Previous page"));
    await screen.findByRole("button", { name: /^Company 0 / });
    expect(readHistory.mock.calls.map(([path]) => path)).toEqual([
      firstPage, secondPage, `${historyPath}/${last.id}`, secondPage, firstPage,
    ]);
  });

  it("shows a navigable empty next page after exactly 20 records", async () => {
    const first = fullFirstPage();
    readHistory.mockImplementation((path) => path === firstPage ? page(first) : page([], 20));
    render(<App />);
    fireEvent.click(button("History"));
    await screen.findByRole("button", { name: /^Company 0 / });
    fireEvent.click(button("Next page"));
    expect(await screen.findByText(/there are no entries on this page/i)).toHaveRole("status");
    expect(screen.queryByText("No saved research yet.")).not.toBeInTheDocument();
    expect(screen.getByText("Page 2")).toBeVisible();
    expect(button("Next page")).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(button("Next page"));
    expect(readHistory.mock.calls.map(([path]) => path)).toEqual([firstPage, secondPage]);

    fireEvent.click(button("Previous page"));
    const entries = await screen.findByRole("list", { name: "Saved research entries" });
    expect(within(entries).getAllByRole("button").map((item) => item.firstChild?.textContent))
      .toEqual(first.map((item) => item.company_name));
    expect(screen.getByText("Page 1")).toBeVisible();
    expect(readHistory.mock.calls.map(([path]) => path)).toEqual([firstPage, secondPage, firstPage]);
  });

  it.each([
    ["storage", /local research storage is unavailable/i],
    ["validation", /history request was rejected/i],
    ["network", /could not connect to research history/i],
    ["malformed", /unexpected response/i],
  ])("displays a %s failure separately from an empty history and retries", async (failure, message) => {
    readHistory.mockImplementationOnce(() => {
      if (failure === "network") throw new TypeError("SECRET");
      if (failure === "malformed") return json({ items: [], limit: 20, offset: 20 });
      return httpError(failure === "storage" ? 503 : 422);
    });
    render(<App />);
    fireEvent.click(button("History"));
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    expect(screen.queryByText("No saved research yet.")).not.toBeInTheDocument();
    expect(screen.queryByText(/SECRET/)).not.toBeInTheDocument();
    fireEvent.click(button("Retry history"));
    expect(await screen.findByText("No saved research yet.")).toHaveRole("status");
    expect(readHistory.mock.calls.map(([path]) => path)).toEqual([firstPage, firstPage]);
  });

  it("ignores an older page response after returning from a pending next page", async () => {
    const lastPage = deferredResponse();
    const first = fullFirstPage();
    readHistory.mockImplementation((path) => path === secondPage ? lastPage.promise : page(first));
    render(<App />);
    fireEvent.click(button("History"));
    await screen.findByRole("button", { name: /^Company 0 / });
    fireEvent.click(button("Next page"));
    expect(screen.getByText("Loading research history…")).toBeVisible();
    fireEvent.click(button("Previous page"));
    await screen.findByRole("button", { name: /^Company 0 / });

    await act(async () => lastPage.resolve(page([olderEntry("Stale page")], 20)));
    expect(screen.queryByRole("button", { name: /Stale page/ })).not.toBeInTheDocument();
    expect(readHistory.mock.calls[1][1]?.signal?.aborted).toBe(true);
  });

  it("shows a missing entry and ignores a detail response from a closed entry", async () => {
    const pending = deferredResponse();
    const first = entry(1, "Slow entry");
    const second = entry(2, "Missing entry");
    const third = entry(3, "Current entry");
    readHistory.mockImplementation((path) => {
      if (path === firstPage) return page([first, second, third]);
      if (path.endsWith(first.id)) return pending.promise;
      return path.endsWith(second.id) ? httpError(404) : json(third);
    });
    render(<App />);
    fireEvent.click(button("History"));
    fireEvent.click(await screen.findByRole("button", { name: /^Slow entry / }));
    expect(screen.getByText("Loading saved research…")).toBeVisible();
    fireEvent.click(button("Back to history"));
    fireEvent.click(await screen.findByRole("button", { name: /^Missing entry / }));
    expect(await screen.findByRole("alert")).toHaveTextContent("This saved entry no longer exists.");
    fireEvent.click(button("Back to history"));
    fireEvent.click(await screen.findByRole("button", { name: /^Current entry / }));
    await screen.findByRole("heading", { name: "Current entry" });
    await act(async () => pending.resolve(json(first)));
    expect(screen.queryByRole("heading", { name: "Slow entry" })).not.toBeInTheDocument();
    expect(readHistory.mock.calls.find(([path]) => path.endsWith(first.id))?.[1]?.signal?.aborted).toBe(true);
  });

  it("rejects a valid entry returned for the wrong ID and can reload the detail", async () => {
    readHistory.mockReturnValueOnce(page([entry()]))
      .mockReturnValueOnce(json(entry(2)))
      .mockReturnValueOnce(json(entry()));
    render(<App />);
    fireEvent.click(button("History"));
    fireEvent.click(await screen.findByRole("button", { name: /^Synthetic Company / }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/unexpected response/i);
    fireEvent.click(button("Check entry again"));
    expect(await screen.findByRole("heading", { name: "Original sources" })).toBeVisible();
  });

  it("preserves exact plain-text content, shows unverified caller metadata, and switches language in place", async () => {
    useOneEntry({ item: {
      ...entry(),
      submitted_provenance: { provider: "<script>caller</script>", model: null, prompt_version: "v1" },
    } });
    wireNetwork({ aiStatus: "ollama_unavailable" });
    const user = userEvent.setup();
    render(<App />);
    await showEntry();
    expect(await screen.findByText("Ollama is unavailable.")).toBeVisible();
    const history = within(screen.getByRole("region", { name: "Saved research" }));
    expect(history.getByTestId("analysis-summary").textContent).toBe(analysis.summary);
    expect(history.getByTestId("analysis-opportunities")).toHaveTextContent(analysis.opportunities[0]);
    expect(history.getByTestId("analysis-risks")).toHaveTextContent(analysis.risks[0]);
    expect(within(history.getByTestId("analysis-source-references")).getAllByRole("listitem")
      .map((item) => item.textContent)).toEqual(analysis.source_references);
    expect(history.getAllByTestId("history-source-id").map((node) => node.textContent))
      .toEqual(request.sources.map((source) => source.source_id));
    expect(history.getAllByTestId("history-source-text").map((node) => node.textContent))
      .toEqual(request.sources.map((source) => source.text));
    expect(screen.getByText(/provenance supplied by the caller.*unverified/i)).toBeVisible();
    expect(screen.getByText("<script>caller</script>")).toBeVisible();
    expect(screen.getByTestId("history-panel").querySelector("img, script")).toBeNull();

    await user.selectOptions(screen.getByRole("combobox", { name: "Language" }), "fi");
    expect(screen.getByRole("heading", { name: "Tallennettu tutkimus" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "Alkuperäiset lähteet" })).toBeVisible();
    const time = screen.getByTestId("history-panel").querySelector("time");
    expect(time).toHaveAttribute("datetime", timestamp);
    expect(time).toHaveTextContent(/25\. marraskuuta 2026|25\. marrask\. 2026|25\. marras 2026|25\.11\.2026/);
    expect(readHistory).toHaveBeenCalledTimes(2);
    expect(mockFetch.mock.calls.filter(([path]) => path === analyzePath)).toHaveLength(0);
  });

  it("preserves the draft, editor identities, and completed analysis across pending navigation and language changes", async () => {
    const response = deferredResponse();
    wireNetwork({ analyze: () => response.promise });
    render(<App />);
    fillResearch();
    const company = screen.getByRole("textbox", { name: "Company name" });
    const firstId = screen.getAllByRole("textbox", { name: "Source ID" })[0];
    const secondId = screen.getAllByRole("textbox", { name: "Source ID" })[1];
    fireEvent.click(button("Analyze research"));
    fireEvent.click(button("History"));
    await screen.findByText("No saved research yet.");
    fireEvent.change(screen.getByRole("combobox", { name: "Language" }), { target: { value: "fi" } });
    await screen.findByText("Tallennettuja tutkimuksia ei vielä ole.");
    await act(async () => response.resolve(json(analysis)));
    expect(screen.queryByRole("heading", { name: analysis.company_name })).not.toBeInTheDocument();

    fireEvent.click(button("Tutkimus"));
    expect(screen.getByRole("textbox", { name: "Yrityksen nimi" })).toBe(company);
    expect(company).toHaveValue(request.company_name);
    expect(screen.getAllByRole("textbox", { name: "Lähteen tunniste" })).toEqual([firstId, secondId]);
    expect(firstId).toHaveValue(request.sources[0].source_id);
    expect(secondId).toHaveValue(request.sources[1].source_id);
    expect(screen.getByRole("heading", { name: analysis.company_name })).toBeVisible();
    expect(button("Tallenna tutkimus")).toBeVisible();
    expect(writes("POST")).toHaveLength(0);
  });

  it("allows research after history fails and allows history after a disabled analysis", async () => {
    readHistory.mockReturnValueOnce(httpError(503));
    const analyze = vi.fn().mockReturnValueOnce(httpError(501)).mockImplementationOnce(() => json(analysis));
    wireNetwork({ analyze });
    render(<App />);
    fireEvent.click(button("History"));
    await screen.findByText("Local research storage is unavailable.");
    fireEvent.click(button("Research"));
    fillResearch();
    fireEvent.click(button("Analyze research"));
    await screen.findByText(/enable the local ollama provider to analyze research/i);
    fireEvent.click(button("History"));
    expect(await screen.findByText("No saved research yet.")).toBeVisible();
    fireEvent.click(button("Research"));
    fireEvent.click(button("Analyze research"));
    expect(await screen.findByText("Research analysis complete.")).toBeVisible();
  });
});

describe("research deletion", () => {
  it("confirms the entry, restores focus on cancellation, and protects a pending 204 deletion", async () => {
    const response = deferredResponse();
    useOneEntry({ remove: () => response.promise });
    const user = userEvent.setup();
    render(<App />);
    await showEntry();
    const remove = button("Delete saved research");

    await user.click(remove);
    const dialog = screen.getByRole("dialog", { name: "Delete this saved research?" });
    expect(dialog).toHaveAccessibleDescription(/Synthetic Company.*recoverable copies/i);
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus();
    await user.click(button("Cancel"));
    expect(remove).toHaveFocus();
    expect(writes("DELETE")).toHaveLength(0);

    await user.click(remove);
    fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));
    expect(remove).toHaveFocus();
    expect(writes("DELETE")).toHaveLength(0);

    await user.click(remove);
    const confirm = button("Delete entry");
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(remove).toHaveFocus();
    expect(remove).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(remove);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByText("Deleting saved research…")).toHaveRole("status");
    expect(writes("DELETE")).toHaveLength(1);

    await act(async () => response.resolve(new Response(null, { status: 204 })));
    expect(screen.getByRole("heading", { name: "Research history" })).toHaveFocus();
    expect(await screen.findByText("Saved research deleted.")).toHaveRole("status");
    expect(await screen.findByText("No saved research yet.")).toBeVisible();
    expect(writes("DELETE")[0][0]).toBe(`${historyPath}/${entry().id}`);
  });

  it("allows keyboard navigation during deletion and leaves a different detail and its focus intact", async () => {
    const response = deferredResponse();
    const removed = entry(2, "Entry being deleted");
    const other = entry(1, "Unrelated entry");
    let exists = true;
    readHistory.mockImplementation(async (path, init) => {
      if (init?.method === "DELETE") {
        const deleted = await response.promise;
        exists = false;
        return deleted;
      }
      if (path === firstPage) return page(exists ? [removed, other] : [other]);
      return json(path.endsWith(removed.id) ? removed : other);
    });
    const user = userEvent.setup();
    render(<App />);
    await generateResearch();
    await showEntry(/^Entry being deleted /);
    await user.click(button("Delete saved research"));
    await user.tab();
    expect(button("Delete entry")).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByText("Deleting saved research…")).toHaveAccessibleDescription(removed.company_name);
    expect(button("Delete saved research")).toHaveFocus();
    await user.tab({ shift: true });
    expect(button("Back to history")).toHaveFocus();
    await user.tab({ shift: true });
    expect(button("History")).toHaveFocus();
    await user.tab({ shift: true });
    expect(button("Research")).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("heading", { name: "Research analysis" })).toHaveFocus();
    expect(screen.getByRole("textbox", { name: "Company name" })).toHaveValue(request.company_name);
    expect(screen.getByTestId("analysis-summary").textContent).toBe(analysis.summary);
    expect(writes("DELETE")).toHaveLength(1);

    await showEntry(/^Unrelated entry /);
    const back = button("Back to history");
    back.focus();
    await act(async () => response.resolve(new Response(null, { status: 204 })));
    expect(screen.getByText("Saved research deleted.")).toHaveAccessibleDescription(removed.company_name);
    expect(screen.getByRole("heading", { name: "Unrelated entry" })).toBeVisible();
    expect(back).toHaveFocus();
    await user.click(back);
    expect(await screen.findByRole("button", { name: /^Unrelated entry / })).toBeVisible();
    expect(screen.queryByRole("button", { name: /^Entry being deleted / })).not.toBeInTheDocument();
    expect(writes("DELETE").map(([path]) => path)).toEqual([`${historyPath}/${removed.id}`]);
  });

  it.each(["saved entry", "different entry", "missing on recheck", "confirmed failure"])(
    "reconciles save feedback when deleting the %s",
    async (target) => {
      const saved = entry(2);
      const other = entry(1, "Unrelated company");
      const removed = target === "different entry" ? other : saved;
      let exists = true;
      readHistory.mockImplementation((path, init) => {
        if (init?.method === "POST") return json(saved, 201);
        if (init?.method === "DELETE") {
          if (target === "confirmed failure") return httpError(503);
          exists = false;
          if (target === "missing on recheck") throw new TypeError("Synthetic response loss");
          return new Response(null, { status: 204 });
        }
        if (path === firstPage) return page(exists ? [saved, other] : [removed === saved ? other : saved]);
        if (path.endsWith(removed.id)) return exists ? json(removed) : httpError(404);
        return httpError(500);
      });
      render(<App />);
      await generateResearch();
      fireEvent.click(button("Save research"));
      await screen.findByText("Research saved.");
      await showEntry(new RegExp(`^${removed.company_name} `));
      fireEvent.click(button("Delete saved research"));
      fireEvent.click(button("Delete entry"));
      if (target === "missing on recheck") {
        await screen.findByText(/deletion could not be confirmed/i);
        expect(screen.getByTestId("research-save-status")).toHaveTextContent("Research saved.");
        fireEvent.click(button("Check entry again"));
        expect(await screen.findByText("This saved entry no longer exists.")).toBeVisible();
      } else if (target === "confirmed failure") {
        expect(await screen.findByRole("alert")).toHaveTextContent(/local storage is unavailable/i);
      } else {
        await screen.findByText("Saved research deleted.");
      }
      fireEvent.click(button("Research"));

      const message = target === "different entry" || target === "confirmed failure"
        ? "Research saved."
        : "This saved research was removed from history.";
      expect(screen.getByText(message)).toHaveRole("status");
      expect(screen.getByTestId("analysis-summary").textContent).toBe(analysis.summary);
      expect(button("Save research")).toHaveAttribute("aria-disabled", "true");
      fireEvent.click(button("Save research"));
      expect(writes("POST")).toHaveLength(1);
    },
  );

  it("retains the entry after a storage failure and retries only after a new confirmation", async () => {
    const removeApi = vi.fn().mockReturnValueOnce(httpError(503)).mockReturnValueOnce(new Response(null, { status: 204 }));
    useOneEntry({ remove: removeApi });
    render(<App />);
    await showEntry();
    fireEvent.click(button("Delete saved research"));
    fireEvent.click(button("Delete entry"));
    expect(await screen.findByRole("alert")).toHaveTextContent(/local storage is unavailable/i);
    expect(screen.getByRole("heading", { name: analysis.company_name })).toBeVisible();
    expect(button("Delete saved research")).toHaveFocus();
    fireEvent.click(button("Delete saved research"));
    expect(writes("DELETE")).toHaveLength(1);
    fireEvent.click(button("Delete entry"));
    expect(await screen.findByText("Saved research deleted.")).toBeVisible();
    expect(writes("DELETE")).toHaveLength(2);
  });

  it("keeps detail on an uncertain deletion and rechecks before offering deletion again", async () => {
    useOneEntry({ remove: () => Promise.reject(new TypeError("SECRET connection dropped")) });
    render(<App />);
    await showEntry();
    fireEvent.click(button("Delete saved research"));
    fireEvent.click(button("Delete entry"));
    expect(await screen.findByRole("alert")).toHaveTextContent(/deletion could not be confirmed/i);
    expect(screen.getByRole("heading", { name: analysis.company_name })).toBeVisible();
    fireEvent.click(button("Delete saved research"));
    expect(writes("DELETE")).toHaveLength(1);
    fireEvent.click(button("Check entry again"));
    expect(await screen.findByRole("heading", { name: "Original sources" })).toBeVisible();
    expect(button("Delete saved research")).toHaveAttribute("aria-disabled", "false");
    expect(writes("DELETE")).toHaveLength(1);
  });

  it.each([204, 404])("reconciles HTTP %i for the final entry on a later page", async (status) => {
    const first = fullFirstPage();
    const last = olderEntry("Only entry on page two");
    let deleted = false;
    readHistory.mockImplementation((path, init) => {
      if (init?.method === "DELETE") {
        deleted = true;
        return new Response(null, { status });
      }
      if (path === firstPage) return page(first);
      if (path === secondPage) return page(deleted ? [] : [last], 20);
      return json(last);
    });
    render(<App />);
    fireEvent.click(button("History"));
    await screen.findByRole("button", { name: /^Company 0 / });
    fireEvent.click(button("Next page"));
    fireEvent.click(await screen.findByRole("button", { name: /^Only entry on page two / }));
    await screen.findByRole("heading", { name: "Original sources" });
    fireEvent.click(button("Delete saved research"));
    fireEvent.click(button("Delete entry"));

    const message = status === 204 ? "Saved research deleted." : /entry is already missing/i;
    expect(await screen.findByText(message)).toHaveRole("status");
    expect(await screen.findByRole("button", { name: /^Company 0 / })).toBeVisible();
    expect(screen.getByText("Page 1")).toBeVisible();
    expect(readHistory.mock.calls.slice(-2).map(([path]) => path)).toEqual([secondPage, firstPage]);
  });

  it("uses Finnish confirmation and feedback without altering the draft", async () => {
    useOneEntry();
    const user = userEvent.setup();
    render(<App />);
    fillResearch();
    await showEntry();

    await user.selectOptions(screen.getByRole("combobox", { name: "Language" }), "fi");
    await user.click(button("Poista tallennettu tutkimus"));
    expect(screen.getByRole("dialog", { name: "Poistetaanko tallennettu tutkimus?" })).toBeVisible();
    await user.click(button("Peruuta"));
    expect(writes("DELETE")).toHaveLength(0);
    await user.click(button("Poista tallennettu tutkimus"));
    await user.click(button("Poista merkintä"));
    expect(await screen.findByText("Tallennettu tutkimus poistettiin.")).toBeVisible();
    await user.click(button("Tutkimus"));
    expect(screen.getByRole("textbox", { name: "Yrityksen nimi" })).toHaveValue(request.company_name);
  });
});

describe("history request cancellation and deadlines", () => {
  const modernHelpers = ["any", "timeout"] as const;
  const descriptors = modernHelpers.map((key) => Object.getOwnPropertyDescriptor(AbortSignal, key));

  beforeEach(() => {
    for (const key of modernHelpers) {
      Object.defineProperty(AbortSignal, key, { configurable: true, value: undefined });
    }
  });

  afterEach(() => {
    modernHelpers.forEach((key, index) => {
      const descriptor = descriptors[index];
      if (descriptor) Object.defineProperty(AbortSignal, key, descriptor);
      else Reflect.deleteProperty(AbortSignal, key);
    });
    vi.useRealTimers();
  });

  function waitForAbort(init?: RequestInit): Promise<Response> {
    return new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
    });
  }

  it("exits loading on the request deadline and permits an explicit read retry", async () => {
    readHistory.mockImplementationOnce((_path, init) => waitForAbort(init));
    vi.useFakeTimers();
    render(<App />);
    fireEvent.click(button("History"));
    expect(screen.getByText("Loading research history…")).toBeVisible();
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(screen.queryByText("Loading research history…")).not.toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(/could not connect to research history/i);
    await act(async () => fireEvent.click(button("Retry history")));
    expect(screen.getByText("No saved research yet.")).toBeVisible();
    expect(readHistory.mock.calls.map(([path]) => path)).toEqual([firstPage, firstPage]);
  });

  it("removes the caller listener and clears the deadline after caller abort or normal completion", async () => {
    vi.useFakeTimers();
    const interrupted = new AbortController();
    const removeInterrupted = vi.spyOn(interrupted.signal, "removeEventListener");
    readHistory.mockImplementationOnce((_path, init) => waitForAbort(init));
    const pending = listHistory(0, interrupted.signal);
    interrupted.abort();
    await expect(pending).resolves.toEqual({ ok: false, error: "network" });
    expect(removeInterrupted).toHaveBeenCalledWith("abort", expect.any(Function));
    expect(vi.getTimerCount()).toBe(0);
    await expect(listHistory(0, interrupted.signal)).resolves.toEqual({ ok: false, error: "network" });
    expect(readHistory).toHaveBeenCalledTimes(1);

    const completed = new AbortController();
    const removeCompleted = vi.spyOn(completed.signal, "removeEventListener");
    await expect(listHistory(0, completed.signal)).resolves.toMatchObject({ ok: true });
    expect(removeCompleted).toHaveBeenCalledWith("abort", expect.any(Function));
    expect(vi.getTimerCount()).toBe(0);
  });

  it("returns a network result for signal setup failure without making a request", async () => {
    const caller = new AbortController();
    vi.spyOn(caller.signal, "addEventListener").mockImplementation(() => {
      throw new TypeError("Synthetic signal setup failure");
    });
    await expect(listHistory(0, caller.signal)).resolves.toEqual({ ok: false, error: "network" });
    expect(readHistory).not.toHaveBeenCalled();
  });

  it("marks a timed-out save uncertain without retrying", async () => {
    readHistory.mockImplementationOnce((_path, init) => waitForAbort(init));
    render(<App />);
    await generateResearch();
    vi.useFakeTimers();
    fireEvent.click(button("Save research"));
    expect(screen.getByText("Saving research…")).toBeVisible();
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(screen.getByRole("alert")).toHaveTextContent(/save could not be confirmed/i);
    expect(button("Save research")).toHaveAttribute("aria-disabled", "true");
    await act(async () => vi.advanceTimersByTimeAsync(20_000));
    expect(writes("POST")).toHaveLength(1);
  });

  it("marks a timed-out deletion uncertain without retrying", async () => {
    const saved = entry();
    readHistory.mockImplementation((path, init) => {
      if (init?.method === "DELETE") return waitForAbort(init);
      return path === firstPage ? page([saved]) : json(saved);
    });
    render(<App />);
    await showEntry();
    vi.useFakeTimers();
    fireEvent.click(button("Delete saved research"));
    fireEvent.click(button("Delete entry"));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(screen.getByRole("alert")).toHaveTextContent(/deletion could not be confirmed/i);
    expect(screen.getByRole("heading", { name: analysis.company_name })).toBeVisible();
    expect(button("Check entry again")).toBeVisible();
    await act(async () => vi.advanceTimersByTimeAsync(20_000));
    expect(writes("DELETE")).toHaveLength(1);
  });
});
