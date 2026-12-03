*** Settings ***
Resource       ../../resources/api/history_api.resource
Suite Setup    Connect To Isolated Research History
Test Tags      api    history

*** Test Cases ***
Explicitly Saved Research Can Be Listed Retrieved And Deleted With AI Disabled
    [Teardown]    Clean Up Saved Research
    Research History Should Be Empty
    Save Synthetic Research In History
    Saved Research Should Appear As A Summary
    Retrieve Saved Research With Its Original Sources And Analysis
    Delete Saved Research
    Deleted Research Should Be Unavailable
    Research History Should Be Empty

Research That Cites An Unknown Source Cannot Be Saved
    Reject Research With An Unknown Source Reference
    Research History Should Be Empty
