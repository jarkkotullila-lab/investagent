import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Enter a company name, source ID, and source text.",
    );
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
    ["Company name", "😀".repeat(201), "200"],
    ["Source ID", "x".repeat(201), "200"],
    ["Source text", "x".repeat(12_001), "12000"],
  ])("rejects an over-limit %s before submission", async (field, value, limit) => {
    mockAppRequests({});
    const user = userEvent.setup();

    render(<App />);
    await user.click(screen.getByRole("button", { name: "Fill with example data" }));
    const input = screen.getByRole("textbox", { name: field });
    fireEvent.change(input, { target: { value } });
    await user.click(screen.getByRole("button", { name: "Analyze research" }));

    expect(screen.getByRole("alert")).toHaveTextContent(limit);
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

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Anna yrityksen nimi, lähteen tunniste ja lähteen teksti. " +
        "Enimmäispituudet merkkeinä ovat yrityksen nimelle 200, " +
        "lähteen tunnisteelle 200 ja lähteen tekstille 12000.",
    );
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
      "Enter a company name, source ID, and source text.",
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
    expect(screen.getByTestId("research-source-id")).toHaveValue("annual-report-2025");
    expect(screen.getByTestId("research-source-text")).toHaveValue(
      "Example Technologies reported revenue growth of 12 percent in 2025. Operating costs decreased by 5 percent. The company plans to expand into European markets in 2027. Increasing competition and dependence on a single major customer remain significant risks.",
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

    await user.click(screen.getByTestId("research-fill-example"));
    expect(screen.getByTestId("research-company-name")).toHaveValue("Existing Company");
    expect(screen.getByTestId("research-source-id")).toHaveValue("existing-source");
    expect(screen.getByTestId("research-source-text")).toHaveValue("Existing research.");

    await user.click(screen.getByTestId("research-fill-example"));
    expect(screen.getByTestId("research-company-name")).toHaveValue(
      "Example Technologies",
    );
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
            source_references: ["annual-report-2025"],
          }),
        );
      },
    });
    const user = userEvent.setup();

    render(<App />);
    await user.type(screen.getByTestId("research-company-name"), "Example Technologies");
    await user.type(screen.getByTestId("research-source-id"), "annual-report-2025");
    await user.type(screen.getByTestId("research-source-text"), "Synthetic source.");
    await user.click(screen.getByTestId("research-submit"));
    expect(await screen.findByTestId("research-result")).toBeInTheDocument();

    await user.selectOptions(screen.getByTestId("language-selector"), "fi");

    expect(screen.getByTestId("research-company-name")).toHaveValue(
      "Example Technologies",
    );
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
