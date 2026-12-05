*** Settings ***
Resource    ../common/browser_setup.resource

*** Variables ***
${APP_NAME}    css=[data-testid="app-name"]
${BACKEND_STATUS}    css=[data-testid="backend-status"]
${LANGUAGE_SELECTOR}    css=[data-testid="language-selector"]
${RETRY_STATUS_BUTTON}    css=[data-testid="retry-status"]
${AI_STATUS}    css=[data-testid="ai-status"]
${AI_STATUS_REFRESH_BUTTON}    css=[data-testid="ai-status-refresh"]
${RESEARCH_COMPANY_NAME}    css=[data-testid="research-company-name"]
${RESEARCH_SOURCES}    css=[data-testid="research-source"]
${RESEARCH_SOURCE_ID}    css=[data-testid="research-source-id"]
${RESEARCH_SOURCE_TEXT}    css=[data-testid="research-source-text"]
${RESEARCH_ADD_SOURCE_BUTTON}    css=[data-testid="research-add-source"]
${RESEARCH_REMOVE_SOURCE_BUTTON}    css=[data-testid="research-remove-source"]
${RESEARCH_STATUS}    css=[data-testid="research-status"]
${RESEARCH_FILL_EXAMPLE_BUTTON}    css=[data-testid="research-fill-example"]
${RESEARCH_SUBMIT_BUTTON}    css=[data-testid="research-submit"]
${RESEARCH_RESULT}    css=[data-testid="research-result"]
${ANALYSIS_COMPANY_NAME}    css=[data-testid="analysis-company-name"]
${ANALYSIS_SUMMARY}    css=[data-testid="analysis-summary"]
${ANALYSIS_OPPORTUNITIES}    css=[data-testid="analysis-opportunities"]
${ANALYSIS_RISKS}    css=[data-testid="analysis-risks"]
${ANALYSIS_SOURCE_REFERENCES}    css=[data-testid="analysis-source-references"]

*** Keywords ***
Dashboard Application Name Should Be
    [Arguments]    ${expected_name}
    ${actual_name}=    Get Text    ${APP_NAME}
    Should Be Equal As Strings    ${actual_name}    ${expected_name}

Dashboard Backend Status Should Be
    [Arguments]    ${expected_status}    ${expected_text}
    Wait For Elements State
    ...    css=[data-testid="backend-status"][data-status="${expected_status}"]
    ...    visible
    ...    10s
    ${actual_text}=    Get Text    ${BACKEND_STATUS}
    Should Be Equal As Strings    ${actual_text}    ${expected_text}

Select Dashboard Language
    [Arguments]    ${language}
    Select Options By    ${LANGUAGE_SELECTOR}    value    ${language}

Dashboard Document Language Should Be
    [Arguments]    ${expected_language}
    Get Attribute    html    lang    ==    ${expected_language}

Retry Dashboard Backend Connection
    Click    ${RETRY_STATUS_BUTTON}

Make Dashboard Health Endpoint Unavailable
    Evaluate JavaScript    ${None}
    ...    (originalFetch => {
    ...        window.fetch = (input, init) => {
    ...            const requestUrl = input instanceof Request ? input.url : String(input);
    ...            if (new URL(requestUrl, window.location.href).pathname === "/api/v1/health") {
    ...                return Promise.reject(new TypeError("Health endpoint unavailable"));
    ...            }
    ...            return originalFetch(input, init);
    ...        };
    ...    })(window.fetch.bind(window))

Fill Research Company Name
    [Arguments]    ${company_name}
    Fill Text    ${RESEARCH_COMPANY_NAME}    ${company_name}

Fill Research Source
    [Arguments]    ${index}    ${source_id}    ${source_text}
    Fill Text    ${RESEARCH_SOURCES} >> nth=${index} >> ${RESEARCH_SOURCE_ID}    ${source_id}
    Fill Text    ${RESEARCH_SOURCES} >> nth=${index} >> ${RESEARCH_SOURCE_TEXT}    ${source_text}

Add Research Source
    Click    ${RESEARCH_ADD_SOURCE_BUTTON}

Remove Research Source
    [Arguments]    ${index}
    Click    ${RESEARCH_SOURCES} >> nth=${index} >> ${RESEARCH_REMOVE_SOURCE_BUTTON}

Use A Narrow Dashboard Viewport
    Set Viewport Size    360    800

