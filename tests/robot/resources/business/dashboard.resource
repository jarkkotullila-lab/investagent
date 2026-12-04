*** Settings ***
Resource    ../pages/dashboard_page.resource

*** Keywords ***
Dashboard Should Display Its Application Name
    Dashboard Application Name Should Be    InvestAgent

Dashboard Should Report The Backend Online
    Dashboard Backend Status Should Be    online    Backend is online

Dashboard Should Report The Backend Offline
    Dashboard Backend Status Should Be    offline    Backend is offline

Switch Dashboard Language To Finnish
    Select Dashboard Language    fi
    Dashboard Document Language Should Be    fi
    Dashboard Backend Status Should Be    online    Taustapalvelu on käytettävissä

Switch Dashboard Language To English
    Select Dashboard Language    en
    Dashboard Document Language Should Be    en
    Dashboard Backend Status Should Be    online    Backend is online

Submit Multi-source Example And Verify Analysis
    Mock Research API Response
    Fill Research Form With Example Data
    Research Form Should Contain Example Data
    Research Submission Count Should Be    0
    Dashboard Should Report The Backend Online
    Submit Research Form
    Research Submission Count Should Be    1
    Research Analysis Should Match
    ...    Example Technologies
    ...    Synthetic analysis based on the submitted research.
    ...    Synthetic opportunity.
    ...    Synthetic risk.
    ...    annual-report-2025
    ...    strategy-update-2026

Edit Research Sources And Preserve The Remaining Inputs
    Use A Narrow Dashboard Viewport
    ${company}=    Evaluate    "Company" + "X" * 193
    ${result_text}=    Evaluate    "Synthetic" + "Y" * 291
    ${source_id}=    Evaluate    "report" + "Z" * 194
    Mock Research API Response    ${result_text}
    Fill Research Company Name    ${company}
    Fill Research Source    0    ${source_id}    Synthetic report text.
    Add Research Source
    Fill Research Source    1    draft    Synthetic draft text.
    Add Research Source
    Fill Research Source    2    strategy    Synthetic strategy text.
    Remove Research Source    1
    Research Source Count Should Be    2
    Research Source Should Contain    0    ${source_id}    Synthetic report text.
    Research Source Should Contain    1    strategy    Synthetic strategy text.
    Dashboard Should Fit The Viewport    English form before analysis
    Research Submission Count Should Be    0
    Submit Research Form
    Research Analysis Should Preserve Long Text    ${company}    ${result_text}
    Research Analysis Should Reference Sources    ${source_id}    strategy
    Dashboard Should Fit The Viewport    English dashboard after analysis
    Research Analysis Should Fit The Viewport
    Select Dashboard Language    fi
    Dashboard Document Language Should Be    fi
    Dashboard Should Fit The Viewport    Finnish dashboard after analysis
    Research Analysis Should Fit The Viewport
    Research Submission Count Should Be    1

Correct Duplicate Sources And Analyze Research
    Mock Research API Response
    Fill Research Company Name    Example Technologies
    Fill Research Source    0    report    Synthetic report text.
    Add Research Source
    Fill Research Source    1    report    Synthetic strategy text.
    Submit Research Form
    Research Form Should Report Duplicate Source IDs
    Research Submission Count Should Be    0
    Fill Research Source    1    strategy    Synthetic strategy text.
    Submit Research Form
    Research Analysis Should Reference Sources    report    strategy
    Research Submission Count Should Be    1

Dashboard Should Report Ollama Unavailable While Backend Is Online
    Mock AI Status As Ollama Unavailable
    Refresh Dashboard AI Status
    Dashboard Should Report The Backend Online
    Dashboard AI Status Should Be Ollama Unavailable

Simulate An Unavailable Backend
    Make Dashboard Health Endpoint Unavailable
    Retry Dashboard Backend Connection
