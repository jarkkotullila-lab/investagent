# ADR-0002: Local Docker Compose and native Ollama

## Status

Accepted

## Context

InvestAgent needs an optional reproducible local runtime while keeping native
Python, Vite, Ollama, and the current CI workflows available. Existing SQLite
records and loopback restrictions are part of the local-first design.

## Decision

Use Compose with two services. The non-root backend runs Python 3.12 and
Uvicorn on the project bridge. Nginx serves Vite's production assets and
proxies requests to the fixed backend service when both the original and
normalized paths are inside `/api/v1/`. It passes the original local Host
header to FastAPI for independent validation and removes untrusted
forwarding headers. Only the frontend binds a host port, on IPv4 loopback.
Both containers have read-only root filesystems and drop Linux capabilities.

Build with pinned multi-platform image digests. The backend runtime
dependency lock and the hash-pinned isolated Hatchling wheel constraints
cover separate environments. Cold-build verification compares installed
package files and checks the resolved build tool versions. The smoke runner
trusts the local CLI configuration and Unix socket, requires the context's
single-node `docker` driver builder, and builds directly with the verified
builder and native platform. [Docker builders](https://docs.docker.com/build/builders/),
[uv build dependency hashes](https://docs.astral.sh/uv/concepts/projects/build/#project-build-dependency-hashes)

Mount a dedicated owner-only directory containing the SQLite database and
its sidecars. Match the backend's numeric UID and GID to the mount. Hold an
exclusive lock for the running backend and run the transactional migration
before serving. An atomic, versioned directory marker records ownership of
an empty directory or an explicitly adopted standalone snapshot. Reject an
unmarked database before SQLite access. Earlier Compose installations and
native data use the same explicit snapshot procedure. Bind mounts retain
the host's data across container and image replacement and depend on host
filesystem and file-sharing behavior. [Docker bind mounts](https://docs.docker.com/engine/storage/bind-mounts/)

Keep AI disabled in the default Compose file. The optional macOS override
activates Desktop mode with a fixed transport destination
`http://host.docker.internal:11434` and a loopback HTTP Host header for native
Ollama. Apply the base Compose file and recreate the backend to disable it.
Native URL validation remains loopback-only. Both modes bypass environment
proxies, reject redirects, validate response shapes, and reject explicit
cloud model reference syntax at configuration time. Verify cloud features
are disabled in the running native daemon before enabling AI. Ollama's
startup log can confirm the setting for that process. The model metadata
endpoint only describes model availability. The trust boundary includes
the local Docker Desktop engine, its host DNS mapping, and the user's
loopback Ollama daemon. [Docker Desktop networking](https://docs.docker.com/desktop/features/networking/networking-how-tos/),
[Ollama Local FAQ](https://docs.ollama.com/faq#how-do-i-disable-ollama-cloud-features)

Desktop generation requests have a total deadline with a 120-second default
and maximum. HTTPX also applies per-phase timeouts. Nginx allows 150 seconds
of upstream read inactivity so the backend can return its timeout error.
Research inputs have parsed field limits. History saves include unbounded
analysis fields, so the proxy retains the existing unlimited byte envelope.
A finite envelope requires a separate application contract decision.

## Consequences

The default stack can run and manage history without loading a model. The
Compose override preserves the native macOS Ollama runtime and avoids needing
GPU passthrough, LAN binding, or host networking. The isolated smoke test
overrides the destination's name mapping within its project to use a
synthetic stub. Checking actual daemon settings and inferring on the local
model remain manual checks. Hosts lacking Desktop routing can run AI
through the native backend.

Project-scoped smoke cleanup shuts down test containers and removes their
network. Test images remain in the local engine. The published port assumes
a trusted local Docker Engine with loopback publication support. Docker Engine
releases before 28 have known limits to that isolation. The application
remains a single-user workspace with plaintext SQLite and trusted local
clients. [Docker port publishing](https://docs.docker.com/engine/network/port-publishing/)
