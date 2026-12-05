*** Settings ***
Library    Browser    jsextension=${CURDIR}/history_mock.cjs

*** Variables ***
${FRONTEND_BASE_URL}    http://127.0.0.1:5173

*** Keywords ***
Start Dashboard Browser Session
    New Browser    chromium    headless=True    reuse_existing=False
    New Context    serviceWorkers=block
    Install History Guard
    New Page    ${FRONTEND_BASE_URL}

Finish Dashboard Browser Session
    ${browser_ids}=    Get Browser Ids
    IF    $browser_ids
        TRY
            Assert No Unexpected History Requests
        FINALLY
            Run Keyword If Test Failed    Take Screenshot    EMBED
            Close Browser    ALL
        END
    END
