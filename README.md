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
availability, supports English and Finnish, and provides a single-source
research form with synthetic example data. Local Ollama research is opt-in and
disabled by default. Database access, authentication, and cloud AI
integrations are not implemented. No Docker setup or cloud infrastructure is
required.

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

The single-source form shows localized feedback for blank and over-limit
fields and sends the original field values. The API enforces the limits for
every client.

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

The API and Robot tests run without Ollama. The disabled-provider acceptance
suite expects HTTP 501 for a valid request and HTTP 422 for invalid input.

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
The development server requires the backend only to report its live status
and AI availability. The research form includes a localized example-fill
button; replacing any non-empty form data requires confirmation, and the
button never submits automatically.

## Robot Framework API acceptance test

Start the API in a separate terminal first. From the repository root, run:

```shell
uv run --no-project --python 3.12 \
  --with-requirements tests/robot/requirements.txt robot \
  --variable API_BASE_URL:http://127.0.0.1:8000 \
  tests/robot/suites/api/health.robot
```

`API_BASE_URL` defaults to `http://127.0.0.1:8000` and can be overridden with
Robot's `--variable` option. Robot Framework writes `output.xml`, `log.html`,
and `report.html` in the current directory.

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
browser contexts and mock the health endpoint as unavailable for the offline
scenario.

## Planned development phases

1. **Local research workflow:** implement a useful end-to-end research flow
   using local data and Ollama, with versioned prompts and deterministic AI
   tests.
2. **Data management:** add local SQLite persistence and migrations, keeping
   database access compatible with a future PostgreSQL migration.
3. **Acceptance testing and usability:** extend the layered Robot Framework
   suites as workflows are introduced and continue improving translated UI.
4. **Reassess future needs:** consider cloud providers, authentication, or
   commercial features only when actual requirements justify them.

The Robot Framework layers are a design convention, not a reason to create
unused resource abstractions before there are workflows to test.
