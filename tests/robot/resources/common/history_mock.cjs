const historyFamily = /^\/api\/v1\/research\/history(?:\/|$)/;
const unexpectedRequests = new WeakMap();

function installFetchMock(familySource) {
    const family = new RegExp(familySource);
    const endpoint = "/api/v1/research/history";
    const id = "00000000-0000-4000-8000-000000000001";
    const metadata = { id, created_at: "2026-11-25T10:15:30.123456Z", submitted_provenance: null };
    const seeded = {
        ...metadata,
        company_name: "Synthetic Company",
        sources: [{ source_id: "seeded-report", text: "Synthetic saved source." }],
        analysis: {
            company_name: "Synthetic Company",
            summary: "Synthetic saved analysis.",
            opportunities: ["Synthetic saved opportunity."],
            risks: ["Synthetic saved risk."],
            source_references: ["seeded-report"],
        },
    };
    const state = {
        enabled: false,
        entry: null,
        saves: [],
        deletions: 0,
        unavailable: false,
        fallbackProbe: null,
        holdDeletion: false,
        releaseDeletion: null,
        enable(seedEntry) {
            state.enabled = true;
            state.entry = seedEntry ? seeded : null;
        },
    };
    const json = (payload, status = 200) =>
        new Response(JSON.stringify(payload), { status, headers: { "Content-Type": "application/json" } });
    const realFetch = window.fetch.bind(window);
    window.__mockHistory = state;
    window.fetch = async (input, init) => {
        const request = input instanceof Request ? input : null;
        const url = new URL(request ? request.url : String(input), document.baseURI);
        const method = String(init?.method ?? request?.method ?? "GET").toUpperCase();
        let decodedPath = url.pathname;
        try {
            decodedPath = decodeURIComponent(decodedPath);
        } catch {
            // The raw pathname still identifies malformed paths under the history family.
        }
        if (!family.test(url.pathname) && !family.test(decodedPath)) {
            return state.fallbackProbe ? state.fallbackProbe(url, method) : realFetch(input, init);
        }

        async function reject(reason) {
            const message = `${method} ${url.pathname}: ${reason}`;
            await window.__recordUnexpectedHistoryRequest(message);
            throw new TypeError(`Unexpected mocked history request: ${message}`);
        }

        if (!state.enabled) return reject("history mock is disabled for this scenario");
        if (url.origin !== location.origin) return reject("unexpected origin");
        if (url.pathname === endpoint) {
            if (method === "POST" && !url.search) {
                if (state.unavailable) return json({ detail: "Synthetic storage failure" }, 503);
                let save;
                try {
                    const body = init?.body == null && request ? await request.clone().text()
                        : await new Response(init?.body).text();
                    save = JSON.parse(body);
                    if (!save?.request?.sources || !save?.analysis?.company_name) {
                        throw new TypeError("Invalid fixture payload");
                    }
                } catch {
                    return reject("invalid save payload");
                }
                state.saves.push(save);
                state.entry = {
                    ...metadata,
                    company_name: save.analysis.company_name,
                    sources: save.request.sources,
                    analysis: save.analysis,
                };
                return json(state.entry, 201);
            }
            const params = url.searchParams;
            const offset = Number(params.get("offset"));
            if (method === "GET" && params.size === 2 && params.get("limit") === "20" &&
                /^(0|[1-9]\d*)$/.test(params.get("offset") ?? "") && offset <= 2_147_483_647 && offset % 20 === 0) {
                if (state.unavailable) return json({ detail: "Synthetic storage failure" }, 503);
                const items = state.entry && offset === 0
                    ? [{ ...metadata, company_name: state.entry.company_name }] : [];
                return json({ items, limit: 20, offset });
            }
            return reject("expected a paginated GET or an explicit POST");
        }
        if (url.pathname !== endpoint + "/" + id || url.search) return reject("unexpected history URL");
        if (method !== "GET" && method !== "DELETE") return reject("unexpected detail method");
        if (state.unavailable) return json({ detail: "Synthetic storage failure" }, 503);
        if (!state.entry) return json({ detail: "Entry missing" }, 404);
        if (method === "GET") return json(state.entry);
        state.deletions += 1;
        if (state.holdDeletion) {
            await new Promise((resolve) => { state.releaseDeletion = resolve; });
        }
        state.entry = null;
        return new Response(null, { status: 204 });
    };
}

function isHistoryRoute(url) {
    if (historyFamily.test(url.pathname)) return true;
    try {
        return historyFamily.test(decodeURIComponent(url.pathname));
    } catch {
        return false;
    }
}

async function installHistoryGuard(context) {
    const requests = [];
    unexpectedRequests.set(context, requests);
    await context.exposeBinding("__recordUnexpectedHistoryRequest", (_source, message) => {
        requests.push(message);
    });
    // Catch history traffic that bypasses the page fetch mock, such as direct document or XHR requests.
    await context.route(isHistoryRoute, async (route) => {
        const request = route.request();
        requests.push(`${request.method()} ${new URL(request.url()).pathname}: bypassed the page history mock`);
        await route.abort();
    });
    await context.addInitScript(installFetchMock, historyFamily.source);
}

function assertNoUnexpectedHistoryRequests(context) {
    const requests = unexpectedRequests.get(context).splice(0);
    if (requests.length) {
        throw new Error(`Unexpected history requests blocked: ${requests.join("; ")}`);
    }
}

module.exports = { installHistoryGuard, assertNoUnexpectedHistoryRequests };
