*** Settings ***
Resource    ../common/browser_setup.resource

*** Variables ***
${NAV_RESEARCH}    css=[data-testid="nav-research"]
${NAV_HISTORY}    css=[data-testid="nav-history"]
${SAVE_RESEARCH}    css=[data-testid="research-save"]
${SAVE_STATUS}    css=[data-testid="research-save-status"]
${HISTORY_PANEL}    css=[data-testid="history-panel"]
${HISTORY_ENTRY}    css=[data-testid="history-entry"]
${HISTORY_EMPTY}    css=[data-testid="history-empty"]
${HISTORY_ERROR}    css=[data-testid="history-list-error"]
${HISTORY_REFRESH}    css=[data-testid="history-refresh"]
${HISTORY_BACK}    css=[data-testid="history-back"]
${HISTORY_SOURCE}    css=[data-testid="history-source"]
${DELETE_BUTTON}    css=[data-testid="history-delete"]
${DELETE_DIALOG}    css=[data-testid="history-delete-dialog"]
${DELETE_CANCEL}    css=[data-testid="history-delete-cancel"]
${DELETE_CONFIRM}    css=[data-testid="history-delete-confirm"]
${DELETE_STATUS}    css=[data-testid="history-delete-status"]

*** Keywords ***
Open Research History
    Click    ${NAV_HISTORY}
    Get Attribute    ${NAV_HISTORY}    aria-current    ==    page

Return To The Research Form
    Click    ${NAV_RESEARCH}
    Get Attribute    ${NAV_RESEARCH}    aria-current    ==    page

Save Displayed Research
    Click    ${SAVE_RESEARCH}
    Get Text    ${SAVE_STATUS}    ==    Research saved.

Research History Should Be Empty
    Get Text    ${HISTORY_EMPTY}    ==    No saved research yet.

Research History Should List
    [Arguments]    ${company}
    Get Text    ${HISTORY_ENTRY}    contains    ${company}
    Get Attribute    ${HISTORY_ENTRY} >> css=time    datetime    ==    2026-11-25T10:15:30.123456Z

Open A Saved Research Entry
    [Arguments]    ${company}
    Research History Should List    ${company}
    Click    ${HISTORY_ENTRY}
    Wait For Elements State    ${HISTORY_PANEL} >> css=[data-testid="research-result"]    visible    10s

Return To The History List
    Click    ${HISTORY_BACK}

Saved Research Should Show Its Analysis
    [Arguments]    ${company}    ${summary}    ${opportunity}    ${risk}    @{references}
    Get Property    ${HISTORY_PANEL} >> css=[data-testid="analysis-company-name"]    textContent    ==    ${company}
    Get Property    ${HISTORY_PANEL} >> css=[data-testid="analysis-summary"]    textContent    ==    ${summary}
    Get Property    ${HISTORY_PANEL} >> css=[data-testid="analysis-opportunities"] >> css=li
    ...    textContent    ==    ${opportunity}
    Get Property    ${HISTORY_PANEL} >> css=[data-testid="analysis-risks"] >> css=li
    ...    textContent    ==    ${risk}
    ${actual}=    Evaluate JavaScript    ${HISTORY_PANEL} >> css=[data-testid="analysis-source-references"]
    ...    (list) => Array.from(list.children, (item) => item.textContent)
    Should Be Equal    ${actual}    ${references}

Saved Research Should Show The Original Sources
    Saved Source Should Match Exactly
    ...    0
    ...    annual-report-2025
    ...    Example Technologies reported revenue growth of 12 percent in 2025. Operating costs decreased by 5 percent. The company plans to expand into European markets in 2027. Increasing competition and dependence on a single major customer remain significant risks.
    Saved Source Should Match Exactly
    ...    1
    ...    strategy-update-2026
    ...    In a synthetic strategy update, Example Technologies reported a pilot program with two new distributors. Both pilots have yet to convert into long-term agreements.

Saved Source Should Match Exactly
    [Arguments]    ${index}    ${id}    ${text}
    Get Property    ${HISTORY_SOURCE} >> nth=${index} >> css=[data-testid="history-source-id"]
    ...    textContent    ==    ${id}
    Get Property    ${HISTORY_SOURCE} >> nth=${index} >> css=[data-testid="history-source-text"]
    ...    textContent    ==    ${text}

Saved Research Should Have No Injected Markup
    Get Element Count    ${HISTORY_PANEL} >> css=script    ==    0

Saved Research Should Show The Finnish Source Heading
    Get Text    css=#history-sources-title    ==    Alkuperäiset lähteet

Request Deletion Of The Saved Research
    Click    ${DELETE_BUTTON}
    Wait For Elements State    ${DELETE_DIALOG}    visible

Delete Confirmation Should Identify
    [Arguments]    ${company}
    Get Text    ${DELETE_DIALOG}    contains    ${company}
    Get Element States    ${DELETE_CANCEL}    contains    focused

