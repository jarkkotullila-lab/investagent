*** Settings ***
Resource         ../../resources/business/history.resource
Resource         ../../resources/common/browser_setup.resource
Test Setup       Start Dashboard Browser Session
Test Teardown    Finish Dashboard Browser Session

*** Test Cases ***
Users Explicitly Save An Analysis And Inspect Its Original Sources
    [Tags]    smoke    ui    history
    Save A Multi-source Analysis And Inspect The Saved Research

Users Keep Their Draft When Moving Between Research And History
    [Tags]    ui    history
    Navigate With An Unsubmitted Multi-source Draft

Users Can Cancel Deletion And Then Confirm It
    [Tags]    ui    history
    Cancel And Then Delete Saved Research

Users Can Recover When History Storage Becomes Available
    [Tags]    ui    history
    Retry History After Storage Unavailability

Users Can Read Saved Research When Ollama Is Unavailable
    [Tags]    ui    history
    Inspect Saved Research With Ollama Unavailable

Saved Research Fits A Narrow Screen In English And Finnish
    [Tags]    ui    history
    Inspect Long Saved Research On A Narrow Screen

Users Can Continue Research With The Keyboard During Deletion
    [Tags]    ui    history
    Continue The Research Draft During Deletion

Unexpected History Requests Fail The Browser Guard Before Network Access
    [Tags]    ui    history
    History Setup Should Block Unexpected Requests
