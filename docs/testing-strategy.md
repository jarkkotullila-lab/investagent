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
its full content. Test suites
express user-visible behavior, business resources coordinate actions, and
page resources own selectors and browser interactions. Each test opens its
own browser and context; mocked endpoint responses are installed within the
relevant test's browser page. Browser acceptance uses synthetic data and mocked
analysis. Live inference remains a separate check for grounding, output
quality, and the configured model's context capacity.

The user-reported manual smoke test on 2026-11-24 used `qwen2.5:3b`: an initial
HTTP 503 was handled, a later research request returned HTTP 200, the analysis
was displayed, and English/Finnish switching plus source facts and references
were reviewed. This record does not claim that loading feedback or result
preservation across language changes was manually verified; those behaviors
are covered by automated component tests.

The suite requires the API and Vite frontend server to be running. Setup and
execution commands are documented in the README. Reports and logs are uploaded
as artifacts by the UI acceptance workflow, including after test failures.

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
