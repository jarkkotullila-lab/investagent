# Testing strategy

## Backend

Use Pytest for fast, deterministic unit and integration tests. HTTPX's
`AsyncClient` with `ASGITransport` exercises the application in-process, so
backend tests do not need a separately running server. Tests cover the health
contract, AI availability states, and mocked Ollama metadata responses without
requiring a running Ollama service. Research tests cover exact request limits,
blank fields, duplicate IDs, and HTTP 422 before provider resolution. Mocked
providers cover successful analysis and HTTP 502 for invalid model output,
including company mismatches, unexpected fields, and invalid citations.
Factual grounding and semantic quality are separate evaluation concerns.
Validation-error tests verify that HTTP 422 preserves location, type, and
safe messages while excluding synthetic private-data markers from field-level
and aggregate-limit errors. Evaluator tests check exact company identity
against the normalized request name.

History tests apply Alembic to disposable databases under Pytest's
`tmp_path`. Every history API test overrides inherited database settings
with a temporary path. Only tests that need a schema run migrations. Tests
verify that failure after real DDL and revision bookkeeping rolls back both
and that subsequent upgrades succeed. They also check migration/model
consistency, persistence, failed write rollback, and POSIX database and
sidecar permissions. API coverage verifies explicit saves, bounded ordering
and pagination, safe failures, allowed loopback hosts, rejected unrelated
hosts, and analysis with migrated and unavailable storage. The tests inject
fake research providers where analysis is exercised.

Run from `backend/`:

```shell
uv run --locked pytest
```

## API acceptance tests

Robot Framework is the acceptance test layer. API requests and response
contract assertions belong in API resources; suites describe business-readable
behavior. Use the acceptance runner for history or for the full suite.
It migrates an isolated temporary database, passes an already bound loopback
socket to its API process, and verifies health, disabled AI, and empty
history before running Robot. The history suite requires the isolated
runner's origin. The runner closes its own socket copy after launch, checks
for API exits while Robot runs, and stops subprocesses on completion or
interruption. API requests have a five-second timeout and Robot has a
120-second deadline. Deterministic Pytest coverage simulates API exit
after readiness, spawn failure, timeout, and interruption. Only reports
are published as artifacts.

Research acceptance covers HTTP 501 for valid analysis input with AI disabled
and HTTP 422 for invalid requests. History acceptance covers the explicit
save, list, retrieve, and delete lifecycle and rejection of an unknown
citation. Run from the repository root after installing the locked backend
dependencies:

```shell
uv run --no-project --python 3.12 \
  --with-requirements tests/robot/requirements.txt \
  python tests/robot/run_api.py
```

Select `--suite History` for history alone. Reports are written to
`test-results/api` unless `--outputdir` is set.
The direct Robot Framework and RequestsLibrary versions are pinned in
`tests/robot/requirements.txt`; UI tests add the pinned Browser Library from
`tests/robot/requirements-ui.txt`. CI and local setup use these same files.
Transitive Python dependencies are not lockfile-pinned and may vary within
their upstream constraints. Browser Library's Node wrapper dependencies are
locked by the package's bundled npm lockfile.

## Frontend component tests

Vitest and React Testing Library cover dashboard rendering, backend and AI
availability states, the synthetic example fill/confirmation flow, research
submission and result rendering. Research coverage includes one to ten
sources, identity and focus after deleting a middle source, Unicode character
limits, exact ID matching, ordered request serialization, and client-side
validation that blocks invalid requests. Tests verify English and Finnish
feedback, focus and accessible descriptions for field and aggregate errors,
and source preservation across language changes and API errors. A deferred
two-source request covers the in-flight form lock and result clearing after
source removal. Unicode cases cover preserved U+FEFF and rejected isolated
surrogates. Focus and accessible descriptions are checked in the DOM.
Network requests are mocked, so component tests do not require a running API.

