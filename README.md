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
local SQLite and browse and delete saved entries. Use the native development
commands or run the application with Docker Compose. Authentication and cloud
AI integration remain deferred.

## Run locally with Docker Compose

Use Docker Desktop on macOS, or a local Docker Engine 28 or newer with the
Compose plugin and BuildKit. Use a Docker context on the same machine as the
data directory. The images use multi-platform digests and can build natively
on Apple Silicon. See the [container architecture decision](docs/adr/0002-local-containers.md).
If Docker Desktop is installed and the CLI is missing from your shell
path, its macOS binary is in `/Applications/Docker.app/Contents/Resources/bin`.

From the repository root, prepare a dedicated database directory and match the
backend's UID and GID to the directory owner. Run these commands as your regular
user. The default Compose path is separate from the native SQLite database.

```shell
(umask 077; mkdir -p data/private/compose)
export INVESTAGENT_UID="$(id -u)" INVESTAGENT_GID="$(id -g)"
docker compose config --quiet
docker compose up --build --wait
```

Open `http://127.0.0.1:8080`. Nginx serves the compiled UI and forwards
`/api/v1/` to FastAPI on the project bridge network. The original loopback
Host header reaches FastAPI for validation. Only the frontend publishes a
port, bound to IPv4 loopback. Use the native backend for direct Swagger access
at `http://127.0.0.1:8000/docs`. The usual native Vite and backend ports
5173 and 8000 can coexist with Compose.

| Compose setting | Default | Purpose |
| --- | --- | --- |
| `INVESTAGENT_DATA_DIR` | `./data/private/compose` | Existing owner-only directory mounted by the backend. An absolute dedicated path also works. |
| `INVESTAGENT_UID`, `INVESTAGENT_GID` | `1000`, `1000` | Non-root container identity with access to the bind mount. |
| `INVESTAGENT_HTTP_PORT` | `8080` | Frontend port on `127.0.0.1`. Set a different port, such as 8081, if it is in use. |

Set overrides in the shell or copy [the example](.env.example) to `.env`
and edit the values. Keep using the same mount and identity when running
Compose commands. Base Compose starts with AI disabled. The optional
Ollama override below adds a model and inference timeout setting.

```shell
docker compose ps
curl --fail http://127.0.0.1:8080/api/v1/health
docker compose logs -f backend frontend
docker compose restart backend
docker compose up --build --wait
docker compose down
```

`down` stops the services and removes their containers and network. SQLite
stays in the mounted host directory across restarts, container replacement,
and rebuilds. The backend holds an exclusive lock on the directory for its
lifetime. It runs the existing transactional Alembic upgrade before starting
Uvicorn, and exits with a startup error if it cannot migrate. The frontend
waits for a healthy backend and its health check exercises both the static
site and the proxy.

### Compose storage and troubleshooting

Use a dedicated local directory owned by the backend UID with mode `0700`.
On first start, the backend acquires `.investagent.lock` and initializes an
empty directory with the versioned `.investagent-compose-v1` marker. The
lock stays held through the Uvicorn process lifetime. The lock and newly
created database use mode `0600`. Keep the marker and lock in place across
restarts. An interrupted first start can resume in the same directory.
Startup checks existing file types, modes and ownership without changing them.

An unmarked directory containing an existing database is rejected before
migration. This also applies to databases created by the initial Issue #011
implementation. To move one of those databases or a native database, stop its
clients and keep the original as a backup. Use SQLite's backup command to
include any committed content in the WAL. Create a fresh directory, place
only the standalone `investagent.sqlite3` snapshot there, and explicitly
adopt it. Substitute the earlier Compose database for the source path when
moving that database.

```shell
(
  set -e
  umask 077
  mkdir -m 700 data/private/compose-adopt
  sqlite3 -readonly data/private/investagent.sqlite3 \
    ".backup 'data/private/compose-adopt/investagent.sqlite3'"
  export INVESTAGENT_DATA_DIR=./data/private/compose-adopt
  export INVESTAGENT_UID="$(id -u)" INVESTAGENT_GID="$(id -g)"
  docker compose -f compose.yaml build backend
  docker compose -f compose.yaml run --rm --no-deps backend adopt-snapshot
  docker compose -f compose.yaml up -d --build --wait
)
```

Adoption checks the snapshot read-only under the same lock, requires a known
InvestAgent schema revision, and records the marker. Keep exporting the
same UID, GID and adopted directory for future commands, or set them in
`.env`. Normal startup runs migrations. Verify the copied history before
retiring the original. Keep native and Compose clients on separate database
copies. SQLite files, sidecars and backups contain plaintext research. Keep
them private.

If startup reports a mount error, check the ownership, modes and configured
UID/GID. With Docker Desktop, check that the directory is shared. On Linux
with rootless Engine or user namespace remapping, use an identity mapped to
the mount owner and a local filesystem with SQLite and file-locking support.

### Native Ollama privacy settings

Before enabling either provider mode, choose an already installed local model
and verify the Ollama daemon listening on loopback. A new CLI-managed server
can be started with the environment set on that process.

```shell
OLLAMA_HOST=127.0.0.1:11434 OLLAMA_NO_CLOUD=1 ollama serve
```

If the macOS Ollama app already owns port 11434, reuse it only after verifying
its current settings. To configure that app, add `"disable_ollama_cloud": true`
to its `~/.ollama/server.json` while preserving other settings, then quit and
relaunch Ollama. The macOS app also supports setting `OLLAMA_NO_CLOUD=1` via
`launchctl setenv OLLAMA_NO_CLOUD 1` before relaunch. A shell export affects
processes started from that shell. Existing daemons keep their startup
environment, and simply running another `ollama serve` cannot replace the
listener already on the port.

