import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import i18n from "./i18n";

const mockFetch = vi.fn<typeof fetch>();

const DEFAULT_AI_STATUS = { status: "disabled", model: null };

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function mockAppRequests(options: {
  aiStatus?: () => Promise<Response>;
  research?: () => Promise<Response>;
} = {}): void {
  mockFetch.mockImplementation((input) => {
    const path = String(input);
    if (path === "/api/v1/health") {
      return Promise.resolve(new Response(null, { status: 200 }));
    }
    if (path === "/api/v1/ai/status") {
      return options.aiStatus
        ? options.aiStatus()
        : Promise.resolve(jsonResponse(DEFAULT_AI_STATUS));
    }
    if (path === "/api/v1/research/analyze") {
      return options.research
        ? options.research()
        : Promise.resolve(new Response(null, { status: 501 }));
    }
    return Promise.resolve(new Response(null, { status: 404 }));
  });
}

function analysisRequests() {
  return mockFetch.mock.calls.filter(([url]) => url === "/api/v1/research/analyze");
}

function sourceEditor(number: number) {
  return within(screen.getByRole("group", { name: `Source ${number}` }));
}

function enterSource(number: number, id: string, text: string) {
  fireEvent.change(sourceEditor(number).getByRole("textbox", { name: "Source ID" }), {
    target: { value: id },
  });
  fireEvent.change(sourceEditor(number).getByRole("textbox", { name: "Source text" }), {
    target: { value: text },
  });
}

