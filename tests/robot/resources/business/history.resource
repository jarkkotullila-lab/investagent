*** Settings ***
Resource    ../pages/dashboard_page.resource
Resource    ../pages/history_page.resource

*** Keywords ***
Save A Multi-source Analysis And Inspect The Saved Research
    Mock Research API Response
    Mock History API
    Fill Research Form With Example Data
    Submit Research Form
    Research Analysis Should Match
    ...    Example Technologies
    ...    Synthetic analysis based on the submitted research.
    ...    Synthetic opportunity.
    ...    Synthetic risk.
    ...    annual-report-2025
    ...    strategy-update-2026
    History Write Counts Should Be    0    0
    Save Displayed Research
    History Write Counts Should Be    1    0
    Mock History Should Have Saved The Displayed Research
    Open Research History
    Open A Saved Research Entry    Example Technologies
    Saved Research Should Show Its Analysis
    ...    Example Technologies
    ...    Synthetic analysis based on the submitted research.
    ...    Synthetic opportunity.
    ...    Synthetic risk.
    ...    annual-report-2025
    ...    strategy-update-2026
    Saved Research Should Show The Original Sources
    Research Submission Count Should Be    1
    Return To The History List
    Research History Should List    Example Technologies

Navigate With An Unsubmitted Multi-source Draft
    Mock Research API Response
    Mock History API
    Fill Research Form With Example Data
    Open Research History
    Research History Should Be Empty
    Return To The Research Form
    Research Form Should Contain Example Data
    Research Submission Count Should Be    0
    History Write Counts Should Be    0    0

Cancel And Then Delete Saved Research
    Mock History API    seed_entry=${True}
    Open Research History
    Open A Saved Research Entry    Synthetic Company
    Request Deletion Of The Saved Research
    Delete Confirmation Should Identify    Synthetic Company
    Cancel Deletion Of The Saved Research
    History Write Counts Should Be    0    0
    Saved Research Should Still Be Open
    Request Deletion Of The Saved Research
    Confirm Deletion Of The Saved Research
    Research History Should Report The Deletion
    Research History Should Be Empty
    History Write Counts Should Be    0    1

Retry History After Storage Unavailability
    Mock History API    seed_entry=${True}
    Make Mock History Storage Unavailable
    Open Research History
    Research History Should Report Unavailable Storage
    Make Mock History Storage Available
    Retry Loading Research History
    Research History Should List    Synthetic Company

Inspect Saved Research With Ollama Unavailable
    Mock AI Status As Ollama Unavailable
    Refresh Dashboard AI Status
    Dashboard AI Status Should Be Ollama Unavailable
    Mock History API    seed_entry=${True}
    Open Research History
    Open A Saved Research Entry    Synthetic Company
    Saved Research Should Show Its Analysis
    ...    Synthetic Company
    ...    Synthetic saved analysis.
    ...    Synthetic saved opportunity.
    ...    Synthetic saved risk.
    ...    seeded-report
    History Write Counts Should Be    0    0

Inspect Long Saved Research On A Narrow Screen
    Use A Narrow Dashboard Viewport
    ${company}=    Evaluate    "Company" + "X" * 193
    ${result_text}=    Evaluate    "Synthetic" + "Y" * 291
    ${source_id}=    Evaluate    "report" + "Z" * 194
    ${source_text}=    Evaluate    "Synthetic line one." + chr(10) + " " * 2 + "<script>test()</script> " + "A" * 600
    Mock Research API Response    ${result_text}
    Mock History API
    Fill Research Company Name    ${company}
    Fill Research Source    0    ${source_id}    ${source_text}
    Submit Research Form
    Save Displayed Research
    Open Research History
    Research History Should List    ${company}
    Dashboard Should Fit The Viewport    English saved research list
    Open A Saved Research Entry    ${company}
    Saved Research Should Show Its Analysis    ${company}    ${result_text}    ${result_text}
    ...    ${result_text}    ${source_id}
    Saved Source Should Match Exactly    0    ${source_id}    ${source_text}
    Saved Research Should Have No Injected Markup
    Dashboard Should Fit The Viewport    English saved research details
    Select Dashboard Language    fi
    Dashboard Document Language Should Be    fi
    Saved Research Should Show The Finnish Source Heading
    Saved Source Should Match Exactly    0    ${source_id}    ${source_text}
    Dashboard Should Fit The Viewport    Finnish saved research details
    Request Deletion Of The Saved Research
    Dashboard Should Fit The Viewport    Finnish delete confirmation
    Delete Confirmation Should Fit The Viewport
    Cancel Deletion Of The Saved Research
    Return To The History List
    Research History Should List    ${company}
    Dashboard Should Fit The Viewport    Finnish saved research list
    History Write Counts Should Be    1    0

Continue The Research Draft During Deletion
    Mock History API    seed_entry=${True}
    Fill Research Form With Example Data
    Open Research History
    Open A Saved Research Entry    Synthetic Company
    Hold The Next Mock History Deletion
    Request Deletion Of The Saved Research
    Confirm Deletion With The Keyboard
    History Write Counts Should Be    0    1
    Return To Research With The Keyboard While Deletion Is Pending
    Research Form Should Contain Example Data
    Release The Pending Mock History Deletion
    Research History Should Report The Deletion
    Research Heading Should Retain Focus
    Research Form Should Contain Example Data
    Open Research History
    Research History Should Be Empty
    History Write Counts Should Be    0    1
