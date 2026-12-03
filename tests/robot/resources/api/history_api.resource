*** Settings ***
Library     Collections
Library     RequestsLibrary
Resource    ../common/api_config.resource

*** Variables ***
${ISOLATED_HISTORY_API_BASE_URL}    ${EMPTY}
${HISTORY_ENDPOINT}                 /api/v1/research/history

*** Keywords ***
Connect To Isolated Research History
    Should Not Be Empty    ${ISOLATED_HISTORY_API_BASE_URL}
    ...    Start history acceptance through tests/robot/run_api.py.
    Should Be Equal    ${API_BASE_URL}    ${ISOLATED_HISTORY_API_BASE_URL}
    Create Session    investagent-history    ${API_BASE_URL}    timeout=${API_REQUEST_TIMEOUT}

Build Synthetic Research History Submission
    [Arguments]    ${reference}=synthetic-source-1
    ${source}=    Create Dictionary
    ...    source_id=synthetic-source-1
    ...    text=Synthetic source text for history acceptance.
    ${sources}=    Create List    ${source}
    ${request}=    Create Dictionary
    ...    company_name=${SPACE}Example Corporation${SPACE}
    ...    sources=${sources}
    ${citations}=    Create List    ${reference}
    ${empty}=    Create List
    ${analysis}=    Create Dictionary
    ...    company_name=Example Corporation
    ...    summary=Synthetic analysis for history acceptance.
    ...    opportunities=${empty}
    ...    risks=${empty}
    ...    source_references=${citations}
    ${submission}=    Create Dictionary    request=${request}    analysis=${analysis}
    RETURN    ${submission}

Research History Should Be Empty
    ${response}=    GET On Session    investagent-history    ${HISTORY_ENDPOINT}
    Should Be Empty    ${response.json()}[items]

Save Synthetic Research In History
    ${submission}=    Build Synthetic Research History Submission
    ${response}=    POST On Session    investagent-history    ${HISTORY_ENDPOINT}
    ...    json=${submission}    expected_status=201
    ${saved}=    Set Variable    ${response.json()}
    Set Test Variable    $saved_history_id    ${saved}[id]
    Should Be Equal    ${saved}[company_name]    Example Corporation
    Should Be Equal    ${saved}[sources]    ${submission}[request][sources]
    Should Be Equal    ${saved}[analysis]    ${submission}[analysis]
    Should Be Equal    ${saved}[submitted_provenance]    ${NONE}

Saved Research Should Appear As A Summary
    ${response}=    GET On Session    investagent-history    url=${HISTORY_ENDPOINT}?limit=1
    ${items}=    Set Variable    ${response.json()}[items]
    Length Should Be    ${items}    1
    Should Be Equal    ${items}[0][id]    ${saved_history_id}
    Dictionary Should Not Contain Key    ${items}[0]    sources
    Dictionary Should Not Contain Key    ${items}[0]    analysis

Retrieve Saved Research With Its Original Sources And Analysis
    ${submission}=    Build Synthetic Research History Submission
    ${response}=    GET On Session    investagent-history    ${HISTORY_ENDPOINT}/${saved_history_id}
    Should Be Equal    ${response.json()}[sources]    ${submission}[request][sources]
    Should Be Equal    ${response.json()}[analysis]    ${submission}[analysis]

Delete Saved Research
    ${response}=    DELETE On Session    investagent-history
    ...    ${HISTORY_ENDPOINT}/${saved_history_id}    expected_status=204
    Should Be Empty    ${response.content}

Deleted Research Should Be Unavailable
    GET On Session    investagent-history    ${HISTORY_ENDPOINT}/${saved_history_id}
    ...    expected_status=404
    DELETE On Session    investagent-history    ${HISTORY_ENDPOINT}/${saved_history_id}
    ...    expected_status=404

Clean Up Saved Research
    ${entry_id}=    Get Variable Value    $saved_history_id    ${NONE}
    IF    $entry_id is not None
        ${response}=    DELETE On Session    investagent-history
        ...    ${HISTORY_ENDPOINT}/${entry_id}    expected_status=anything
        Should Contain    ${{[204, 404]}}    ${response.status_code}
    END

Reject Research With An Unknown Source Reference
    ${submission}=    Build Synthetic Research History Submission    synthetic-private-marker
    ${response}=    POST On Session    investagent-history    ${HISTORY_ENDPOINT}
    ...    json=${submission}    expected_status=422
    Should Contain    ${response.json()}[detail][0][msg]    source ID absent from the request
    Should Not Contain    ${response.text}    synthetic-private-marker