Dashboard Should Fit The Viewport
    [Arguments]    ${phase}
    ${layout}=    Evaluate JavaScript    ${None}
    ...    () => {
    ...        const root = document.documentElement;
    ...        const header = document.querySelector(".app-header");
    ...        const width = root.clientWidth;
    ...        const scrollX = window.scrollX;
    ...        const overflowing = [];
    ...        if (root.scrollWidth > width) {
    ...            for (const element of document.body.querySelectorAll("*")) {
    ...                const { left, right, width: boxWidth } = element.getBoundingClientRect();
    ...                const boxOverflows = boxWidth > 0 && (left + scrollX < 0 || right + scrollX > width);
    ...                const style = getComputedStyle(element);
    ...                const hasVisibleOverflow = element.clientWidth > 0 &&
    ...                    element.scrollWidth > element.clientWidth &&
    ...                    style.overflowX === "visible";
    ...                if (boxOverflows || hasVisibleOverflow) {
    ...                    overflowing.push({
    ...                        tag: element.tagName,
    ...                        id: element.id,
    ...                        className: element.getAttribute("class"),
    ...                        testId: element.dataset.testid,
    ...                        left: left + scrollX,
    ...                        right: right + scrollX,
    ...                        width: boxWidth,
    ...                        clientWidth: element.clientWidth,
    ...                        scrollWidth: element.scrollWidth,
    ...                        display: style.display,
    ...                        minInlineSize: style.minInlineSize,
    ...                        gridTemplateColumns: style.gridTemplateColumns,
    ...                        fontFamily: style.fontFamily,
    ...                    });
    ...                }
    ...            }
    ...        }
    ...        return {
    ...            viewportWidth: window.innerWidth,
    ...            clientWidth: width,
    ...            scrollWidth: root.scrollWidth,
    ...            headerClientWidth: header.clientWidth,
    ...            headerScrollWidth: header.scrollWidth,
    ...            scrollX,
    ...            language: root.lang,
    ...            fontStatus: document.fonts.status,
    ...            userAgent: navigator.userAgent,
    ...            overflowing,
    ...        };
    ...    }
    Log    Dashboard layout (${phase}): ${layout}
    Should Be Equal As Integers    ${layout}[viewportWidth]    360
    ...    The narrow scenario should run at a 360-pixel viewport (${phase}).
    Should Be True    $layout["scrollWidth"] <= $layout["clientWidth"]
    ...    The dashboard should fit without horizontal scrolling (${phase}). ${layout}
    Should Be True    $layout["headerScrollWidth"] <= $layout["headerClientWidth"]
    ...    The dashboard header should fit its content (${phase}). ${layout}

Research Source Count Should Be
    [Arguments]    ${expected_count}
    Get Element Count    ${RESEARCH_SOURCES}    ==    ${expected_count}

Research Source Should Contain
    [Arguments]    ${index}    ${source_id}    ${source_text}
    Get Property    ${RESEARCH_SOURCES} >> nth=${index} >> ${RESEARCH_SOURCE_ID}    value    ==    ${source_id}
    Get Property    ${RESEARCH_SOURCES} >> nth=${index} >> ${RESEARCH_SOURCE_TEXT}    value    ==    ${source_text}

Research Form Should Report Duplicate Source IDs
    Get Attribute    ${RESEARCH_STATUS}    data-state    ==    validation-error
    Get Text    ${RESEARCH_SOURCES} >> nth=1    contains    This source ID is already in use.

Submit Research Form
    Click    ${RESEARCH_SUBMIT_BUTTON}

Research Analysis Should Match
    [Arguments]    ${company_name}    ${summary}    ${opportunity}    ${risk}    @{source_references}
    Wait For Elements State    ${RESEARCH_RESULT}    visible    10s
    ${actual_company}=    Get Text    ${ANALYSIS_COMPANY_NAME}
    Should Be Equal As Strings    ${actual_company}    ${company_name}
    ${actual_summary}=    Get Text    ${ANALYSIS_SUMMARY}
    Should Be Equal As Strings    ${actual_summary}    ${summary}
    ${actual_opportunities}=    Get Text    ${ANALYSIS_OPPORTUNITIES}
    Should Contain    ${actual_opportunities}    ${opportunity}
    ${actual_risks}=    Get Text    ${ANALYSIS_RISKS}
    Should Contain    ${actual_risks}    ${risk}
    Research Analysis Should Reference Sources    @{source_references}

Research Analysis Should Reference Sources
    [Arguments]    @{source_references}
    Wait For Elements State    ${RESEARCH_RESULT}    visible    10s
    ${actual_sources}=    Evaluate JavaScript    ${ANALYSIS_SOURCE_REFERENCES}
    ...    (list) => Array.from(list.children, (item) => item.textContent)
    Should Be Equal    ${actual_sources}    ${source_references}