History component tests cover explicit multi-source saves, exact request and
analysis association, duplicate-request guards, and confirmed versus uncertain
write outcomes. List and detail tests exercise HTTP status handling,
pagination, out-of-order responses, exact plain-text display, and localizing
the view without losing active state. Ordered fixtures include timestamp
ties and a final page of exactly 20 entries. Deletion tests cover cancelling
the dialog, keyboard navigation while the operation is pending, late results
when another entry is open, HTTP 204 and 404, and deleting the final entry on
a later page. Save feedback tests distinguish deletion of the saved entry
from deletion of another entry and verify reconciliation after an uncertain
delete. Deferred requests and fake timers cover caller cancellation, request
deadlines without modern AbortSignal helpers, and uncertain write outcomes.
The dashboard tests also check that analysis and history can fail independently.

Run from `frontend/`:

```shell
npm ci
npm run test:run
```

Frontend quality checks are also available from `frontend/`:

```shell
npm run lint
npm run typecheck
npm run build
```

## UI acceptance tests

Robot Framework Browser Library tests cover the dashboard, backend and AI
availability states, example-data population without automatic submission,
multi-source submission and reference display, source addition and removal,
duplicate-ID recovery, and English/Finnish language switching. The
360-pixel scenario checks that long unbroken analysis text wraps and retains
its full content. History scenarios cover analyzing and explicitly saving
research, reopening the saved analysis and original sources, preserving a
draft across views, cancelling and confirming deletion, recovering from a
storage error, and reading history with Ollama unavailable. A held synthetic
DELETE exercises real Chromium keyboard navigation back to the research
draft and verifies that completion preserves focus. The 360-pixel history
scenario checks the list and details in both languages, original content
rendered as plain text, the dialog's bounds and horizontal scroll width, and
keyboard reachability of both confirmation actions. Viewport checks retain
geometry diagnostics for the page and header.

Test suites express user-visible behavior, business resources coordinate
actions, and page resources own selectors and browser interactions. Each
test opens its own browser and context. Before the app loads, a fetch mock
and Playwright route guard block unexpected history traffic. Teardown
reports any blocked requests, including errors caught by the application.
An in-browser sentinel verifies that unexpected relative, absolute, and
`Request` URLs never reach the underlying fetch. A direct XMLHttpRequest
checks the route guard, and the audit survives a page navigation. Browser
history and analysis responses use synthetic in-page mocks. UI CI migrates
a temporary database and starts the loopback API with AI disabled. The isolated Robot API suite
exercises the actual SQLite save, list, retrieve, and delete lifecycle.
In separate manual acceptance, use synthetic input to analyze and save in
the browser, reload and reopen the saved entry from SQLite, and confirm
deletion. Live inference also remains a separate check for grounding,
output quality, and the configured model's context capacity.

The user-reported manual smoke test on 2026-11-24 used `qwen2.5:3b`: an initial
HTTP 503 was handled, a later research request returned HTTP 200, the analysis
was displayed, and English/Finnish switching plus source facts and references
were reviewed. This record does not claim that loading feedback or result
preservation across language changes was manually verified; those behaviors
are covered by automated component tests.

The suite requires the API and Vite frontend server to be running. Setup and
execution commands are documented in the README. Reports and logs are uploaded
as artifacts by the UI acceptance workflow, including after test failures.

## Compose smoke checks

`python3 tests/compose_smoke.py --ci` builds and runs the production images
once per service, using the local build cache when available. It validates
both Compose configurations and starts only the base stack with AI disabled.
It checks native image architecture, container health, restricted service
configuration, loopback-only publication, JavaScript and CSS media types,
proxied health, invalid Host rejection, redirect handling, and unsupported methods. A fresh
SQLite database must reach the bundled Alembic head and reject a second
backend while the lifetime lock is held. The runner explicitly saves a
synthetic record with ordered sources, references, findings, and caller-submitted
provenance. It checks the list summary and full detail against the submitted
values before and after backend recreation, then deletes the record and
confirms its absence.

