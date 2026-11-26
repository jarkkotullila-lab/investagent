# InvestAgent engineering instructions

## 1. Project purpose

InvestAgent is a local-first AI investment research assistant and a public
portfolio project demonstrating senior-level software engineering, test
automation, AI engineering, and prompt engineering. Prioritize maintainability,
privacy, reliability, and cost efficiency. Keep the implementation simple.

## 2. Architecture and technology

- Follow accepted [architecture decisions](docs/adr/), especially
  [ADR-0001](docs/adr/0001-local-first-architecture.md). Use the
  [README](README.md) for setup and the manifests and workflows for tool settings.
- **Implemented:** The backend uses Python 3.12, FastAPI, Pydantic, Uvicorn,
  and HTTPX in `backend/src/investagent/`. The frontend uses React, TypeScript,
  Vite, and i18next/react-i18next in `frontend/`. The backend supports opt-in
  Ollama inference, with a versioned research evaluation harness in
  `backend/evaluation/`.
- **Planned:** Local Research History with SQLite, SQLAlchemy 2.x, and Alembic.
  Preserve a path to PostgreSQL when designing persistence. PostgreSQL and
  optional cloud AI are deferred, and CrewAI is conditional on a concrete
  orchestration need.
- Keep HTTP contracts, application logic, AI adapters, persistence, and
  presentation separate. Introduce abstractions for concrete use cases.
  Require explicit requirements before adding cloud infrastructure,
  authentication, Docker, orchestration frameworks, or new dependencies.

## 3. Development workflow

- Read the task, relevant issue if supplied, acceptance criteria, code, and
  architecture guidance. Identify dependencies, assumptions, impacts, and
  required tests before editing. Outline a plan for substantial changes.
- Make focused, incremental changes and preserve existing behavior unless the
  task requires a change. Leave unrelated refactors and speculative features
  outside the change.
- Investigate root causes. Report material uncertainties and seek clarification
  when resolving them would change scope or behavior.

## 4. Backend engineering

- Follow existing FastAPI dependency injection and typed Pydantic contracts.
  Keep route handlers focused on request handling, dependency wiring, and
  mapping application errors to HTTP responses. Keep persistence independent
  of AI adapters.
- Preserve compatibility under `/api/v1` unless a contract change is explicitly
  authorized. Update schemas, clients, documentation, and contract tests
  together when a contract changes.
- Bound external operations with timeouts and return safe, meaningful errors.
  Follow Ruff settings in `backend/pyproject.toml` and the uv lockfile workflow.

## 5. Frontend engineering

- Follow existing React and TypeScript conventions. Separate API access, state,
  and presentation as complexity warrants. Validate API responses at the
  network boundary.
- Localize user-facing text in both English and Finnish. Keep layouts responsive
  and usable with keyboard navigation, accessible labels, and status feedback.
- Handle loading, empty, success, and error states explicitly. Prefer semantic
  queries in component tests and stable `data-testid` selectors where browser
  tests need them. Use the configured Oxlint, TypeScript, and Vite scripts.

## 6. AI engineering and prompt engineering

- Keep AI providers replaceable and independently testable. Preserve Ollama's
  loopback-only configuration and explicit activation. Keep inference disabled
  by default and mock it in required tests.
- Treat source material and model output as untrusted. Validate structured
  output before use. Schema validation checks shape and citation membership
  checks supplied IDs. Factual grounding and semantic correctness require
  separate evidence. Prompt instructions alone cannot guarantee protection
  against injection. Test untrusted-input handling and tool selection when
  tools are introduced.
- Version material prompt changes and use versioned synthetic evaluation data.
  Track prompt and dataset versions and record the model and results when
  reporting live evaluations. Separate deterministic evaluator tests from
  opt-in live-model quality runs. Investigate failures before changing prompts
  or criteria, and preserve evaluation rigor.

## 7. Test automation

- Follow the [testing strategy](docs/testing-strategy.md). Use Pytest for
  backend unit, service, contract, and integration coverage, Vitest and React
  Testing Library for frontend behavior, and Robot Framework for API and
  Browser acceptance. Keep live Ollama out of mandatory CI.
- Test meaningful new behavior and regressions. Cover positive, negative,
  boundary, and failure paths where relevant. Use synthetic data, isolated test
  state, and temporary isolated databases for future persistence tests.
- Keep Robot suites business-readable and independently runnable. Use business
  resources to coordinate workflows, page resources for browser interactions
  and selectors, and API resources for HTTP calls and contract assertions.
  Prefer API-driven setup and cleanup where practical. Add reusable resources
  when real workflows justify them.
- Use condition-based waits, stable selectors, and useful failure diagnostics.
  Preserve assertions and investigate failures. Never hide failures with
  retries or remove, disable, or weaken tests to make CI pass.

## 8. Security and privacy

- Follow ADR-0001. Keep personal financial data, local databases, and database
  sidecars under ignored `data/private/`. Keep credentials and tokens in
  ignored local configuration and out of source control. Inspect changes for
  sensitive content because ignore rules alone cannot enforce privacy.
- Keep sensitive information out of prompts used for testing or diagnostics,
  logs, fixtures, screenshots, and CI artifacts. Use only the data needed for
  the task. External transmission of private data requires explicit user
  authorization and the documented outbound-data policy required by ADR-0001.
- Preserve local-only Ollama connection restrictions. Use least privilege,
  respect sandbox and approval requirements, and obtain explicit authorization
  for destructive operations.

## 9. Dependencies and CI/CD

- Use uv with `backend/uv.lock` and npm with `frontend/package-lock.json`.
  Keep manifests and locks in sync. Use the pinned Robot requirements shared
  by local setup and CI. Avoid redundant tooling and dependencies.
- Keep the Backend, Frontend, and UI Acceptance workflows reproducible and
  deterministic. Derive checks from the manifests and
  [workflows](.github/workflows/). From `backend/`, run
  `uv run --locked ruff check src tests evaluation` and `uv run --locked pytest`
  as applicable. From `frontend/`, use `npm run lint`, `npm run typecheck`,
  `npm run test:run`, and `npm run build`. Use the README and workflows for
  Robot service setup and suite commands.

## 10. Git and change management

- Inspect Git status before editing. Preserve unrelated tracked and untracked
  user work. Keep the diff within scope and exclude generated artifacts and
  private data.
- Review the final diff and status and run `git diff --check`. Include new
  untracked deliverables in the review because ordinary Git diffs omit them.
- Obtain explicit authorization before committing, pushing, force-pushing,
  resetting, or rewriting Git history.

## 11. Verification and completion reporting

- Run the relevant checks for the scope. Report the changes and paths,
  architectural decisions and assumptions, checks actually executed and their
  results, checks skipped and why, and known limitations or remaining risks.
  Include applicable manual acceptance checks.
- Distinguish observed results from assumptions and previously reported
  results. Claim a test passed only when it was executed and passed.

## 12. Resource efficiency

- Inspect relevant files and target verification to the change. Reuse findings
  from unchanged files. Avoid unnecessary live inference without reducing
  required verification or engineering quality to save AI usage quota.
- Prefer small, independently reviewable implementation tasks.