describe("dashboard", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
    mockFetch.mockReset();
    vi.stubGlobal("fetch", mockFetch);
    mockAppRequests();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("renders the dashboard and application name", async () => {
    mockFetch.mockResolvedValue(new Response(null, { status: 200 }));

    render(<App />);

    expect(screen.getByTestId("app-name")).toHaveTextContent("InvestAgent");
    expect(screen.getByTestId("dashboard-title")).toHaveTextContent(
      "Your research workspace",
    );
    expect(screen.getByRole("combobox", { name: "Language" })).toBeInTheDocument();
  });

  it("shows a loading state while the health check is pending", () => {
    mockFetch.mockImplementation(() => new Promise<Response>(() => {}));

    render(<App />);

    expect(screen.getByTestId("backend-status")).toHaveAttribute(
      "data-status",
      "loading",
    );
  });

  it("shows the backend online when the health endpoint responds successfully", async () => {
    mockFetch.mockResolvedValue(new Response(null, { status: 200 }));

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId("backend-status")).toHaveAttribute(
        "data-status",
        "online",
      );
    });
  });

  it("shows the backend offline when the health endpoint cannot be reached", async () => {
    mockFetch.mockRejectedValue(new TypeError("Network unavailable"));

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId("backend-status")).toHaveAttribute(
        "data-status",
        "offline",
      );
    });
  });

  it("switches the dashboard language to Finnish", async () => {
    mockFetch.mockResolvedValue(new Response(null, { status: 200 }));
    const user = userEvent.setup();

    render(<App />);

    await user.selectOptions(screen.getByTestId("language-selector"), "fi");

    expect(screen.getByTestId("dashboard-title")).toHaveTextContent(
      "Tutkimustyötilasi",
    );
    expect(screen.getByRole("textbox", { name: "Yrityksen nimi" })).toBeInTheDocument();
    expect(document.documentElement).toHaveAttribute("lang", "fi");
  });

  it("renders the one-source research form", async () => {
    mockFetch.mockResolvedValue(new Response(null, { status: 200 }));

    render(<App />);

    expect(screen.getByRole("textbox", { name: "Company name" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Source ID" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Source text" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Analyze research" })).toBeInTheDocument();
    expect(screen.getByTestId("research-status")).toHaveAttribute(
      "data-state",
      "idle",
    );
  });

  it("shows a validation error when required research fields are empty", async () => {
    mockFetch.mockResolvedValue(new Response(null, { status: 200 }));
    const user = userEvent.setup();

    render(<App />);
    await user.click(screen.getByTestId("research-submit"));

    expect(screen.getByTestId("research-status")).toHaveTextContent(
      "Correct the highlighted research fields or reduce the combined source length.",
    );
    const company = screen.getByRole("textbox", { name: "Company name" });
    expect(company).toHaveFocus();
    expect(company).toHaveAccessibleDescription("Enter at least one non-whitespace character.");
    expect(screen.getByTestId("research-status")).toHaveAttribute(
      "data-state",
      "validation-error",
    );
    expect(
      mockFetch.mock.calls.filter(
        ([input]) => String(input) === "/api/v1/research/analyze",
      ),
    ).toHaveLength(0);
  });

  it.each([
    ["Company name", ` ${"😀".repeat(200)}`, "200"],
    ["Source ID", "x".repeat(201), "200"],
    ["Source text", "x".repeat(12_001), "12000"],
  ])("rejects an over-limit %s before submission", async (field, value, limit) => {
    mockAppRequests({});
    const user = userEvent.setup();

    render(<App />);
    await user.click(screen.getByRole("button", { name: "Fill with example data" }));
    const input = field === "Company name"
      ? screen.getByRole("textbox", { name: field })
      : sourceEditor(1).getByRole("textbox", { name: field });
    fireEvent.change(input, { target: { value } });
    await user.click(screen.getByRole("button", { name: "Analyze research" }));

    expect(input).toHaveFocus();
    expect(input).toHaveAccessibleDescription(expect.stringContaining(`Use at most ${limit} characters.`));
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveValue(value);
    expect(mockFetch.mock.calls.some(([url]) => url === "/api/v1/research/analyze")).toBe(false);
  });

  it("shows Finnish length feedback and blocks an over-limit request", async () => {
    const user = userEvent.setup();

    render(<App />);
    await user.selectOptions(screen.getByRole("combobox", { name: "Language" }), "fi");
    await user.click(screen.getByRole("button", { name: "Täytä esimerkkitiedoilla" }));
    const companyName = screen.getByRole("textbox", { name: "Yrityksen nimi" });
    fireEvent.change(companyName, { target: { value: "x".repeat(201) } });
    await user.click(screen.getByRole("button", { name: "Analysoi tutkimus" }));

    expect(screen.getByTestId("research-status")).toHaveTextContent(
      "Korjaa merkityt kentät tai lyhennä lähdetekstejä.",
    );
    expect(companyName).toHaveFocus();
    expect(companyName).toHaveAccessibleDescription("Käytä enintään 200 merkkiä.");
    expect(screen.getByRole("group", { name: "Lähde 2" })).toBeInTheDocument();
    expect(screen.getByText("Lähteitä: 2 / 10")).toBeInTheDocument();
    expect(companyName).toHaveAttribute("aria-invalid", "true");
    expect(mockFetch.mock.calls.some(([url]) => url === "/api/v1/research/analyze")).toBe(false);
  });

  it("submits the original source ID and text and renders the research analysis", async () => {
    const analysis = {
      company_name: "Example Technologies",
      summary: "Synthetic company summary.",
      opportunities: ["Synthetic opportunity."],
      risks: ["Synthetic risk."],
      source_references: [" annual-report "],
    };
    mockAppRequests({
      research: () => Promise.resolve(jsonResponse(analysis)),
    });
    const user = userEvent.setup();

    render(<App />);
    await user.type(screen.getByTestId("research-company-name"), "Example Technologies");
    await user.type(screen.getByTestId("research-source-id"), " annual-report ");
    await user.type(
      screen.getByTestId("research-source-text"),
      " Synthetic research information. ",
    );
    await user.click(screen.getByTestId("research-submit"));

    expect(await screen.findByTestId("research-result")).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { level: 3, name: "Example Technologies" }),
    ).toBeInTheDocument();
    expect(screen.getByTestId("analysis-company-name")).toHaveTextContent(
      "Example Technologies",
    );
    expect(screen.getByTestId("analysis-summary")).toHaveTextContent(
      "Synthetic company summary.",
    );
    expect(screen.getByTestId("analysis-opportunities")).toHaveTextContent(
      "Synthetic opportunity.",
    );
    expect(screen.getByTestId("analysis-risks")).toHaveTextContent("Synthetic risk.");
    expect(screen.getByTestId("analysis-source-references")).toHaveTextContent(
      "annual-report",
    );
    expect(mockFetch).toHaveBeenCalledWith("/api/v1/research/analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        company_name: "Example Technologies",
        sources: [
          {
            source_id: " annual-report ",
            text: " Synthetic research information. ",
          },
        ],
      }),
    });
  });

  it("disables repeated submissions while analysis is loading", async () => {
    let resolveAnalysis: (response: Response) => void = () => {};
    const pendingAnalysis = new Promise<Response>((resolve) => {
      resolveAnalysis = resolve;
    });
    mockAppRequests({
      research: () => pendingAnalysis,
    });
    const user = userEvent.setup();

    render(<App />);
    await user.type(screen.getByTestId("research-company-name"), "Example Technologies");
    await user.type(screen.getByTestId("research-source-id"), "annual-report");
    await user.type(
      screen.getByTestId("research-source-text"),
      "Synthetic research information.",
    );
    await user.click(screen.getByTestId("research-submit"));

    expect(screen.getByTestId("research-submit")).toBeDisabled();
    expect(screen.getByTestId("research-status")).toHaveAttribute(
      "data-state",
      "loading",
    );
    expect(screen.getByTestId("research-loading-indicator")).toBeInTheDocument();
    expect(screen.getByTestId("research-fill-example")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Add source" })).toBeDisabled();
    expect(screen.getByRole("textbox", { name: "Company name" })).toBeDisabled();
    expect(screen.getByRole("textbox", { name: "Source ID" })).toBeDisabled();
    expect(screen.getByRole("textbox", { name: "Source text" })).toBeDisabled();
    resolveAnalysis(
      jsonResponse({
          company_name: "Example Technologies",
          summary: "Synthetic company summary.",
          opportunities: [],
          risks: [],
          source_references: ["annual-report"],
        }),
    );
    expect(await screen.findByTestId("research-result")).toBeInTheDocument();
    const text = screen.getByRole("textbox", { name: "Source text" });
    expect(text).toBeEnabled();
    await user.type(text, " Edited draft.");
    expect(screen.queryByTestId("research-result")).not.toBeInTheDocument();
    expect(analysisRequests()).toHaveLength(1);
  });

  it("locks a two-source request through a language change and clears its result after removal", async () => {
    let resolveAnalysis!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      resolveAnalysis = resolve;
    });
    mockAppRequests({ research: () => pending });
    const user = userEvent.setup();
    render(<App />);
    await user.click(screen.getByRole("button", { name: "Fill with example data" }));
    enterSource(1, " report ", " First source. ");
    enterSource(2, "strategy", "Second source.\n");
    const firstId = sourceEditor(1).getByRole("textbox", { name: "Source ID" });
    const firstText = sourceEditor(1).getByRole("textbox", { name: "Source text" });
    const secondId = sourceEditor(2).getByRole("textbox", { name: "Source ID" });
    const secondText = sourceEditor(2).getByRole("textbox", { name: "Source text" });
    const removeFirst = screen.getByRole("button", { name: "Remove source 1" });
    const removeSecond = screen.getByRole("button", { name: "Remove source 2" });
    const submit = screen.getByRole("button", { name: "Analyze research" });
    expect(removeFirst).toBeEnabled();
    expect(removeSecond).toBeEnabled();

    await user.click(submit);
    for (const control of [
      screen.getByRole("textbox", { name: "Company name" }),
      firstId, firstText, secondId, secondText, removeFirst, removeSecond, submit,
      screen.getByRole("button", { name: "Add source" }),
      screen.getByRole("button", { name: "Fill with example data" }),
    ]) {
      expect(control).toBeDisabled();
    }
    await user.click(removeFirst);
    await user.selectOptions(screen.getByRole("combobox", { name: "Language" }), "fi");
    expect(screen.getByRole("button", { name: "Analysoidaan..." })).toBeDisabled();
    expect(removeFirst).toBeDisabled();
    fireEvent.submit(screen.getByTestId("research-form"));
    expect(analysisRequests()).toHaveLength(1);
    expect(JSON.parse(String(analysisRequests()[0][1]?.body))).toEqual({
      company_name: "Example Technologies",
      sources: [
        { source_id: " report ", text: " First source. " },
        { source_id: "strategy", text: "Second source.\n" },
      ],
    });

    resolveAnalysis(jsonResponse({
      company_name: "Example Technologies",
      summary: "Analysis of the submitted sources.",
      opportunities: [],
      risks: [],
      source_references: [" report ", "strategy"],
    }));
    expect(await screen.findByTestId("analysis-summary")).toHaveTextContent(
      "Analysis of the submitted sources.",
    );
    expect(screen.getByTestId("analysis-company-name")).toHaveTextContent("Example Technologies");
    const references = within(screen.getByTestId("analysis-source-references")).getAllByRole("listitem");
    expect(references.map((item) => item.textContent)).toEqual([" report ", "strategy"]);

    await user.click(removeFirst);
    expect(screen.queryByTestId("research-result")).not.toBeInTheDocument();
    const survivor = within(screen.getByRole("group", { name: "Lähde 1" }));
    expect(screen.getAllByTestId("research-source")).toHaveLength(1);
    expect(survivor.getByRole("textbox", { name: "Lähteen tunniste" })).toBe(secondId);
    expect(survivor.getByRole("textbox", { name: "Lähteen teksti" })).toBe(secondText);
    expect(secondId).toHaveValue("strategy");
    expect(secondText).toHaveValue("Second source.\n");
    expect(analysisRequests()).toHaveLength(1);
  });

  it("shows a specific message when the AI provider is disabled", async () => {
    mockAppRequests({
      research: () => Promise.resolve(new Response(null, { status: 501 })),
    });
    const user = userEvent.setup();

    render(<App />);
    await user.type(screen.getByTestId("research-company-name"), "Example Technologies");
    await user.type(screen.getByTestId("research-source-id"), "annual-report");
    await user.type(
      screen.getByTestId("research-source-text"),
      "Synthetic research information.",
    );
    await user.click(screen.getByTestId("research-submit"));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The AI provider is disabled.",
    );
    expect(screen.getByTestId("research-status")).toHaveAttribute(
      "data-state",
      "provider-disabled",
    );
  });

  it("shows a validation error for an invalid API request", async () => {
    mockAppRequests({
      research: () => Promise.resolve(new Response(null, { status: 422 })),
    });
    const user = userEvent.setup();

    render(<App />);
    await user.type(screen.getByTestId("research-company-name"), "Example Technologies");
    await user.type(screen.getByTestId("research-source-id"), "annual-report");
    await user.type(
      screen.getByTestId("research-source-text"),
      "Synthetic research information.",
    );
    await user.click(screen.getByTestId("research-submit"));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The research service rejected this input.",
    );
  });

  it("shows a backend unavailable message for a network failure", async () => {
    mockAppRequests({
      research: () => Promise.reject(new TypeError("Network unavailable")),
    });
    const user = userEvent.setup();

    render(<App />);
    await user.type(screen.getByTestId("research-company-name"), "Example Technologies");
    await user.type(screen.getByTestId("research-source-id"), "annual-report");
    await user.type(
      screen.getByTestId("research-source-text"),
      "Synthetic research information.",
    );
    await user.click(screen.getByTestId("research-submit"));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The research service or local AI provider is unavailable.",
    );
    expect(screen.getByTestId("research-status")).toHaveAttribute(
      "data-state",
      "backend-unavailable",
    );
  });

  it("shows a generic message for other API errors", async () => {
    mockAppRequests({
      research: () => Promise.resolve(new Response(null, { status: 500 })),
    });
    const user = userEvent.setup();

    render(<App />);
    await user.type(screen.getByTestId("research-company-name"), "Example Technologies");
    await user.type(screen.getByTestId("research-source-id"), "annual-report");
    await user.type(
      screen.getByTestId("research-source-text"),
      "Synthetic research information.",
    );
    await user.click(screen.getByTestId("research-submit"));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The research request failed. Please try again.",
    );
    expect(screen.getByTestId("research-status")).toHaveAttribute(
      "data-state",
      "api-error",
    );
  });

  it("fills all fields with synthetic example data without submitting", async () => {
    mockAppRequests();
    const user = userEvent.setup();

    render(<App />);
    await user.click(screen.getByTestId("research-fill-example"));

    expect(screen.getByTestId("research-company-name")).toHaveValue(
      "Example Technologies",
    );
    expect(sourceEditor(1).getByRole("textbox", { name: "Source ID" })).toHaveValue("annual-report-2025");
    expect(sourceEditor(1).getByRole("textbox", { name: "Source text" })).toHaveValue(
      "Example Technologies reported revenue growth of 12 percent in 2025. Operating costs decreased by 5 percent. The company plans to expand into European markets in 2027. Increasing competition and dependence on a single major customer remain significant risks.",
    );
    expect(sourceEditor(2).getByRole("textbox", { name: "Source ID" })).toHaveValue("strategy-update-2026");
    expect(sourceEditor(2).getByRole("textbox", { name: "Source text" })).toHaveValue(
      "In a synthetic strategy update, Example Technologies reported a pilot program with two new distributors. Both pilots have yet to convert into long-term agreements.",
    );
    expect(
      mockFetch.mock.calls.filter(
        ([input]) => String(input) === "/api/v1/research/analyze",
      ),
    ).toHaveLength(0);
  });

  it("requires confirmation before replacing entered research data", async () => {
    mockAppRequests();
    const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
    vi.stubGlobal("confirm", confirm);
    const user = userEvent.setup();

    render(<App />);
    await user.type(screen.getByTestId("research-company-name"), "Existing Company");
    await user.type(screen.getByTestId("research-source-id"), "existing-source");
    await user.type(screen.getByTestId("research-source-text"), "Existing research.");
    await user.click(screen.getByRole("button", { name: "Add source" }));
    enterSource(2, "second-source", "   ");


    await user.click(screen.getByTestId("research-fill-example"));
    expect(screen.getByTestId("research-company-name")).toHaveValue("Existing Company");
    expect(sourceEditor(1).getByRole("textbox", { name: "Source ID" })).toHaveValue("existing-source");
    expect(sourceEditor(1).getByRole("textbox", { name: "Source text" })).toHaveValue("Existing research.");
    expect(sourceEditor(2).getByRole("textbox", { name: "Source ID" })).toHaveValue("second-source");
    expect(sourceEditor(2).getByRole("textbox", { name: "Source text" })).toHaveValue("   ");

    await user.click(screen.getByTestId("research-fill-example"));
    expect(screen.getByTestId("research-company-name")).toHaveValue(
      "Example Technologies",
    );
    expect(sourceEditor(2).getByRole("textbox", { name: "Source ID" })).toHaveValue("strategy-update-2026");
    expect(analysisRequests()).toHaveLength(0);
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(confirm).toHaveBeenCalledWith(
      "Replace the existing research data with the synthetic example?",
    );
  });

  it.each([
    {
      name: "disabled",
      response: { status: "disabled", model: null },
      expectedStatus: "disabled",
      message: "AI provider is disabled.",
      model: null,
    },
    {
      name: "Ollama unavailable",
      response: { status: "ollama_unavailable", model: "qwen2.5:3b" },
      expectedStatus: "ollama_unavailable",
      message: "Ollama is unavailable.",
      model: "Configured model: qwen2.5:3b",
    },
    {
      name: "configured model unavailable",
      response: { status: "model_unavailable", model: "qwen2.5:3b" },
      expectedStatus: "model_unavailable",
      message: "The configured model is not available in Ollama.",
      model: "Configured model: qwen2.5:3b",
    },
    {
      name: "configured model available",
      response: { status: "model_available", model: "qwen2.5:3b" },
      expectedStatus: "model_available",
      message: "The configured model is listed by Ollama.",
      model: "Configured model: qwen2.5:3b",
    },
  ])("displays the AI availability state: $name", async ({
    response,
    expectedStatus,
    message,
    model,
  }) => {
    mockAppRequests({
      aiStatus: () => Promise.resolve(jsonResponse(response)),
    });

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId("ai-status")).toHaveAttribute(
        "data-status",
        expectedStatus,
      );
    });
    expect(screen.getByTestId("ai-status")).toHaveTextContent(message);
    if (model) {
      expect(screen.getByTestId("ai-model")).toHaveTextContent(model);
    } else {
      expect(screen.queryByTestId("ai-model")).not.toBeInTheDocument();
    }
    expect(screen.getByTestId("backend-status")).toHaveAttribute(
      "data-status",
      "online",
    );
  });

  it("reports when AI availability cannot be checked and supports manual refresh", async () => {
    let statusRequests = 0;
    mockAppRequests({
      aiStatus: () => {
        statusRequests += 1;
        if (statusRequests === 1) {
          return Promise.reject(new TypeError("Network unavailable"));
        }
        return Promise.resolve(
          jsonResponse({ status: "model_available", model: "qwen2.5:3b" }),
        );
      },
    });
    const user = userEvent.setup();

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId("ai-status")).toHaveAttribute(
        "data-status",
        "check_failed",
      );
    });
    expect(screen.getByTestId("ai-status")).toHaveTextContent(
      "AI availability could not be checked.",
    );
    await user.click(screen.getByTestId("ai-status-refresh"));

    await waitFor(() => {
      expect(screen.getByTestId("ai-status")).toHaveAttribute(
        "data-status",
        "model_available",
      );
    });
    expect(statusRequests).toBe(2);
  });

  it("renders localized empty states for empty opportunities and risks", async () => {
    mockAppRequests({
      research: () =>
        Promise.resolve(
          jsonResponse({
            company_name: "Example Technologies",
            summary: "Synthetic analysis summary.",
            opportunities: [],
            risks: [],
            source_references: ["annual-report-2025"],
          }),
        ),
    });
    const user = userEvent.setup();

    render(<App />);
    await user.type(screen.getByTestId("research-company-name"), "Example Technologies");
    await user.type(screen.getByTestId("research-source-id"), "annual-report-2025");
    await user.type(screen.getByTestId("research-source-text"), "Synthetic source.");
    await user.click(screen.getByTestId("research-submit"));

    expect(await screen.findByTestId("analysis-opportunities-empty")).toHaveTextContent(
      "No opportunities were provided in this analysis.",
    );
    expect(screen.getByTestId("analysis-risks-empty")).toHaveTextContent(
      "No risks were provided in this analysis.",
    );
  });

  it("preserves editor identity and values when removing the middle source", async () => {
    const user = userEvent.setup();
    render(<App />);
    expect(screen.getByRole("button", { name: "Remove source 1" })).toBeDisabled();
    expect(screen.getByText("Sources: 1 / 10")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Add source" }));
    await user.click(screen.getByRole("button", { name: "Add source" }));
    expect(sourceEditor(3).getByRole("textbox", { name: "Source ID" })).toHaveFocus();
    enterSource(1, "first", "First text.");
    enterSource(2, "middle", "Middle text.");
    enterSource(3, "last", "Last text.");
    const first = sourceEditor(1).getByRole("textbox", { name: "Source text" });
    const last = sourceEditor(3).getByRole("textbox", { name: "Source text" });

    await user.click(screen.getByRole("button", { name: "Remove source 2" }));

    expect(screen.getByText("Sources: 2 / 10")).toBeInTheDocument();
    expect(sourceEditor(1).getByRole("textbox", { name: "Source text" })).toBe(first);
    expect(sourceEditor(2).getByRole("textbox", { name: "Source text" })).toBe(last);
    expect(sourceEditor(2).getByRole("textbox", { name: "Source ID" })).toHaveFocus();
    expect(first).toHaveValue("First text.");
    expect(last).toHaveValue("Last text.");
    expect(sourceEditor(2).getByRole("textbox", { name: "Source ID" })).toHaveValue("last");
    expect(analysisRequests()).toHaveLength(0);
  });

  it("allows submission with ten sources, disables adding at the limit and re-enables it after removal", async () => {
    const user = userEvent.setup();
    render(<App />);
    const add = screen.getByRole("button", { name: "Add source" });
    fireEvent.change(screen.getByRole("textbox", { name: "Company name" }), {
      target: { value: "Example Technologies" },
    });

    for (let number = 1; number <= 10; number += 1) {
      if (number > 1) {
        await user.click(add);
      }
      enterSource(number, `source-${number}`, "Synthetic source.");
    }

    expect(add).toBeDisabled();
    expect(screen.getByText("Sources: 10 / 10")).toBeInTheDocument();
    expect(analysisRequests()).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "Analyze research" }));
    await screen.findByRole("alert");
    expect(analysisRequests()).toHaveLength(1);
    expect(JSON.parse(String(analysisRequests()[0][1]?.body)).sources).toHaveLength(10);

    await user.click(screen.getByRole("button", { name: "Remove source 10" }));
    expect(add).toBeEnabled();
    expect(screen.getByText("Sources: 9 / 10")).toBeInTheDocument();
  });

  it("rejects Python whitespace-only strings in each field", async () => {
    const user = userEvent.setup();
    render(<App />);
    const company = screen.getByRole("textbox", { name: "Company name" });
    fireEvent.change(company, { target: { value: "\u001c\u0085" } });
    enterSource(1, "\u00a0\u001f", " \t\n\u2003 ");
    await user.click(screen.getByRole("button", { name: "Analyze research" }));

    expect(company).toHaveAccessibleDescription("Enter at least one non-whitespace character.");
    expect(sourceEditor(1).getByRole("textbox", { name: "Source ID" })).toHaveAccessibleDescription(
      "Enter at least one non-whitespace character.",
    );
    expect(sourceEditor(1).getByRole("textbox", { name: "Source text" })).toHaveAccessibleDescription(
      expect.stringContaining("Enter at least one non-whitespace character."),
    );
    expect(analysisRequests()).toHaveLength(0);
  });

  it("preserves U+FEFF as non-whitespace in the submitted fields", async () => {
    const user = userEvent.setup();
    render(<App />);
    const bom = "\ufeff";
    fireEvent.change(screen.getByRole("textbox", { name: "Company name" }), {
      target: { value: bom },
    });
    enterSource(1, bom, bom);
    await user.click(screen.getByRole("button", { name: "Analyze research" }));

    expect(analysisRequests()).toHaveLength(1);
    expect(JSON.parse(String(analysisRequests()[0][1]?.body))).toEqual({
      company_name: bom,
      sources: [{ source_id: bom, text: bom }],
    });
  });

  it.each([
    ["Company name", "\ud800"],
    ["Source ID", "\udfff"],
    ["Source text", "\ud800"],
  ])("rejects an isolated surrogate in %s without changing the draft", async (field, surrogate) => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(screen.getByRole("button", { name: "Fill with example data" }));
    const input = field === "Company name"
      ? screen.getByRole("textbox", { name: field })
      : sourceEditor(1).getByRole("textbox", { name: field });
    const value = `Synthetic ${surrogate} text`;
    fireEvent.change(input, { target: { value } });
    await user.click(screen.getByRole("button", { name: "Analyze research" }));

    expect(input).toHaveFocus();
    expect(input).toHaveValue(value);
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveAccessibleDescription(expect.stringContaining("This field contains an invalid Unicode character."));
    expect(analysisRequests()).toHaveLength(0);
  });

  it("marks both duplicate source IDs and accepts a case-only correction", async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(screen.getByRole("button", { name: "Fill with example data" }));
    enterSource(1, "report", "First synthetic text.");
    enterSource(2, "report", "Second synthetic text.");
    const submit = screen.getByRole("button", { name: "Analyze research" });

    await user.click(submit);
    for (const number of [1, 2]) {
      expect(sourceEditor(number).getByRole("textbox", { name: "Source ID" })).toHaveAccessibleDescription(
        "This source ID is already in use.",
      );
    }
    expect(analysisRequests()).toHaveLength(0);

    enterSource(2, "Report", "Second synthetic text.");
    await user.click(submit);
    expect(analysisRequests()).toHaveLength(1);
  });

  it("blocks aggregate overflow and submits exact Unicode boundaries with the original source order", async () => {
    const companyName = ` ${"😀".repeat(198)} `;
    const firstId = ` ${"😀".repeat(198)} `;
    const secondId = firstId.trim();
    const firstText = "😀".repeat(12_000);
    const secondText = ` ${"x".repeat(11_997)}\n`;
    const analysis = {
      company_name: companyName.trim(),
      summary: "Synthetic company summary.",
      opportunities: [],
      risks: [],
      source_references: [secondId, firstId],
    };
    mockAppRequests({ research: () => Promise.resolve(jsonResponse(analysis)) });
    const user = userEvent.setup();
    render(<App />);
    await user.click(screen.getByRole("button", { name: "Fill with example data" }));
    await user.click(screen.getByRole("button", { name: "Add source" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Company name" }), {
      target: { value: companyName },
    });
    enterSource(1, firstId, firstText);
    enterSource(2, secondId, secondText);
    enterSource(3, "other", "xx");

    const submit = screen.getByRole("button", { name: "Analyze research" });
    const overflow = "Source texts total 24001 characters. Shorten one or more source texts to use at most 24000 characters in total.";
    const summary = screen.getByRole("group", { name: overflow });
    expect(summary).not.toHaveFocus();
    await user.click(submit);
    expect(summary).toHaveFocus();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    const lastText = sourceEditor(3).getByRole("textbox", { name: "Source text" });
    expect(lastText).toHaveAccessibleDescription(expect.stringContaining(overflow));
    expect(lastText).toHaveAttribute("aria-invalid", "false");
    expect(analysisRequests()).toHaveLength(0);

    await user.click(lastText);
    fireEvent.change(lastText, { target: { value: "x" } });
    expect(lastText).toHaveFocus();
    expect(summary).not.toBeInTheDocument();
    expect(screen.getByText("Combined source characters: 24000 / 24000")).toBeInTheDocument();
    expect(sourceEditor(1).getByRole("textbox", { name: "Source text" })).toHaveAccessibleDescription(
      "Characters: 12000 / 12000",
    );
    await user.click(submit);
    const references = await screen.findByTestId("analysis-source-references");
    expect(within(references).getAllByRole("listitem").map((item) => item.textContent)).toEqual(
      [secondId, firstId],
    );
    expect(analysisRequests()).toHaveLength(1);
    expect(JSON.parse(String(analysisRequests()[0][1]?.body))).toEqual({
      company_name: companyName,
      sources: [
        { source_id: firstId, text: firstText },
        { source_id: secondId, text: secondText },
        { source_id: "other", text: "x" },
      ],
    });
    expect(mockFetch.mock.calls.some(([url]) => String(url).includes("/research/history"))).toBe(false);
  });

  it("keeps all sources after an API error and resubmits the same request", async () => {
    const research = vi.fn<() => Promise<Response>>()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(jsonResponse({
        company_name: "Example Technologies",
        summary: "Synthetic retry result.",
        opportunities: [],
        risks: [],
        source_references: ["annual-report-2025", "strategy-update-2026"],
      }));
    mockAppRequests({ research });
    const user = userEvent.setup();
    render(<App />);
    await user.click(screen.getByRole("button", { name: "Fill with example data" }));
    const submit = screen.getByRole("button", { name: "Analyze research" });

    await user.click(submit);
    expect(await screen.findByRole("alert")).toHaveTextContent("The research service or local AI provider is unavailable.");
    expect(sourceEditor(2).getByRole("textbox", { name: "Source ID" })).toHaveValue("strategy-update-2026");
    await user.click(submit);

    expect(await screen.findByTestId("analysis-summary")).toHaveTextContent("Synthetic retry result.");
    expect(analysisRequests()).toHaveLength(2);
    expect(analysisRequests()[1][1]?.body).toBe(analysisRequests()[0][1]?.body);
  });

  it("preserves research data and results when switching languages", async () => {
    let statusRequests = 0;
    let researchRequests = 0;
    mockAppRequests({
      aiStatus: () => {
        statusRequests += 1;
        return Promise.resolve(jsonResponse(DEFAULT_AI_STATUS));
      },
      research: () => {
        researchRequests += 1;
        return Promise.resolve(
          jsonResponse({
            company_name: "Example Technologies",
            summary: "The original synthetic analysis text.",
            opportunities: ["Original opportunity."],
            risks: ["Original risk."],
            source_references: ["annual-report-2025", "strategy-update-2026"],
          }),
        );
      },
    });
    const user = userEvent.setup();

    render(<App />);
    await user.click(screen.getByTestId("research-fill-example"));
    await user.click(screen.getByTestId("research-submit"));
    expect(await screen.findByTestId("research-result")).toBeInTheDocument();

    const originalTexts = screen.getAllByRole("textbox", { name: "Source text" }).map(
      (input) => (input as HTMLTextAreaElement).value,
    );
    await user.selectOptions(screen.getByTestId("language-selector"), "fi");

    expect(screen.getByTestId("research-company-name")).toHaveValue(
      "Example Technologies",
    );
    expect(screen.getAllByRole("textbox", { name: "Lähteen tunniste" }).map(
      (input) => (input as HTMLInputElement).value,
    )).toEqual(["annual-report-2025", "strategy-update-2026"]);
    expect(screen.getAllByRole("textbox", { name: "Lähteen teksti" }).map(
      (input) => (input as HTMLTextAreaElement).value,
    )).toEqual(originalTexts);
    expect(screen.getByTestId("analysis-summary")).toHaveTextContent(
      "The original synthetic analysis text.",
    );
    expect(screen.getByTestId("analysis-opportunities")).toHaveTextContent(
      "Original opportunity.",
    );
    expect(screen.getByTestId("research-status")).toHaveAttribute(
      "data-state",
      "success",
    );
    expect(statusRequests).toBe(1);
    expect(researchRequests).toBe(1);
  });
});
