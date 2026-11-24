*** Settings ***
Resource    ../../resources/api/ai_status_api.resource

*** Test Cases ***
InvestAgent API Should Report AI Provider Disabled
    [Tags]    api    ai-status
    AI Status Should Report A Disabled Provider