On macOS, use `lsof -nP -iTCP:11434 -sTCP:LISTEN` to identify the process and
confirm it is bound to loopback. Check that the **current daemon's startup**
in `~/.ollama/logs/server.log` records `Ollama cloud disabled: true`. For a
terminal-managed daemon, inspect its startup output. Leave InvestAgent AI
disabled if you cannot confirm the daemon setting. InvestAgent rejects
`:cloud` source suffixes and legacy `:<tag>-cloud` model tags before
generation. A model alias can obscure its origin. A local URL, the model
name, and a `model_available` status are insufficient evidence of local
inference. The running daemon's cloud-disabled configuration is the privacy
control. [Ollama Local FAQ](https://docs.ollama.com/faq#how-do-i-disable-ollama-cloud-features),
[Ollama model reference parser](https://github.com/ollama/ollama/blob/main/internal/modelref/modelref.go)

### Optional native Ollama with Docker Desktop on macOS

After verifying the native daemon, add the override using the same project,
data directory, UID/GID and port as the base stack.

```shell
export INVESTAGENT_OLLAMA_MODEL=qwen2.5:3b
docker compose -f compose.yaml -f compose.ollama.yaml up -d --build --wait
curl --fail "http://$(docker compose -f compose.yaml port frontend 8080)/api/v1/ai/status"
```

The override uses `ollama-docker-desktop` and the fixed endpoint
`http://host.docker.internal:11434`. It keeps the Ollama HTTP Host on
loopback and disables redirects and environment proxies. The native
`INVESTAGENT_OLLAMA_BASE_URL` override is available only in the native
provider. The Desktop path needs no LAN bind or host networking.
[Docker Desktop host networking reference](https://docs.docker.com/desktop/features/networking/networking-how-tos/)

In Desktop mode, `INVESTAGENT_OLLAMA_TIMEOUT` must be between 0.1 and 120
seconds, inclusive. The default is 120 seconds. FastAPI applies that value
as a total deadline for the Ollama exchange, in addition to HTTPX's
per-phase timeouts. Its safe HTTP 504 can reach the browser before Nginx's
150-second upstream read **inactivity** timeout. Nginx allows 3 seconds
for the upstream connection, and the analysis UI waits for the response
without its own timer or retries. Native inference retains its existing
positive configurable HTTPX phase timeouts.

To disable AI, reconcile with the base file and replace the backend. A
Compose restart reuses the old container environment. Keep the same
project name, bind source and identity when running these commands.

```shell
docker compose -f compose.yaml up -d --wait --wait-timeout 60 --no-build --force-recreate backend
curl --fail "http://$(docker compose -f compose.yaml port frontend 8080)/api/v1/ai/status"
```

The response should be `{"status":"disabled","model":null}`. The base
file sets `INVESTAGENT_AI_PROVIDER=disabled` literally, so shell or
`.env` values for AI cannot reactivate it. The frontend keeps the same
port and re-resolves the backend after replacement. History stays in the
mounted directory.

The Compose regression uses a synthetic stub. Actual inference through an
installed daemon is a separate manual check with synthetic input.

### Container build inputs and request sizes

The backend image uses the pinned Python and uv images. `backend/uv.lock`
fixes production runtime dependencies; `backend/build-constraints.txt` pins
the isolated Hatchling build tools and transitive wheel hashes. The Dockerfile
requires those hashes when building the wheel, then installs it without
resolving runtime dependencies again. Native development still uses
`uv sync --locked`. The frontend uses the pinned Node and Nginx images and
`npm ci` with its npm lockfile. [uv build dependency hashes](https://docs.astral.sh/uv/concepts/projects/build/#project-build-dependency-hashes)

The proxy accepts streamed API request bodies without a byte cap. Research
field limits still apply. The 26,200 permitted request-field code points can
take up to 314,400 bytes when encoded as JSON surrogate pairs, before
structure and formatting. History saves include those fields and analysis
strings and lists of unrestricted length. A finite proxy limit would reject
some currently valid saves. Define a history payload budget and its
compatibility policy before introducing a limit and HTTP 413 at the proxy.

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

Install a local Ollama model and verify that the running daemon has cloud
features disabled as described under [Native Ollama privacy settings](#native-ollama-privacy-settings).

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
request and HTTP 422 for invalid input. To return to disabled in native mode,
restart the backend with `INVESTAGENT_AI_PROVIDER=disabled` and check its AI
status endpoint. History remains available in that mode.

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

## Isolated Compose acceptance

Run either command from the repository root with Python 3.12, Docker Engine
28.0.0 or newer, and a trusted local Unix-socket Docker context with its
running single-node `docker` builder.

```shell
python3 tests/compose_smoke.py --ci
python3 tests/compose_smoke.py
```

The first command runs the same scenario as **Compose Smoke CI**. It builds
each image once with the local cache available, checks the base stack with AI
disabled, and verifies that a synthetic SQLite record survives backend
recreation. The second runs the comprehensive suite, including a second cold
build, snapshot adoption, and the synthetic Desktop Ollama transition.

Both use native images, an allocated loopback port, explicit Compose files
and environment, and a unique project with temporary synthetic data.
Cleanup removes that project's containers, network, and temporary data.
Project-tagged images stay in the local image store. Coverage and workflow
triggers are described in the [testing strategy](docs/testing-strategy.md#compose-smoke-checks).

To run the existing Browser suite against that same isolated stack, install
its dependencies and Chromium as described below. Then run the suite.

```shell
tests/robot/.venv/bin/python tests/compose_smoke.py --browser-output test-results/compose-ui
```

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
