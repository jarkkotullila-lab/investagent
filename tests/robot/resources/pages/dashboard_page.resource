*** Settings ***
Library    Browser

*** Variables ***
${APP_NAME}    css=[data-testid="app-name"]
${BACKEND_STATUS}    css=[data-testid="backend-status"]
${LANGUAGE_SELECTOR}    css=[data-testid="language-selector"]
${RETRY_STATUS_BUTTON}    css=[data-testid="retry-status"]
${AI_STATUS}    css=[data-testid="ai-status"]
${AI_STATUS_REFRESH_BUTTON}    css=[data-testid="ai-status-refresh"]
${RESEARCH_COMPANY_NAME}    css=[data-testid="research-company-name"]
${RESEARCH_SOURCE_ID}    css=[data-testid="research-source-id"]
${RESEARCH_SOURCE_TEXT}    css=[data-testid="research-source-text"]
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

Fill Research Form
    [Arguments]    ${company_name}    ${source_id}    ${source_text}
    Fill Text    ${RESEARCH_COMPANY_NAME}    ${company_name}
    Fill Text    ${RESEARCH_SOURCE_ID}    ${source_id}
    Fill Text    ${RESEARCH_SOURCE_TEXT}    ${source_text}

Submit Research Form
    Click    ${RESEARCH_SUBMIT_BUTTON}

Research Analysis Should Match
    [Arguments]    ${company_name}    ${summary}    ${opportunity}    ${risk}    ${source_reference}
    Wait For Elements State    ${RESEARCH_RESULT}    visible    10s
    ${actual_company}=    Get Text    ${ANALYSIS_COMPANY_NAME}
    Should Be Equal As Strings    ${actual_company}    ${company_name}
    ${actual_summary}=    Get Text    ${ANALYSIS_SUMMARY}
    Should Be Equal As Strings    ${actual_summary}    ${summary}
    ${actual_opportunities}=    Get Text    ${ANALYSIS_OPPORTUNITIES}
    Should Contain    ${actual_opportunities}    ${opportunity}
    ${actual_risks}=    Get Text    ${ANALYSIS_RISKS}
    Should Contain    ${actual_risks}    ${risk}
    ${actual_sources}=    Get Text    ${ANALYSIS_SOURCE_REFERENCES}
    Should Contain    ${actual_sources}    ${source_reference}

Mock Research API Response
    Evaluate JavaScript    ${None}
    ...    (originalFetch => {
    ...        window.fetch = (input, init) => {
    ...            const requestUrl = input instanceof Request ? input.url : String(input);
    ...            if (new URL(requestUrl, window.location.href).pathname === "/api/v1/research/analyze") {
    ...                window.__researchSubmissionCount = (window.__researchSubmissionCount || 0) + 1;
    ...                return Promise.resolve(new Response(JSON.stringify({
    ...                    company_name: "Example Technologies",
    ...                    summary: "Synthetic analysis based on the submitted research.",
    ...                    opportunities: ["Synthetic opportunity."],
    ...                    risks: ["Synthetic risk."],
    ...                    source_references: ["annual-report-2025"]
    ...                }), { status: 200, headers: { "Content-Type": "application/json" } }));
    ...            }
    ...            return originalFetch(input, init);
    ...        };
    ...        window.__researchSubmissionCount = 0;
    ...    })(window.fetch.bind(window))

Fill Research Form With Example Data
    Click    ${RESEARCH_FILL_EXAMPLE_BUTTON}

Research Form Should Contain Example Data
    Get Property    ${RESEARCH_COMPANY_NAME}    value    ==    Example Technologies
    Get Property    ${RESEARCH_SOURCE_ID}    value    ==    annual-report-2025
    Get Property
    ...    ${RESEARCH_SOURCE_TEXT}
    ...    value
    ...    ==
    ...    Example Technologies reported revenue growth of 12 percent in 2025. Operating costs decreased by 5 percent. The company plans to expand into European markets in 2027. Increasing competition and dependence on a single major customer remain significant risks.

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