Research Analysis Should Preserve Long Text
    [Arguments]    ${company_name}    ${result_text}
    Wait For Elements State    ${RESEARCH_RESULT}    visible    10s
    Get Property    ${ANALYSIS_COMPANY_NAME}    textContent    ==    ${company_name}
    Get Property    ${ANALYSIS_SUMMARY}    textContent    ==    ${result_text}
    Get Property    ${ANALYSIS_OPPORTUNITIES} >> css=li    textContent    ==    ${result_text}
    Get Property    ${ANALYSIS_RISKS} >> css=li    textContent    ==    ${result_text}

Research Analysis Should Fit The Viewport
    ${layout}=    Evaluate JavaScript    ${RESEARCH_RESULT}
    ...    (result) => {
    ...        const { left, right } = result.getBoundingClientRect();
    ...        const viewport = document.documentElement.clientWidth;
    ...        return { left, right, viewport, clientWidth: result.clientWidth, scrollWidth: result.scrollWidth };
    ...    }
    Log    Analysis layout: ${layout}
    Should Be True    0 <= $layout["left"] <= $layout["right"] <= $layout["viewport"]
    ...    The analysis should fit within the viewport. ${layout}
    Should Be True    $layout["scrollWidth"] <= $layout["clientWidth"]
    ...    The analysis content should fit within its container. ${layout}

Mock Research API Response
    [Arguments]    ${long_text}=${None}
    Evaluate JavaScript    ${None}
    ...    (longText) => {
    ...        const originalFetch = window.fetch.bind(window);
    ...        window.fetch = (input, init) => {
    ...            const requestUrl = input instanceof Request ? input.url : String(input);
    ...            if (new URL(requestUrl, window.location.href).pathname === "/api/v1/research/analyze") {
    ...                window.__researchSubmissionCount = (window.__researchSubmissionCount || 0) + 1;
    ...                const { company_name, sources } = JSON.parse(init.body);
    ...                return Promise.resolve(new Response(JSON.stringify({
    ...                    company_name,
    ...                    summary: longText ?? "Synthetic analysis based on the submitted research.",
    ...                    opportunities: [longText ?? "Synthetic opportunity."],
    ...                    risks: [longText ?? "Synthetic risk."],
    ...                    source_references: sources.map(source => source.source_id)
    ...                }), { status: 200, headers: { "Content-Type": "application/json" } }));
    ...            }
    ...            return originalFetch(input, init);
    ...        };
    ...        window.__researchSubmissionCount = 0;
    ...    }
    ...    arg=${long_text}

Fill Research Form With Example Data
    Click    ${RESEARCH_FILL_EXAMPLE_BUTTON}

Research Form Should Contain Example Data
    Get Property    ${RESEARCH_COMPANY_NAME}    value    ==    Example Technologies
    Research Source Count Should Be    2
    Research Source Should Contain
    ...    0
    ...    annual-report-2025
    ...    Example Technologies reported revenue growth of 12 percent in 2025. Operating costs decreased by 5 percent. The company plans to expand into European markets in 2027. Increasing competition and dependence on a single major customer remain significant risks.
    Research Source Should Contain
    ...    1
    ...    strategy-update-2026
    ...    In a synthetic strategy update, Example Technologies reported a pilot program with two new distributors. Both pilots have yet to convert into long-term agreements.

Research Submission Count Should Be
    [Arguments]    ${expected_count}
    ${actual_count}=    Evaluate JavaScript    ${None}    () => window.__researchSubmissionCount || 0
    Should Be Equal As Integers    ${actual_count}    ${expected_count}

Mock AI Status As Ollama Unavailable
    Evaluate JavaScript    ${None}
    ...    (originalFetch => {
    ...        window.fetch = (input, init) => {
    ...            const requestUrl = input instanceof Request ? input.url : String(input);
    ...            if (new URL(requestUrl, window.location.href).pathname === "/api/v1/ai/status") {
    ...                return Promise.resolve(new Response(JSON.stringify({
    ...                    status: "ollama_unavailable",
    ...                    model: "qwen2.5:3b"
    ...                }), { status: 200, headers: { "Content-Type": "application/json" } }));
    ...            }
    ...            return originalFetch(input, init);
    ...        };
    ...    })(window.fetch.bind(window))

Refresh Dashboard AI Status
    Click    ${AI_STATUS_REFRESH_BUTTON}

Dashboard AI Status Should Be Ollama Unavailable
    Wait For Elements State
    ...    css=[data-testid="ai-status"][data-status="ollama_unavailable"]
    ...    visible
    ...    10s
    ${actual_status}=    Get Text    ${AI_STATUS}
    Should Be Equal As Strings    ${actual_status}    Ollama is unavailable.
    ${actual_model}=    Get Text    css=[data-testid="ai-model"]
    Should Be Equal As Strings    ${actual_model}    Configured model: qwen2.5:3b
