# InvestAgent

InvestAgent is a local-first AI investment research assistant for exploring
financial information while keeping personal data under the user's control.
It is also a public portfolio project focused on maintainable engineering and
reliable AI quality practices.

## Technology stack

- **Backend:** Python 3.12, FastAPI, Uvicorn, SQLAlchemy 2.x, Alembic
- **Frontend:** React, TypeScript, Vite, `react-i18next`
- **Database:** SQLite initially; PostgreSQL is a future migration option
- **AI:** Ollama for local inference by default; optional cloud LLM providers
  only after explicit configuration; CrewAI may be used for orchestration
  when agent workflows justify it
- **Testing:** Pytest for backend unit/integration tests; Robot Framework as
  the primary acceptance test framework

## Architecture principles

- Keep development local-first and minimize operational costs.
- Keep personal financial data local and out of version control; use only
  synthetic data in tests and examples.
- Keep business logic independent of web, database, and AI provider details.
- Add abstractions only when a real use case requires them.
- Keep provider integrations interchangeable without requiring cloud services.
- Use SQLite first while keeping database access compatible with a future
  PostgreSQL migration.
- Use deterministic tests for AI behavior; do not make test results depend on
  live model calls.

See [ADR-0001](docs/adr/0001-local-first-architecture.md) for the architecture
decision and local-data/cloud-privacy conventions.

## Current implementation status

The backend is an installable FastAPI package with `GET /api/v1/health`,
`GET /api/v1/ai/status`, Pytest coverage, Ruff checks, and Robot Framework API
acceptance tests. The React dashboard displays backend and local AI
availability, supports English and Finnish, and provides a multi-source
research form with synthetic example data. Local Ollama research is opt-in and
disabled by default. The dashboard can explicitly save completed research to
local SQLite and browse and delete saved entries. Authentication and cloud AI
integration remain deferred.

## Backend development