Cancel Deletion Of The Saved Research
    Click    ${DELETE_CANCEL}
    Wait For Elements State    ${DELETE_DIALOG}    detached
    Get Element States    ${DELETE_BUTTON}    contains    focused

Confirm Deletion Of The Saved Research
    Click    ${DELETE_CONFIRM}

Saved Research Should Still Be Open
    Wait For Elements State    ${HISTORY_BACK}    visible
    Wait For Elements State    ${DELETE_BUTTON}    visible

Research History Should Report The Deletion
    Get Text    ${DELETE_STATUS}    ==    Saved research deleted.

Research History Should Report Unavailable Storage
    Get Text    ${HISTORY_ERROR}    ==    Local research storage is unavailable.
    Get Element Count    ${HISTORY_EMPTY}    ==    0

Retry Loading Research History
    Click    ${HISTORY_REFRESH}

History Write Counts Should Be
    [Arguments]    ${saves}    ${deletions}
    ${counts}=    Evaluate JavaScript    ${None}
    ...    () => [window.__mockHistory.saves.length, window.__mockHistory.deletions]
    Should Be Equal As Integers    ${counts}[0]    ${saves}
    Should Be Equal As Integers    ${counts}[1]    ${deletions}

Mock History Should Have Saved The Displayed Research
    ${matches}=    Evaluate JavaScript    ${None}
    ...    () => {
    ...        const [save] = window.__mockHistory.saves;
    ...        const sources = Array.from(document.querySelectorAll('[data-testid="research-source"]'), editor => ({
    ...            source_id: editor.querySelector('[data-testid="research-source-id"]').value,
    ...            text: editor.querySelector('[data-testid="research-source-text"]').value,
    ...        }));
    ...        const company = document.querySelector('[data-testid="research-company-name"]').value;
    ...        const summary = document.querySelector('[data-testid="analysis-summary"]').textContent;
    ...        return save.request.company_name === company &&
    ...            JSON.stringify(save.request.sources) === JSON.stringify(sources) &&
    ...            save.analysis.summary === summary && !("submitted_provenance" in save);
    ...    }
    Should Be True    ${matches}

Make Mock History Storage Unavailable
    Evaluate JavaScript    ${None}    () => { window.__mockHistory.unavailable = true; }

Make Mock History Storage Available
    Evaluate JavaScript    ${None}    () => { window.__mockHistory.unavailable = false; }

Mock History API
    [Arguments]    ${seed_entry}=${False}
    Evaluate JavaScript    ${None}    (seedEntry) => window.__mockHistory.enable(seedEntry)    arg=${seed_entry}

Hold The Next Mock History Deletion
    Evaluate JavaScript    ${None}    () => { window.__mockHistory.holdDeletion = true; }

Release The Pending Mock History Deletion
    Evaluate JavaScript    ${None}    () => window.__mockHistory.releaseDeletion()

Confirm Deletion With The Keyboard
    Get Element States    ${DELETE_CANCEL}    contains    focused
    Keyboard Key    press    Tab
    Get Element States    ${DELETE_CONFIRM}    contains    focused
    Keyboard Key    press    Enter
    Wait For Elements State    ${DELETE_DIALOG}    detached
    Get Element States    ${DELETE_BUTTON}    contains    focused

Return To Research With The Keyboard While Deletion Is Pending
    Wait For Elements State    css=[data-testid="history-delete-pending"]    visible
    Keyboard Key    down    Shift
    TRY
        Keyboard Key    press    Tab
        Get Element States    ${HISTORY_BACK}    contains    focused
        Keyboard Key    press    Tab
        Get Element States    ${NAV_HISTORY}    contains    focused
        Keyboard Key    press    Tab
        Get Element States    ${NAV_RESEARCH}    contains    focused
    FINALLY
        Keyboard Key    up    Shift
    END
    Keyboard Key    press    Enter
    Get Attribute    ${NAV_RESEARCH}    aria-current    ==    page
    Get Element States    css=#research-title    contains    focused
    Wait For Elements State    css=[data-testid="history-delete-pending"]    visible

Research Heading Should Retain Focus
    Get Element States    css=#research-title    contains    focused

