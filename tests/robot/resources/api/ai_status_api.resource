*** Settings ***
Library     RequestsLibrary
Resource    ../common/api_config.resource

*** Keywords ***
AI Status Should Report A Disabled Provider
    Create Session    investagent-ai-status    ${API_BASE_URL}    timeout=${API_REQUEST_TIMEOUT}
    ${response}=    GET On Session    investagent-ai-status    /api/v1/ai/status
    Should Be Equal As Integers    ${response.status_code}    200
    ${expected}=    Create Dictionary    status=disabled    model=${None}
    Should Be Equal    ${response.json()}    ${expected}