Use Python 3.12 and [uv](https://docs.astral.sh/uv/). From the repository root,
install the locked backend dependencies:

```shell
uv sync --locked --project backend
```

From the `backend/` directory, start the API:

```shell
uv run --locked uvicorn investagent.main:app --reload
```

The API listens on `http://127.0.0.1:8000`; its health endpoint is
`http://127.0.0.1:8000/api/v1/health`.

The API accepts the HTTP hosts `localhost`, `127.0.0.1`, and `[::1]`, with
optional ports. Other hosts receive HTTP 400. To use `[::1]`, bind Uvicorn
to `::1` on a system with IPv6 loopback support. Keep the listener on loopback.
Host validation is defense in depth. The API has no authentication and assumes
trusted local clients. Host validation does not cover every browser-origin
attack.

### Research API contract

`POST /api/v1/research/analyze` accepts `company_name` and a `sources`
list of objects with `source_id` and `text` strings. Each string must contain
a non-whitespace character. The API checks the original company name's length
before trimming leading and trailing whitespace. The normalized name is sent
to the provider. Source IDs must be unique and are compared exactly. Source
IDs and source text retain their original whitespace.

| Input | Maximum |
| --- | ---: |
| Company name before trimming | 200 characters |
| Source ID | 200 characters |
| Sources | 10, with at least 1 required |
| Individual source text | 12,000 characters |
| Combined source text | 24,000 characters |

The limits are defined in the backend research schemas. They count Unicode
code points and apply before AI invocation. Empty source lists, blank values,
and over-limit input are rejected with HTTP 422, including when AI is disabled.
The `detail` array reports each error's location (`loc`), type (`type`), and
safe message (`msg`). It excludes submitted input, raw request bodies, and
internal exception context.
Source material is preserved in full for accepted requests. These application
limits apply to parsed fields. The model's context-window capacity depends on
the model, tokenizer, and prompt overhead.

The research form starts with one source. Enter a company name and a source ID
and text for each source. Use **Add source** and the numbered **Remove source**
controls to keep between one and ten sources. The form shows each source's
text length and the combined character count. Source ID comparison is
case-sensitive and includes surrounding whitespace. Localized field feedback
identifies blank fields, length violations, and duplicate IDs before an
analysis request is sent. The API enforces these rules for every client.
An invalid submission focuses the first field with an error or the
combined-length message when only the total is too high. The form rejects
malformed Unicode without changing the draft.

The form sends the company name as entered so the API can apply its length
check and normalization. It sends source IDs and texts in their displayed
order, preserving the field values. During analysis the form is locked.
Editing a completed draft clears its displayed analysis. Analysis does not
automatically save research to history.

The successful response contains `company_name` and `summary` strings, plus
`opportunities`, `risks`, and `source_references` string lists. The company
name must match the normalized request name exactly, and the API validates
the provider's output as returned. Responses with unexpected
fields, missing or incorrectly typed required fields, empty source references,
or unknown source IDs return HTTP 502. These checks validate structure, company
identity, and whether cited IDs were supplied. Factual grounding and semantic
correctness require separate evidence, and prompt instructions provide only
partial protection against prompt injection.

Valid requests return HTTP 501 when AI is disabled (the default). When
explicitly enabled, analysis uses the configured local Ollama provider.

### Initialize research history

After installing the locked dependencies, run from `backend/`:

```shell
uv run --locked alembic upgrade head
```

Run this command again after pulling new migrations. Alembic creates the
database directory and schema and tracks which revisions have been applied.
Online SQLite upgrades commit schema changes and the Alembic revision
together. A failure before commit rolls back both, although an empty database
file and its directory can remain. Re-running the upgrade after correcting
the cause is safe. A database left partially migrated by an older,
non-transactional run requires separate diagnosis and recovery.
The API uses the same database configuration. Its default is
`data/private/investagent.sqlite3` under the repository root.
`INVESTAGENT_DATABASE_PATH` sets an alternate path, with relative paths
resolved from the repository root regardless of the working directory.
Use the same value for Alembic and the API. An absolute path can point into a
local mounted persistent directory. SQLite 3.35 or later is required.

History endpoints return HTTP 503 with a generic message if storage cannot
complete the operation, such as when the database is missing, uninitialized,
unwritable for a write, or busy past the short SQLite lock timeout. Use the
migration command before using history. Analysis and AI status remain
available independently of database initialization.

### Research history API

History saves only on an explicit POST. Successful analysis leaves history
untouched, and a save uses the submitted analysis without invoking AI.
Repeated saves create separate entries with distinct UUIDs.

| Method and path | Behavior |
| --- | --- |
| `POST /api/v1/research/history` | HTTP 201 with the complete saved entry. Supply `request` and `analysis` objects. |
| `GET /api/v1/research/history?limit=20&offset=0` | HTTP 200 with `items`, `limit`, and `offset`. Summaries appear newest first, with UUID descending as the tie-breaker. |
| `GET /api/v1/research/history/{id}` | HTTP 200 with the complete entry, or HTTP 404 for an unknown UUID. |
| `DELETE /api/v1/research/history/{id}` | HTTP 204 with an empty body, or HTTP 404 for an unknown UUID. |

`limit` defaults to 20 and accepts 1–100. `offset` defaults to 0 and accepts
0–2,147,483,647. Pages are ordered consistently for a fixed set of entries.
Adding or deleting entries between offset-based requests can shift pages.

Summaries contain `id`, `created_at` (an ISO 8601 UTC timestamp),
`company_name`, and `submitted_provenance`. Full entries also contain
`sources` and `analysis`. The save contract applies the same research request
limits and structured analysis schema as the analysis endpoint. The analysis
company name must match the normalized request name exactly, and at least one
reference is required. Each cited source ID must exactly match a supplied ID.
Inconsistent saves, malformed IDs, and invalid pagination return HTTP 422
with the same safe error detail format.

Optional `submitted_provenance` may include `provider`, `model`, and
`prompt_version` (up to 200 characters each). Missing values remain null.
These are caller-supplied claims. A saved record provides no proof of model
origin or factual grounding. The server verifies request and analysis
structure, company identity, and citation membership.

```shell
curl --fail-with-body --silent --show-error \
  -X POST http://127.0.0.1:8000/api/v1/research/history \
  -H 'Content-Type: application/json' \
  --data '{
    "request": {
      "company_name": " Example Corporation ",
      "sources": [{"source_id": "sample-1", "text": "Synthetic source text."}]
    },
    "analysis": {
      "company_name": "Example Corporation",
      "summary": "Synthetic analysis.",
      "opportunities": [],
      "risks": [],
      "source_references": ["sample-1"]
    }
  }'

curl --fail-with-body --silent --show-error \
  'http://127.0.0.1:8000/api/v1/research/history?limit=20&offset=0'

# Substitute the id from the save response.
entry_id='<saved-id>'
curl --fail-with-body --silent --show-error \
  "http://127.0.0.1:8000/api/v1/research/history/$entry_id"
curl --fail-with-body --silent --show-error -X DELETE \
  "http://127.0.0.1:8000/api/v1/research/history/$entry_id"
```

The database stores original source IDs and text and the structured analysis
in JSON columns. These values are written atomically with the entry UUID,
normalized company name, UTC creation time, and optional caller metadata.
SQLAlchemy uses portable UUID, datetime, and JSON types. SQLite is the
configured backend.

Keep the API on loopback and protect the database directory, sidecar files,
and backups with local access controls. On macOS and Linux, migrations create
missing directories with owner-only access (`0700`) and create the database
file with owner-only read/write permissions (`0600`) before SQLite opens it.
SQLite uses the database file's permissions for its journal and WAL files.
Existing modes are preserved.

For an existing directory, mounted storage, or database, stop the API and
other database clients first. From the repository root, use the actual paths
if you configured an alternate location:

```shell
(
  umask 077
  mkdir -p data/private
)
chmod 700 data/private
# For an existing database, restrict access to the database and any sidecars.
for file in data/private/investagent.sqlite3 \
            data/private/investagent.sqlite3-journal \
            data/private/investagent.sqlite3-wal \
            data/private/investagent.sqlite3-shm; do
  if [ -f "$file" ]; then chmod 600 "$file"; fi
done
```

Mounted storage must enforce the modes and allow access to the user running
the API and migrations. On non-POSIX platforms, configure equivalent access
using platform controls, such as Windows ACLs. The database is plaintext.
The default directory and SQLite file patterns are Git-ignored. Keep
alternate database paths out of Git and CI artifacts. API deletion removes
the logical entry. SQLite storage, sidecars, or backups may retain recoverable
copies.

### Optional local Ollama smoke test

The dashboard's AI status is separate from backend health. `GET
/api/v1/ai/status` reports `disabled`, `ollama_unavailable`,
`model_unavailable`, or `model_available`. When enabled, it checks Ollama's
local model metadata endpoint without running inference or loading a model.

Install Ollama and download a model yourself; InvestAgent will not install,
download, or start it. For example, run `ollama pull qwen2.5:3b` manually,
then start the local Ollama server with `ollama serve`.

In another terminal, from `backend/`, enable the provider and start the API:

```shell
export INVESTAGENT_AI_PROVIDER=ollama
# Optional overrides (timeout is in seconds; the default is 120).
export INVESTAGENT_OLLAMA_BASE_URL=http://127.0.0.1:11434
export INVESTAGENT_OLLAMA_MODEL=qwen2.5:3b
export INVESTAGENT_OLLAMA_TIMEOUT=120
uv run --locked uvicorn investagent.main:app --reload
```

The base URL must use `localhost` or a loopback IP; remote/cloud endpoints are
rejected. From a separate terminal, submit synthetic input:

```shell
curl --fail-with-body --silent --show-error \
  -X POST http://127.0.0.1:8000/api/v1/research/analyze \
  -H 'Content-Type: application/json' \
  --data '{"company_name":"Example Corporation","sources":[{"source_id":"smoke-1","text":"Synthetic source content for API smoke testing."}]}'
```

The disabled-provider API acceptance suite expects HTTP 501 for a valid analysis
request and HTTP 422 for invalid input. History remains available in that mode.

### Research evaluation

The versioned `backend/evaluation/datasets/research_v1.json` dataset contains
synthetic company examples. Deterministic evaluator tests check schema,
references, and configured keyword presence/absence; keyword matching is only
a proxy and does not establish semantic groundedness or prove that a model
cannot hallucinate. Percentage keywords accept equivalent numeric forms such
as `10 percent`, `10%`, and `10 %`, with numeric boundaries to avoid matching
different values or percentage points. This normalization checks wording only;
it does not establish semantic equivalence or factual correctness. The pytest
suite tests the evaluator itself and does not produce model scores.

Run the deterministic evaluation tests from `backend/`:

```shell
uv run --locked pytest tests/test_evaluation.py
```

For a live score, start Ollama manually as described above, set
`INVESTAGENT_AI_PROVIDER=ollama`, and run this from `backend/`:

```shell
uv run --locked python -m evaluation.runner
```

The runner labels scores as live Ollama results and exits nonzero if any
evaluated case fails. If AI is disabled or Ollama is unavailable, it reports
that the live evaluation was skipped and produces no score.

To print each evaluated response to the terminal for diagnosis, opt in with:

```shell
uv run --locked python -m evaluation.runner --show-response
```

By default, responses are not printed or saved. Use `--show-response` only
with synthetic, non-sensitive evaluation data; the option prints validated
analysis responses but does not print prompts or save files.

Run backend tests and lint checks from `backend/`:

```shell
uv run --locked pytest
uv run --locked ruff check src tests evaluation
```

## Frontend development

Install the locked frontend dependencies from `frontend/`:

```shell
npm ci
```

In one terminal, start the backend using the instructions above. In another
terminal, start the Vite development server from `frontend/`:

```shell
npm run dev
```

Open `http://127.0.0.1:5173`. Vite forwards `/api` requests to the local
backend at `http://127.0.0.1:8000`. The dashboard remains available if the
backend is stopped and reports the connection as offline.

Run frontend checks from `frontend/`:

```shell
npm run test:run
npm run lint
npm run typecheck
npm run build
```

Component tests mock network requests and do not require a running backend.
The development server uses the backend for status, analysis, and history.
**Fill with example data** loads a synthetic annual report and strategy
update. The form asks for confirmation before replacing any entered data.
Switching between English and Finnish preserves the draft and displayed
analysis.

### Using research history

1. In **Research**, enter the company and sources and select **Analyze
   research**. When the result is ready, select **Save research** to save the
   submitted sources in their original order with their exact IDs and text,
   along with the associated analysis. The UI omits optional provenance from
   its save request. Editing the draft clears the result and its save action.
2. Open **History** to browse server-ordered pages of up to 20 entries. Use
   **Previous page**, **Next page**, and **Refresh history**. Open an entry to
   read the analysis, references, original sources, and any unverified
   caller-supplied provenance. Dates display in UTC using the selected
   language. **Back to history** returns to the current page.
3. From an open entry, select **Delete saved research** and confirm the named
   entry, or select **Cancel** to keep it. Confirmation closes the dialog
   and the workspace shows the deletion in progress. You can continue
   research or open another entry while it runs. The list reloads after
   confirmed deletion and moves to an earlier page if needed. If the
   outcome is uncertain, use **Check entry again** before retrying.

Migrate the local database before using history. History works with local AI
disabled or Ollama unavailable. Saving, browsing, and deleting use the local
history API independently of inference. Switching views keeps the active
research draft and result in memory. The UI leaves browser storage untouched.

The local database contains plaintext source material and analysis. Deleting
an entry removes it from the history list. Recoverable copies can remain in
SQLite, its sidecar files, or backups. Once a save is confirmed, the UI
disables the save action for that completed result. If that entry is later
confirmed absent, the result reports its removal and the save action stays
disabled. If the save response is lost or invalid, check **History** for the
entry before generating and saving the research again.
The UI leaves an uncertain save locked for that result. Repeated POSTs from
another session or client, or separately completed analyses, can create
duplicates because each accepted POST creates a new entry. Offset-based pages
can shift after concurrent changes, and **Next page** after a full final
page can show an empty page because the API returns no total count.

## Robot Framework API acceptance test

On macOS or Linux, install the locked backend dependencies and run from the
repository root:

```shell
uv run --no-project --python 3.12 \
  --with-requirements tests/robot/requirements.txt \
  python tests/robot/run_api.py
```

The runner migrates a fresh temporary database, binds its own loopback socket,
starts the API with AI disabled, and checks health, AI status, and empty
history before Robot starts. It closes the parent's socket copy after launch,
limits API request waits to five seconds and the Robot run to 120 seconds,
and reports unexpected API exit. It cleans up child processes and the
temporary database on completion, failure, or normal interruption. It writes
only Robot reports to `test-results/api` by default. Use `--suite History`
to run the history suite alone or `--outputdir` to change the report location.

## Robot Framework UI acceptance tests

The UI suite requires both the backend and frontend development server. From
the repository root on macOS or Linux, install the Robot dependencies and
Chromium once:

```shell
uv venv tests/robot/.venv --python 3.12
uv pip install --python tests/robot/.venv/bin/python \
  -r tests/robot/requirements.txt \
  -r tests/robot/requirements-ui.txt
tests/robot/.venv/bin/rfbrowser init chromium
```

The Robot requirements files pin direct dependencies and are shared by local
setup and CI. Transitive Python dependencies are not lockfile-pinned and can
vary within their upstream constraints; Browser Library's Node wrapper uses
the lockfile shipped with its pinned package.

With the backend and frontend running in separate terminals, run the suite:

```shell
tests/robot/.venv/bin/robot \
  --outputdir test-results/ui \
  --variable FRONTEND_BASE_URL:http://127.0.0.1:5173 \
  tests/robot/suites/ui
```

`FRONTEND_BASE_URL` defaults to `http://127.0.0.1:5173`. UI tests use isolated
browser contexts, mock the health endpoint as unavailable for the offline
scenario, and mock the analysis endpoint for multi-source submission and
validation recovery. Each Browser context installs its history guard before
loading the app. History scenarios enable synthetic history responses, and
unexpected history requests fail the test. The separate Robot API suite
verifies real SQLite persistence in a temporary database. For local Browser
acceptance, set `INVESTAGENT_DATABASE_PATH` to an absolute path in a temporary
directory and set `INVESTAGENT_AI_PROVIDER=disabled` before migrating or
starting the API. The UI acceptance workflow uses the same isolation.

## Planned development phases

1. **Local research workflow:** implement a useful end-to-end research flow
   using local data and Ollama, with versioned prompts and deterministic AI
   tests.
2. **Data management:** build on the local SQLite history API and migrations,
   keeping database access compatible with a future PostgreSQL migration.
3. **Acceptance testing and usability:** extend the layered Robot Framework
   suites as workflows are introduced and continue improving translated UI.
4. **Reassess future needs:** consider cloud providers, authentication, or
   commercial features only when actual requirements justify them.

The Robot Framework layers are a design convention, not a reason to create
unused resource abstractions before there are workflows to test.