Delete Confirmation Should Fit The Viewport
    ${layout}=    Evaluate JavaScript    ${DELETE_DIALOG}
    ...    (dialog) => {
    ...        const viewport = document.documentElement;
    ...        const bounds = (element) => {
    ...            const {left, right, top, bottom, width, height} = element.getBoundingClientRect();
    ...            return {left, right, top, bottom, width, height};
    ...        };
    ...        const dialogBounds = bounds(dialog);
    ...        const actions = Array.from(dialog.querySelectorAll("button"), bounds);
    ...        return {
    ...            viewportWidth: window.innerWidth, viewportHeight: viewport.clientHeight,
    ...            clientWidth: dialog.clientWidth, scrollWidth: dialog.scrollWidth,
    ...            clientHeight: dialog.clientHeight, scrollHeight: dialog.scrollHeight,
    ...            viewportClientWidth: viewport.clientWidth, dialog: dialogBounds, actions,
    ...            actionsFit: actions.length === 2 && actions.every(action =>
    ...                dialogBounds.left <= action.left && action.left < action.right && action.right <= dialogBounds.right &&
    ...                dialogBounds.top <= action.top && action.top < action.bottom && action.bottom <= dialogBounds.bottom),
    ...        };
    ...    }
    Log    Delete confirmation layout: ${layout}
    Should Be Equal As Integers    ${layout}[viewportWidth]    360
    ...    The confirmation must be measured at 360 pixels. ${layout}
    Should Be True    0 <= $layout["dialog"]["left"] < $layout["dialog"]["right"] <= $layout["viewportClientWidth"]
    ...    The dialog must fit horizontally within the viewport. ${layout}
    Should Be True    0 <= $layout["dialog"]["top"] < $layout["dialog"]["bottom"] <= $layout["viewportHeight"]
    ...    The dialog must fit vertically within the viewport. ${layout}
    Should Be True    $layout["scrollWidth"] <= $layout["clientWidth"]
    ...    The dialog content must fit without horizontal scrolling. ${layout}
    Should Be True    $layout["actionsFit"]
    ...    Both actions must fit inside the dialog. ${layout}
    Wait For Elements State    ${DELETE_CANCEL}    visible
    Wait For Elements State    ${DELETE_CONFIRM}    visible
    Get Element States    ${DELETE_CANCEL}    contains    focused
    Keyboard Key    press    Tab
    Get Element States    ${DELETE_CONFIRM}    contains    focused

History Setup Should Block Unexpected Requests
    ${probe}=    Evaluate JavaScript    ${None}
    ...    async () => {
    ...        const endpoint = "/api/v1/research/history";
    ...        const unknown = endpoint + "/00000000-0000-4000-8000-000000000099";
    ...        const known = endpoint + "/00000000-0000-4000-8000-000000000001";
    ...        const mock = window.__mockHistory;
    ...        const forwarded = [];
    ...        mock.fallbackProbe = (url, method) => {
    ...            forwarded.push(method + " " + url.pathname);
    ...            return new Response(null, {status: 202});
    ...        };
    ...        const outcomes = [];
    ...        try {
    ...            const results = await Promise.allSettled([
    ...                fetch(endpoint + "?limit=20&offset=0"),
    ...                fetch("/synthetic-sentinel"),
    ...            ]);
    ...            outcomes.push(results[0].status, results[1].value?.status);
    ...            mock.enable(true);
    ...            const rejected = await Promise.allSettled([
    ...                fetch(endpoint + "/"),
    ...                fetch(new Request(new URL(unknown, location.origin), {method: "DELETE"})),
    ...                fetch(new URL(known, location.origin), {method: "PATCH"}),
    ...                fetch(endpoint + "?limit=20"),
    ...                fetch("http://127.0.0.1:1" + known),
    ...            ]);
    ...            outcomes.push(...rejected.map(result => result.status));
    ...            const valid = await fetch(new Request(new URL(known, location.origin)));
    ...            outcomes.push(valid.status);
    ...            const directResult = await new Promise(resolve => {
    ...                const direct = new XMLHttpRequest();
    ...                direct.open("GET", unknown);
    ...                direct.addEventListener("load", () => resolve(direct.status));
    ...                direct.addEventListener("error", () => resolve("blocked"));
    ...                direct.send();
    ...            });
    ...            outcomes.push(directResult);
    ...        } finally {
    ...            mock.fallbackProbe = null;
    ...        }
    ...        return {forwarded, outcomes, writes: mock.deletions};
    ...    }
    ${expected_outcomes}=    Evaluate    ["rejected", 202] + ["rejected"] * 5 + [200, "blocked"]
    ${expected_forwarded}=    Create List    GET /synthetic-sentinel
    Should Be Equal    ${probe}[outcomes]    ${expected_outcomes}
    Should Be Equal    ${probe}[forwarded]    ${expected_forwarded}
    Should Be Equal As Integers    ${probe}[writes]    0
    Go To    ${FRONTEND_BASE_URL}
    ${diagnostic}=    Run Keyword And Expect Error    *Unexpected history requests blocked:*    Assert No Unexpected History Requests
    Should Contain    ${diagnostic}    GET /api/v1/research/history/: unexpected history URL
    Should Contain    ${diagnostic}    DELETE /api/v1/research/history/00000000-0000-4000-8000-000000000099: unexpected history URL
    Should Contain    ${diagnostic}    PATCH /api/v1/research/history/00000000-0000-4000-8000-000000000001: unexpected detail method
    Should Contain    ${diagnostic}    history mock is disabled for this scenario
    Should Contain    ${diagnostic}    unexpected origin
    Should Contain    ${diagnostic}    GET /api/v1/research/history/00000000-0000-4000-8000-000000000099: bypassed the page history mock