Both modes use a unique Compose project, an explicit synthetic env file, an
allocated loopback port, and an owner-only temporary bind mount. The runner
ignores inherited Buildx and platform selection. It verifies the local Unix
socket before contacting Docker, requires Docker Engine server 28.0.0 or newer,
and verifies the context's running single-node `docker` builder before passing
that builder and the native platform to Buildx. Compose starts with `--no-build`.
This trusts the local Docker CLI, its plugins and configuration, and the
socket owner. Unix sockets that forward to a remote daemon are unsupported.

The default `python3 tests/compose_smoke.py` adds restart, snapshot rejection
and adoption, failed-migration checks, a second cold build, and the recording
proxy tests for fixed upstream, Host preservation, forwarding headers, and
path boundaries. It compares SHA-256 manifests of the installed application
across cold builds, excluding uv's timestamped cache metadata and the derived
installation RECORD. Image metadata can still differ. The comprehensive run
also checks maximum escaped research fields and a large chunked history save.
The unbounded history-save contract keeps the finite request body limit and
HTTP 413 test deferred.

The comprehensive Desktop override targets a synthetic stub through a
project-scoped name mapping. A delayed response succeeds through Nginx with a
supported deadline and receives a safe backend 504 with a shorter deadline.
The runner checks environment retention on restart, then reconciles with the
base file, verifies disabled metadata and no new stub calls, and reads the
same record through the original frontend.

Both modes check graceful shutdown and use project-scoped cleanup on success,
failure, or a handled interruption. Each Docker command runs in its own POSIX
process group. On timeout or interruption the runner sends SIGTERM, allows a
bounded grace period, then sends SIGKILL to remaining group members and reaps
the Docker CLI. Group termination cannot guarantee cancellation of operations
the Docker Engine has already received. During bounded Compose teardown, the
runner records SIGINT and SIGTERM and reports an interrupted run as unsuccessful
after cleanup. SIGKILL, host failure, or forced hosted-runner termination can
prevent cleanup from completing.

On failure, bounded diagnostics collect status, health checks, and recent
container logs. Cleanup removes the temporary synthetic history, containers
and network. Image tags stay in the local store. Pytest exercises scenario
selection, missing prerequisites, builder and architecture checks, asset and
history assertions, timeouts, optimization, and cleanup with a fake Docker CLI
and real subprocess signals.

Run the existing Browser suite on the same isolated production stack with:

```shell
tests/robot/.venv/bin/python tests/compose_smoke.py --browser-output test-results/compose-ui
```

The suite's history mocks and route audit still apply. Its 16 cases are
the same as in the native run. Count the suite once and report container
lifecycle checks separately. Docker Desktop on Apple Silicon exercises
native Linux ARM64 images. Hosted Linux AMD64 compatibility requires a
passing Actions run. Inference with the actual local Ollama daemon remains
a separate manual check with synthetic input.

## Static checks and CI

Ruff checks backend source and tests:

```shell
uv run --locked ruff check src tests evaluation alembic ../tests/robot/run_api.py
```

GitHub Actions runs Ruff and Pytest, then uses the isolated Robot API runner.
Robot output and HTML reports are uploaded even when the suite fails.

The frontend workflow runs linting, TypeScript checks, component tests, and a
production build. The separate UI acceptance workflow installs Chromium,
starts the local API and frontend servers, runs the Browser suite, and stops
both servers during cleanup.

**Compose Smoke CI** runs the lightweight scenario on a GitHub-hosted Ubuntu
24.04 x64 runner. It runs on pull requests targeting `main`, pushes to
`main`, and manual dispatch. The workflow follows the other CI workflows'
unfiltered path convention so every build input is covered and a required
check can report even for a documentation-only change. Superseded runs on
the same ref are canceled. The job has a 30-minute timeout and reports the
runner architecture, Docker Engine and plugin versions, the active context,
and the selected builder and driver.

Backend, Frontend, and UI Acceptance continue to own their respective
regression suites. Compose Smoke CI focuses on the container runtime, so it
skips the full regression and Browser suites. It runs without a real Ollama
daemon, model downloads, or cloud AI so results do not depend on GPU
availability or model responses.
