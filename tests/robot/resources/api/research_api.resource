*** Settings ***
Library     RequestsLibrary
Resource    ../common/api_config.resource

*** Keywords ***
API Research Analysis Should Report Not Implemented Yet
    ${source}=    Create Dictionary
    ...    source_id=synthetic-source-1
    ...    text=Synthetic research note for API contract testing.
    ${sources}=    Create List    ${source}
    ${request}=    Create Dictionary
    ...    company_name=Example Corporation
    ...    sources=${sources}
    ${response}=    Submit Research Request    ${request}    501
    ${expected}=    Create Dictionary    detail=Research analysis is not implemented yet.
    Should Be Equal    ${response.json()}    ${expected}

API Research Analysis Should Reject An Empty Source List
    ${sources}=    Create List
    ${request}=    Create Dictionary    company_name=Example Corporation    sources=${sources}
    ${response}=    Submit Research Request    ${request}    422
    ${location}=    Create List    body    sources
    Should Be Equal    ${response.json()}[detail][0][loc]    ${location}

API Research Analysis Should Reject Blank Source Text
    ${source}=    Create Dictionary    source_id=synthetic-source-1    text=${SPACE}${SPACE}
    ${sources}=    Create List    ${source}
    ${request}=    Create Dictionary    company_name=Example Corporation    sources=${sources}
    ${response}=    Submit Research Request    ${request}    422
    ${location}=    Create List    body    sources    ${0}    text
    Should Be Equal    ${response.json()}[detail][0][loc]    ${location}

Submit Research Request
    [Arguments]    ${request}    ${expected_status}
    Create Session    investagent-research    ${API_BASE_URL}    timeout=${API_REQUEST_TIMEOUT}
    ${response}=    POST On Session
    ...    investagent-research
    ...    /api/v1/research/analyze
    ...    json=${request}
    ...    expected_status=${expected_status}
    RETURN    ${response}
