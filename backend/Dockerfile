FROM python:3.12.15-slim-bookworm@sha256:6a0e06f5ba0b373d051aabd3fffb9b873f27f9a2a3a14bcbe37dee6f0e3bbc70 AS python

FROM python AS build
COPY --from=ghcr.io/astral-sh/uv:0.13.8@sha256:5cc1805e2426484abca4ad46ea783bab281fdb225fd82d8ce6d66a81254bac85 /uv /usr/local/bin/uv
ENV UV_PYTHON_DOWNLOADS=never UV_LINK_MODE=copy UV_NO_CACHE=1
WORKDIR /app

COPY pyproject.toml uv.lock ./
RUN uv sync --locked --no-dev --no-install-project --no-build
COPY build-constraints.txt ./
COPY src/ src/
RUN uv build --wheel --verbose --build-constraints build-constraints.txt --require-build-hashes \
    && uv pip install --python .venv/bin/python --no-deps dist/*.whl

FROM python
ENV PATH="/app/.venv/bin:$PATH" \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    INVESTAGENT_DATABASE_PATH=/var/lib/investagent/investagent.sqlite3
WORKDIR /app

COPY --from=build /app/.venv .venv/
COPY alembic.ini container_start.py ./
COPY alembic/ alembic/

USER 1000:1000
EXPOSE 8000
ENTRYPOINT ["python", "container_start.py"]
