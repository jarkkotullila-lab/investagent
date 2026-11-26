*** Settings ***
Resource    ../../resources/api/research_api.resource

*** Test Cases ***
InvestAgent Should Explain Research Analysis Is Not Available Yet
    [Tags]    api
    API Research Analysis Should Report Not Implemented Yet

Research Requires At Least One Source Even When AI Is Disabled
    [Tags]    api
    API Research Analysis Should Reject An Empty Source List

Research Rejects Blank Source Text Even When AI Is Disabled
    [Tags]    api
    API Research Analysis Should Reject Blank Source Text
