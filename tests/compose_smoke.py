"""Verify the Compose stack and local build boundary with synthetic data."""

import argparse
import json
import os
import re
import shlex
import signal
import sqlite3
import stat
import subprocess
import sys
import time
from contextlib import closing, contextmanager
from http.client import HTTPConnection
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

from compose_smoke_stub import ANALYSIS, HISTORY_SUBMISSION, RESEARCH, TAG

ROOT = Path(__file__).resolve().parents[1]
HISTORY = "/api/v1/research/history"
ANALYZE = "/api/v1/research/analyze"
AI_STATUS = "/api/v1/ai/status"
HEALTH = "/api/v1/health"
BASE = ROOT / "compose.yaml"
DESKTOP = ROOT / "compose.ollama.yaml"
BUILD_TIMEOUT = 600
COMMAND_TIMEOUT = 20
SIGNAL_POLL_INTERVAL = 0.1
TERMINATION_GRACE = 0.5
REAP_TIMEOUT = 2
MIN_ENGINE_VERSION = (28, 0, 0)
ENGINE_REQUIREMENT = "The smoke check requires Docker Engine server version 28.0.0 or newer."
# JavaScript MIME types recognized by browsers (WHATWG MIME Sniffing).
JAVASCRIPT_TYPES = {
    "application/ecmascript",
    "application/javascript",
    "application/x-ecmascript",
    "application/x-javascript",
    "text/ecmascript",
    "text/javascript",
    *(f"text/javascript1.{minor}" for minor in range(6)),
    "text/jscript",
    "text/livescript",
    "text/x-ecmascript",
    "text/x-javascript",
}


def require(condition: bool, message: str) -> None:
    if not condition:
        raise RuntimeError(message)


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


HTTP = build_opener(ProxyHandler({}), NoRedirect())


def exchange(
    origin: str,
    path: str,
    *,
    status: int = 200,
    method: str = "GET",
    payload: dict | None = None,
    headers: dict | None = None,
) -> tuple[bytes, dict]:
    headers = dict(headers or {})
    if payload is not None:
        headers["Content-Type"] = "application/json"
    req = Request(
        origin + path,
        headers=headers,
        data=json.dumps(payload).encode() if payload is not None else None,
        method=method,
    )
    try:
        response = HTTP.open(req, timeout=5)
    except HTTPError as error:
        response = error
    with response:
        require(
            response.status == status,
            f"{method} {path}: expected {status}, got {response.status}",
        )
        return response.read(), {
            key.lower(): value for key, value in response.headers.items()
        }


def request(origin: str, path: str, **kwargs) -> bytes:
    return exchange(origin, path, **kwargs)[0]


def wait_for_proxy(origin: str) -> None:
    # Nginx can still hold the old backend's DNS address after backend recreation.
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        try:
            with HTTP.open(origin + HEALTH, timeout=2) as response:
                health = json.load(response)
            require(
                health["status"] == "ok" and health["service"] == "investagent-api",
                "Unexpected proxy health response.",
            )
            return
        except HTTPError as error:
            if error.code not in {502, 503, 504}:
                raise
        except (URLError, TimeoutError):
            pass
        time.sleep(0.2)
    raise RuntimeError("The frontend proxy did not reconnect to the isolated backend.")


def isolated_environment() -> dict[str, str]:
    ignored = {
        "DOCKER_HOST",
        "DOCKER_CONTEXT",
        "DOCKER_DEFAULT_PLATFORM",
        "DOCKER_BUILDKIT",
        "DOCKER_TLS",
        "DOCKER_TLS_VERIFY",
        "DOCKER_CERT_PATH",
        "DOCKER_API_VERSION",
        "BUILDPLATFORM",
        "TARGETPLATFORM",
        "TARGETOS",
        "TARGETARCH",
        "TARGETVARIANT",
        "ROBOT_OPTIONS",
        "REBOT_OPTIONS",
    }
    return {
        key: value
        for key, value in os.environ.items()
        if key not in ignored
        and not key.startswith(
            ("COMPOSE_", "INVESTAGENT_", "BUILDX_", "BUILDKIT_", "BAKE_")
        )
    }


class Interrupts:
    def __init__(self):
        self.requested = False
        self.cleaning_up = False

    def handle(self, _signum: int, _frame: object) -> None:
        # Record signals without throwing into process creation or teardown.
        self.requested = True

    def check(self) -> None:
        if self.requested and not self.cleaning_up:
            raise KeyboardInterrupt

    @contextmanager
    def during_cleanup(self):
        self.cleaning_up = True
        try:
            yield
        finally:
            self.cleaning_up = False


def signal_process_group(group: int, signum: int) -> bool:
    try:
        os.killpg(group, signum)
    except ProcessLookupError:
        return False
    return True


def stop_command(process: subprocess.Popen) -> None:
    # Keep the group leader unreaped until after the final signal. Its PID
    # identifies our session and cannot be reused during termination.
    if signal_process_group(process.pid, signal.SIGTERM):
        time.sleep(TERMINATION_GRACE)
        signal_process_group(process.pid, signal.SIGKILL)
    # Waiting for the child directly is independent of inherited output pipes.
    process.wait(timeout=REAP_TIMEOUT)


def run_command(
    command: list[str], *,
    env: dict[str, str], capture: bool, timeout: float, interrupts: Interrupts,
) -> subprocess.CompletedProcess:
    interrupts.check()
    pipe = subprocess.PIPE if capture else None
    process = subprocess.Popen(
        command, cwd=ROOT, env=env, stdout=pipe, stderr=pipe, text=True, start_new_session=True,
    )
    deadline = time.monotonic() + timeout
    try:
        while True:
            interrupts.check()
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise subprocess.TimeoutExpired(command, timeout)
            try:
                stdout, stderr = process.communicate(timeout=min(SIGNAL_POLL_INTERVAL, remaining))
            except subprocess.TimeoutExpired:
                continue
            break
    except (KeyboardInterrupt, subprocess.TimeoutExpired):
        report_failure(lambda: stop_command(process))
        raise
    finally:
        for stream in (process.stdout, process.stderr):
            if stream is not None:
                stream.close()
    interrupts.check()
    return subprocess.CompletedProcess(command, process.returncode, stdout, stderr)


def verify_engine_version(version: str) -> None:
    match = re.fullmatch(
        r"([0-9]{1,6})\.([0-9]{1,6})\.([0-9]{1,6})([-+~][0-9A-Za-z][0-9A-Za-z.+~_-]*)?",
        version,
    )
    if match is None:
        raise RuntimeError(f"{ENGINE_REQUIREMENT} Unrecognized version {version!r}.")
    release = tuple(int(part) for part in match.groups()[:3])
    suffix = match[4] or ""
    prerelease = re.match(r"[-~](?:alpha|beta|rc|dev)(?:[.0-9+-]|$)", suffix, flags=re.IGNORECASE)
    require(
        release >= MIN_ENGINE_VERSION and not (release == MIN_ENGINE_VERSION and prerelease),
        f"{ENGINE_REQUIREMENT} Found {version}.",
    )


class DockerCLI:
    def __init__(self, env: dict[str, str], interrupts: Interrupts | None = None):
        self.env = env
        self.interrupts = interrupts if interrupts is not None else Interrupts()
        self.command = ["docker"]
        self.context = self.run("context", "show", capture=True).stdout.strip()
        require(
            bool(re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]*", self.context)),
            "Docker did not report an unambiguous context name.",
        )
        self.command += ["--context", self.context]
        endpoint = self.run(
            "context",
            "inspect",
            self.context,
            "--format",
            '{{(index .Endpoints "docker").Host}}',
            capture=True,
        ).stdout.strip()
        require(
            endpoint.startswith("unix:///") and Path(endpoint[7:]).is_socket(),
            "The smoke check requires a local Docker Engine on a Unix socket.",
        )
        self.env = {**env, "DOCKER_CONTEXT": self.context}
        versions = self.run(
            "version",
            "--format",
            "{{.Client.Version}} {{.Server.Version}} {{.Server.Os}}/{{.Server.Arch}}",
            capture=True,
        ).stdout.split()
        require(
            len(versions) == 3,
            f"{ENGINE_REQUIREMENT} Docker did not report client and Engine versions.",
        )
        client_version, engine_version, self.platform = versions
        verify_engine_version(engine_version)
        print(
            f"Docker CLI {client_version}, Engine {engine_version} ({self.platform}).",
            flush=True,
        )
        for plugin in ("compose", "buildx"):
            version = self.run(plugin, "version", capture=True).stdout.strip()
            require(bool(version), f"Docker {plugin} did not report a version.")
            print(version, flush=True)
        builder = self.run("buildx", "inspect", self.context, capture=True).stdout
        verify_builder(builder, self.context, endpoint)
        native_arch = {"aarch64": "arm64", "x86_64": "amd64"}.get(os.uname().machine)
        native_arch = native_arch or os.uname().machine
        require(
            self.platform == f"linux/{native_arch}"
            and native_arch in {"amd64", "arm64"},
            f"Expected a native Linux build platform, found {self.platform}.",
        )
        print(
            f"Verified Docker context {self.context} ({endpoint}), "
            f"single-node docker builder {self.context}, platform {self.platform}.",
            flush=True,
        )

    def run(
        self,
        *args: str,
        capture: bool = False,
        check: bool = True,
        timeout: float = COMMAND_TIMEOUT,
        settings: dict | None = None,
    ) -> subprocess.CompletedProcess:
        command = [*self.command, *args]
        try:
            result = run_command(
                command,
                env={**self.env, **(settings or {})},
                capture=capture,
                timeout=timeout,
                interrupts=self.interrupts,
            )
        except subprocess.TimeoutExpired as error:
            raise RuntimeError(
                f"Docker command timed out after {timeout}s: {shlex.join(command)}"
            ) from error
        except OSError as error:
            raise RuntimeError(
                f"Could not run Docker command: {shlex.join(command)}\n{error}"
            ) from error
        if check and result.returncode:
            detail = (result.stderr or result.stdout or "").strip()
            raise RuntimeError(
                f"Docker command failed ({result.returncode}): {shlex.join(command)}\n{detail}"
            )
        return result


def verify_builder(output: str, context: str, endpoint: str) -> None:
    # Buildx inspect has no JSON format. Accept just one driver and node with
    # the exact local context name (or its already verified Unix endpoint).
    header, separator, nodes = output.partition("\nNodes:")
    parent = re.findall(r"^Name:\s*(\S+)$", header, flags=re.MULTILINE)
    driver = re.findall(r"^Driver:\s*(\S+)$", header, flags=re.MULTILINE)
    names = re.findall(r"^Name:\s*(\S+)$", nodes, flags=re.MULTILINE)
    endpoints = re.findall(r"^Endpoint:\s*(\S+)$", nodes, flags=re.MULTILINE)
    statuses = re.findall(r"^Status:\s*(\S+)$", nodes, flags=re.MULTILINE)
    require(
        bool(separator)
        and parent == [context]
        and driver == ["docker"]
        and names == [context]
        and endpoints in ([context], [endpoint])
        and statuses == ["running"],
        "Expected the context's running single-node docker driver builder.",
    )


class Stack:
    def __init__(self, directory: Path, docker: DockerCLI):
        self.directory = directory
        self.docker = docker
        self.project = directory.name
        self.data = directory / "history"
        self.data.mkdir(mode=0o700)
        self.database = self.data / "investagent.sqlite3"
        self.env_file = directory / "compose.env"
        self.env_file.write_text(
            f"INVESTAGENT_AI_PROVIDER=ollama-docker-desktop\nINVESTAGENT_OLLAMA_MODEL={TAG}\n"
        )
        self.settings = {
            "INVESTAGENT_DATA_DIR": str(self.data),
            "INVESTAGENT_UID": str(os.getuid()),
            "INVESTAGENT_GID": str(os.getgid()),
            "INVESTAGENT_HTTP_PORT": "0",
            "NO_PROXY": "127.0.0.1",
            "no_proxy": "127.0.0.1",
        }

    def compose(
        self,
        *args: str,
        files: tuple[Path, ...] = (BASE,),
        capture: bool = False,
        check: bool = True,
        timeout: float = COMMAND_TIMEOUT,
        settings: dict | None = None,
    ) -> subprocess.CompletedProcess:
        file_args = [arg for path in files for arg in ("--file", str(path))]
        return self.docker.run(
            "compose",
            "--env-file",
            str(self.env_file),
            *file_args,
            "--project-name",
            self.project,
            *args,
            capture=capture,
            check=check,
            timeout=timeout,
            settings={**self.settings, **(settings or {})},
        )

    def image_name(self, service: str) -> str:
        return f"{self.project}-{service}"

    def build(self, *, cold: bool) -> None:
        # Compose 5.8.1's Bake subprocess can lose the selected context. Build
        # directly and start Compose with --no-build so it uses these images.
        for service in ("backend", "frontend"):
            self.docker.run(
                "buildx",
                "build",
                "--builder",
                self.docker.context,
                "--platform",
                self.docker.platform,
                "--load",
                *(("--no-cache",) if cold else ()),
                "--progress",
                "plain",
                "--tag",
                self.image_name(service),
                str(ROOT / service),
                timeout=BUILD_TIMEOUT,
            )

    def up(self, *args: str, **kwargs) -> None:
        self.compose(
            "up",
            "-d",
            "--wait",
            "--wait-timeout",
            "60",
            "--no-build",
            "--pull",
            "never",
            *args,
            timeout=80,
            **kwargs,
        )

    def container_id(self, service: str, **kwargs) -> str:
        identifier = self.compose(
            "ps", "-a", "-q", service, capture=True, **kwargs
        ).stdout.strip()
        require(
            bool(re.fullmatch("[a-f0-9]{64}", identifier)),
            f"Unexpected container ID for {service}.",
        )
        return identifier

    def inspect(self, service: str, **kwargs) -> dict:
        identifier = self.container_id(service, **kwargs)
        return json.loads(self.docker.run("inspect", identifier, capture=True).stdout)[
            0
        ]

    def override(self, name: str, services: dict) -> Path:
        path = self.directory / f"{name}.yaml"
        path.write_text(json.dumps({"services": services}))
        return path

    def frontend_origin(self) -> str:
        binding = self.compose("port", "frontend", "8080", capture=True).stdout.strip()
        address, _, port = binding.rpartition(":")
        require(
            address == "127.0.0.1" and port.isdecimal() and 0 < int(port) <= 65535,
            f"Unexpected publication: {binding}",
        )
        return f"http://{binding}"

    def expect_entry(self, expected: dict) -> None:
        origin = self.frontend_origin()
        wait_for_proxy(origin)
        page = json.loads(request(origin, f"{HISTORY}?limit=20&offset=0"))
        summary = {
            field: expected[field]
            for field in ("id", "company_name", "created_at", "submitted_provenance")
        }
        require(
            page["items"] == [summary],
            "The history list did not contain the expected saved entry.",
        )
        require(
            json.loads(request(origin, f"{HISTORY}/{expected['id']}")) == expected,
            "The saved entry changed.",
        )

    def backend_python(self, source: str) -> str:
        return self.compose(
            "exec", "-T", "backend", "python", "-c", source, capture=True
        ).stdout

    def run_backend(self, *args: str, **kwargs) -> subprocess.CompletedProcess:
        # Compose run can build on demand. Allow only the prebuilt project image.
        image_only = self.directory / "image-only.yaml"
        image_only.write_text(
            "services:\n  backend:\n    build: !reset null\n"
            f"    image: {self.image_name('backend')}:latest\n"
        )
        return self.compose(
            "run", "--rm", "-T", "--no-deps", "--pull", "never", "backend", *args,
            files=(BASE, image_only), **kwargs,
        )

    def down(self) -> None:
        # Project shutdown leaves all image references intact, including pre-existing tags.
        self.compose("down", "--remove-orphans", timeout=45)


MANIFEST = """
import hashlib, importlib.metadata, json
pkg = importlib.metadata.distribution('investagent')
installer_bookkeeping = {'uv_cache.json', 'RECORD'}
print(json.dumps({
    'version': pkg.version,
    'python': __import__('platform').python_version(),
    'files': {str(p): hashlib.sha256(p.locate().read_bytes()).hexdigest()
              for p in pkg.files if p.name not in installer_bookkeeping and p.locate().is_file()},
}, sort_keys=True))
"""


def verify_runtime(stack: Stack, backend: dict, frontend: dict) -> None:
    require(not backend["HostConfig"]["PortBindings"], "Backend published a host port.")
    ai_settings = [
        value for value in backend["Config"]["Env"]
        if value.startswith(("INVESTAGENT_AI_PROVIDER=", "INVESTAGENT_OLLAMA_"))
    ]
    require(ai_settings == ["INVESTAGENT_AI_PROVIDER=disabled"], "Unexpected runtime AI settings.")
    frontend_ports = frontend["NetworkSettings"]["Ports"]
    require(
        set(frontend_ports) == {"8080/tcp"}
        and len(frontend_ports["8080/tcp"] or []) == 1
        and frontend_ports["8080/tcp"][0]["HostIp"] == "127.0.0.1",
        "Frontend must publish exactly one port on IPv4 loopback.",
    )
    require(
        backend["Config"]["User"] == f"{os.getuid()}:{os.getgid()}",
        "Backend UID/GID changed.",
    )
    require(
        frontend["Config"]["User"] not in {"", "0", "root"},
        "Frontend is running as root.",
    )
    binds = [mount for mount in backend["Mounts"] if mount["Type"] == "bind"]
    require(
        [(mount["Source"], mount["Destination"]) for mount in binds]
        == [
            (str(stack.data), "/var/lib/investagent"),
        ],
        "Unexpected backend bind mounts.",
    )
    for name, service in (("backend", backend), ("frontend", frontend)):
        host = service["HostConfig"]
        require(
            service["State"]["Health"]["Status"] == "healthy", f"{name} is unhealthy."
        )
        require(
            host["ReadonlyRootfs"]
            and not host["Privileged"]
            and "ALL" in host["CapDrop"]
            and "no-new-privileges:true" in host["SecurityOpt"],
            f"{name} restrictions changed.",
        )
        image = json.loads(
            stack.docker.run("image", "inspect", service["Image"], capture=True).stdout
        )[0]
        platform = f"{image['Os']}/{image['Architecture']}"
        require(
            platform == stack.docker.platform, f"{name} image is not native: {platform}"
        )
        print(f"{name} image {image['Id']} ({platform})", flush=True)
    for path, mode in (
        (stack.data, 0o700),
        (stack.database, 0o600),
        (stack.data / ".investagent-compose-v1", 0o700),
        (stack.data / ".investagent.lock", 0o600),
    ):
        info = path.stat()
        require(
            info.st_uid == os.getuid() and stat.S_IMODE(info.st_mode) == mode,
            f"Unexpected ownership or permissions for {path.name}.",
        )
        print(
            f"{path.name}: uid {info.st_uid}, gid {info.st_gid}, mode {mode:04o}",
            flush=True,
        )


def verify_static_assets(origin: str) -> None:
    html = request(origin, "/")
    assets = {
        path: Path(urlsplit(path).path).suffix
        for path in re.findall(r'(?:src|href)="(/assets/[^"]+)"', html.decode())
    }
    expected_types = {".js": JAVASCRIPT_TYPES, ".css": {"text/css"}}
    require(
        expected_types.keys() <= set(assets.values()),
        "Static assets missing from index.",
    )
    for asset, extension in assets.items():
        body, headers = exchange(origin, asset)
        require(bool(body), f"Empty asset: {asset!r}")
        allowed = expected_types.get(extension)
        if allowed is not None:
            content_type = headers.get("content-type", "")
            media_type = content_type.partition(";")[0].strip().lower()
            require(
                media_type in allowed,
                f"Unexpected Content-Type for {asset}: {content_type!r}.",
            )


def verify_live_proxy(stack: Stack, origin: str) -> None:
    verify_static_assets(origin)
    wait_for_proxy(origin)
    require(
        json.loads(request(origin, AI_STATUS)) == {"status": "disabled", "model": None},
        "The base stack did not start with AI disabled.",
    )
    request(origin, ANALYZE, method="POST", payload=RESEARCH, status=501)
    request(origin, HEALTH, headers={"Host": "untrusted.invalid"}, status=400)
    request(origin, "/docs", status=404)
    _, edge_redirect = exchange(origin, "/api/v1", status=301)
    require(
        edge_redirect.get("location") == "/api/v1/",
        "Unexpected Nginx redirect location.",
    )
    request(origin, HEALTH, method="POST", status=405)
    request(origin, HEALTH, method="OPTIONS", status=405)
    _, headers = exchange(
        origin,
        HEALTH + "/",
        status=307,
        headers={
            "Forwarded": "host=untrusted.invalid;proto=https",
            "X-Forwarded-Host": "untrusted.invalid",
            "X-Forwarded-Proto": "https",
            "X-Forwarded-Prefix": "/untrusted",
            "X-Forwarded-Port": "1234",
        },
    )
    require(
        headers.get("location") == origin + HEALTH,
        f"Unexpected FastAPI redirect location: {headers.get('location')!r}",
    )
    status = stack.backend_python(
        "from http.client import HTTPConnection; "
        "connection = HTTPConnection('127.0.0.1', 8000, timeout=2); "
        "connection.request('GET', '/api/v1/health', headers={'Host': 'untrusted.invalid'}); "
        "print(connection.getresponse().status)"
    ).strip()
    require(status == "400", "FastAPI accepted an invalid Host.")


def verify_database_lock(stack: Stack) -> None:
    duplicate = stack.run_backend(capture=True, check=False)
    require(
        bool(duplicate.returncode and "Another container is using" in duplicate.stderr),
        f"A competing backend was not rejected by the lifetime lock: {duplicate.stderr}",
    )
    print("The running backend holds the lifetime database lock.", flush=True)


def verify_database_guard(stack: Stack) -> dict[str, str]:
    snapshot_dir = stack.directory / "snapshot"
    snapshot_dir.mkdir(mode=0o700)
    snapshot = snapshot_dir / stack.database.name
    snapshot.touch(mode=0o600)
    with closing(
        sqlite3.connect(stack.database.as_uri() + "?mode=ro", uri=True)
    ) as source:
        with closing(sqlite3.connect(snapshot)) as destination:
            source.backup(destination)
    original = snapshot.read_bytes()
    settings = {"INVESTAGENT_DATA_DIR": str(snapshot_dir)}
    refused = stack.run_backend(check=False, capture=True, settings=settings)
    require(
        bool(refused.returncode and "Unrecognized history directory" in refused.stderr),
        f"The unmarked snapshot was not rejected: {refused.stderr}",
    )
    require(
        snapshot.read_bytes() == original
        and {path.name for path in snapshot_dir.iterdir()}
        == {snapshot.name, ".investagent.lock"},
        "Refused startup changed the snapshot.",
    )
    stack.run_backend("adopt-snapshot", settings=settings)
    require(
        snapshot.read_bytes() == original
        and (snapshot_dir / ".investagent-compose-v1").is_dir(),
        "Snapshot adoption changed data or did not publish the ownership marker.",
    )
    broken = stack.directory / "broken"
    broken.mkdir(mode=0o700)
    (broken / ".investagent-compose-v1").mkdir(mode=0o700)
    database = broken / stack.database.name
    database.touch(mode=0o600)
    database.write_text("Synthetic invalid SQLite database.")
    failed = stack.run_backend(
        check=False,
        capture=True,
        settings={"INVESTAGENT_DATA_DIR": str(broken)},
    )
    require(
        bool(
            failed.returncode and "Could not migrate research history" in failed.stderr
        ),
        f"The marked database with a failed migration started: {failed.stderr}",
    )
    print(
        "Database rejection, snapshot adoption and failed migration verified.",
        flush=True,
    )
    return settings


def start_stub(stack: Stack) -> tuple[Path, Path]:
    stub = stack.override(
        "ollama-stub",
        {
            "ollama-stub": {
                "image": stack.image_name("backend"),
                "pull_policy": "never",
                "entrypoint": ["python", "/smoke_stub.py", "11434"],
                "volumes": [
                    f"{Path(__file__).with_name('compose_smoke_stub.py')}:/smoke_stub.py:ro"
                ],
                "healthcheck": {
                    "test": [
                        "CMD",
                        "python",
                        "-c",
                        "from urllib.request import urlopen; "
                        "urlopen('http://127.0.0.1:11434/calls', timeout=2)",
                    ],
                    "interval": "1s",
                    "timeout": "3s",
                    "retries": 8,
                },
            },
        },
    )
    stack.up("ollama-stub", files=(BASE, stub))
    (network,) = stack.inspect("ollama-stub", files=(BASE, stub))["NetworkSettings"][
        "Networks"
    ].values()
    ip = network["IPAddress"]
    require(
        bool(re.fullmatch(r"[0-9]+(?:\.[0-9]+){3}", ip)),
        "The synthetic stub has no IPv4 address.",
    )
    route = stack.override(
        "ollama-route",
        {
            "backend": {"extra_hosts": [f"host.docker.internal:{ip}"]},
        },
    )
    return stub, route


def verify_ai_transition(stack: Stack, entry: dict) -> None:
    stub, route = start_stub(stack)
    files = (BASE, DESKTOP, stub, route)
    stack.up(
        "--force-recreate",
        "backend",
        files=files,
        settings={"INVESTAGENT_OLLAMA_TIMEOUT": "0.1"},
    )
    origin = stack.frontend_origin()
    frontend_id = stack.container_id("frontend")
    wait_for_proxy(origin)
    timed_out = json.loads(
        request(origin, ANALYZE, method="POST", payload=RESEARCH, status=504)
    )
    require(
        timed_out == {"detail": "Local Ollama request timed out."},
        "The backend did not return its safe total deadline response.",
    )

    stack.up(
        "--force-recreate",
        "backend",
        files=files,
        settings={"INVESTAGENT_OLLAMA_TIMEOUT": "2"},
    )
    wait_for_proxy(origin)
    available = {"status": "model_available", "model": TAG}
    require(
        json.loads(request(origin, AI_STATUS)) == available,
        "The synthetic model is unavailable.",
    )
    require(
        json.loads(request(origin, ANALYZE, method="POST", payload=RESEARCH))
        == ANALYSIS,
        "The delayed analysis failed through Nginx.",
    )
    enabled_id = stack.container_id("backend")
    stack.compose("restart", "backend")  # Reproduce the original disable instructions.
    wait_for_proxy(origin)
    require(
        stack.container_id("backend") == enabled_id
        and json.loads(request(origin, AI_STATUS)) == available,
        "A Compose restart did not demonstrate the original environment retention.",
    )

    def calls() -> list:
        output = stack.compose(
            "exec",
            "-T",
            "ollama-stub",
            "python",
            "-c",
            "from urllib.request import urlopen; "
            "print(urlopen('http://127.0.0.1:11434/calls', timeout=2).read().decode())",
            files=(BASE, stub),
            capture=True,
        ).stdout
        return json.loads(output)["calls"]

    before = calls()
    require(
        before.count(["POST", "/api/generate"]) == 2,
        "Unexpected generation retries or missing calls.",
    )
    # The base explicitly sets disabled even with conflicting shell and env-file values.
    settings = {
        "INVESTAGENT_AI_PROVIDER": "ollama",
        "INVESTAGENT_OLLAMA_TIMEOUT": "invalid",
    }
    config = json.loads(
        stack.compose(
            "config", "--format", "json", capture=True, settings=settings
        ).stdout
    )
    require(
        config["services"]["backend"]["environment"]
        == {"INVESTAGENT_AI_PROVIDER": "disabled"},
        "The base Compose configuration inherited Ollama settings.",
    )
    stack.up("--force-recreate", "backend", settings=settings)
    require(
        stack.container_id("backend") != enabled_id
        and stack.container_id("frontend") == frontend_id
        and stack.frontend_origin() == origin,
        "Disable failed to recreate only the backend.",
    )
    effective = stack.inspect("backend")["Config"]["Env"]
    require(
        "INVESTAGENT_AI_PROVIDER=disabled" in effective
        and not any(value.startswith("INVESTAGENT_OLLAMA_") for value in effective),
        "The recreated backend retained Ollama configuration.",
    )
    stack.expect_entry(entry)
    require(
        json.loads(request(origin, AI_STATUS)) == {"status": "disabled", "model": None},
        "AI was not disabled after reconciliation.",
    )
    request(origin, ANALYZE, method="POST", payload=RESEARCH, status=501)
    require(
        calls() == before, "The disabled backend contacted the synthetic Ollama stub."
    )
    print(
        "Delayed inference, total deadline, restart and disabled recreation verified.",
        flush=True,
    )


def verify_proxy_recording(stack: Stack) -> None:
    override = stack.override(
        "recording-upstream",
        {
            "backend": {
                "entrypoint": ["python", "/smoke_stub.py", "8000"],
                "volumes": [
                    f"{Path(__file__).with_name('compose_smoke_stub.py')}:/smoke_stub.py:ro"
                ],
            }
        },
    )
    stack.up("--force-recreate", "backend", files=(BASE, override))
    origin = stack.frontend_origin()
    wait_for_proxy(origin)
    probe = "/api/v1/smoke-headers?source=synthetic"
    forwarding = {
        "Forwarded": "host=untrusted.invalid;proto=https",
        "X-Forwarded-Host": "untrusted.invalid",
        "X-Forwarded-Proto": "https",
        "X-Forwarded-For": "203.0.113.1",
        "X-Forwarded-Port": "1234",
        "X-Forwarded-Prefix": "/untrusted",
    }
    for host in ("127.0.0.1", "localhost:12345"):
        recorded = json.loads(
            request(origin, probe, headers={"Host": host, **forwarding})
        )
        headers = {key.lower(): value for key, value in recorded["headers"].items()}
        require(
            recorded["path"] == probe and headers.get("host") == host,
            "The fixed recording upstream did not receive the original loopback Host and URI.",
        )
        require(
            not {key.lower() for key in forwarding} & headers.keys(),
            "The proxy passed untrusted forwarding headers.",
        )
    request(
        origin, probe, headers={"Host": "untrusted.invalid", **forwarding}, status=400
    )
    for path in (
        "/%61pi/v1/smoke-headers",
        "/assets/../api/v1/smoke-headers",
        "/api//v1/smoke-headers",
        "/api/v1/../../index.html",
        "/api/v1/%2e%2e/%2e%2e/index.html",
        "/api/v1%2fsmoke-headers",
    ):
        request(origin, path, status=404)
    request(origin, "/", headers=forwarding)
    recorded = stack.backend_python(
        "from urllib.request import urlopen; "
        "print(urlopen('http://127.0.0.1:8000/calls', timeout=2).read().decode())"
    )
    require(
        json.loads(recorded)["calls"] == [["GET", probe], ["GET", probe]],
        "A rejected path, Host or static request reached the recording upstream.",
    )
    print(
        "Fixed upstream, original Host, redirects, methods and route boundaries verified.",
        flush=True,
    )
    stack.up("--force-recreate", "backend")


def verify_request_envelopes(origin: str) -> None:
    # Each non-BMP character takes 12 bytes in ASCII-escaped JSON.
    symbol = "🔎"
    sources = [
        {"source_id": symbol * 199 + str(index), "text": symbol * count}
        for index, count in enumerate([12_000, 11_992, *([1] * 8)])
    ]
    research = {"company_name": symbol * 200, "sources": sources}
    request(origin, ANALYZE, method="POST", payload=research, status=501)
    sources[2]["text"] += symbol
    request(origin, ANALYZE, method="POST", payload=research, status=422)
    sources[2]["text"] = symbol

    # A finite proxy limit for the save route would change the unbounded analysis contract.
    analysis = {
        **ANALYSIS,
        "company_name": research["company_name"],
        "summary": symbol * 270_000,
        "source_references": [sources[0]["source_id"]],
    }
    payload = json.dumps({"request": research, "analysis": analysis}).encode()
    with closing(
        HTTPConnection("127.0.0.1", int(origin.rsplit(":", 1)[1]), timeout=5)
    ) as connection:
        chunks = (
            payload[index : index + 65_536] for index in range(0, len(payload), 65_536)
        )
        connection.request(
            "POST",
            HISTORY,
            body=chunks,
            headers={"Content-Type": "application/json"},
            encode_chunked=True,
        )
        with connection.getresponse() as response:
            require(
                response.status == 201,
                f"Unexpected chunked save status: {response.status}",
            )
            saved = json.load(response)
    detail = f"{HISTORY}/{saved['id']}"
    require(
        saved["analysis"] == analysis
        and saved["sources"] == sources
        and json.loads(request(origin, detail)) == saved,
        "The chunked save did not preserve the maximum request fields and full analysis.",
    )
    request(origin, detail, method="DELETE", status=204)
    print(
        f"Maximum escaped research fields and {len(payload)}-byte chunked history save verified.",
        flush=True,
    )


def save_history(stack: Stack, origin: str) -> dict:
    require(
        json.loads(request(origin, HISTORY))["items"] == [],
        "Fresh history is not empty.",
    )
    saved = json.loads(
        request(
            origin,
            HISTORY,
            method="POST",
            status=201,
            payload=HISTORY_SUBMISSION,
        )
    )
    research = HISTORY_SUBMISSION["request"]
    # Only the ID and creation time are generated by the API.
    entry = {
        "id": saved["id"],
        "created_at": saved["created_at"],
        "company_name": research["company_name"],
        "sources": research["sources"],
        "analysis": HISTORY_SUBMISSION["analysis"],
        "submitted_provenance": HISTORY_SUBMISSION["submitted_provenance"],
    }
    require(saved == entry, "Unexpected saved entry.")
    heads = json.loads(stack.backend_python(
        "import json; from alembic.config import Config; "
        "from alembic.script import ScriptDirectory; "
        "print(json.dumps(ScriptDirectory.from_config(Config('alembic.ini')).get_heads()))"
    ))
    with closing(
        sqlite3.connect(stack.database.as_uri() + "?mode=ro", uri=True)
    ) as connection:
        revisions = connection.execute("SELECT version_num FROM alembic_version").fetchall()
        require(
            bool(heads) and sorted(row[0] for row in revisions) == sorted(heads),
            "The temporary SQLite database was not migrated to the bundled Alembic head.",
        )
        rows = connection.execute(
            "SELECT id, company_name FROM research_entries"
        ).fetchall()
        require(
            rows == [(entry["id"].replace("-", ""), entry["company_name"])],
            "The saved record was not in the mounted SQLite database.",
        )

    stack.expect_entry(entry)
    return entry


def verify_cold_rebuild(stack: Stack, entry: dict, manifest: str) -> None:
    print("Checking backend restart and persistence across a second cold build.", flush=True)
    restarted_id = stack.container_id("backend")
    stack.compose("restart", "backend")
    stack.up()
    require(
        stack.container_id("backend") == restarted_id,
        "Backend was replaced on restart.",
    )
    stack.expect_entry(entry)

    stack.build(cold=True)
    stack.up("--force-recreate")
    require(
        stack.container_id("backend") != restarted_id,
        "Backend was not replaced on rebuild.",
    )
    stack.expect_entry(entry)
    verify_runtime(stack, stack.inspect("backend"), stack.inspect("frontend"))
    require(
        stack.backend_python(MANIFEST).strip() == manifest,
        "Cold-build application manifests differ.",
    )
    print(
        "Installed package payload matched across independent cold builds.", flush=True
    )


def verify_stack(stack: Stack, browser_output: Path | None, *, ci: bool = False) -> None:
    print(f"Validating base and Ollama override configuration for {stack.project}.", flush=True)
    config = json.loads(stack.compose("config", "--format", "json", capture=True).stdout)
    environment = config["services"]["backend"]["environment"]
    require(
        environment.get("INVESTAGENT_AI_PROVIDER") == "disabled"
        and not any(key.startswith("INVESTAGENT_OLLAMA_") for key in environment),
        "Expected the base Compose configuration to disable AI.",
    )
    stack.compose("config", "--quiet", files=(BASE, DESKTOP))
    print("Building the backend and frontend on the verified native builder.", flush=True)
    stack.build(cold=not ci)
    print("Starting the base stack and checking container health and proxy behavior.", flush=True)
    stack.up()
    origin = stack.frontend_origin()
    verify_runtime(stack, stack.inspect("backend"), stack.inspect("frontend"))
    verify_live_proxy(stack, origin)

    manifest = ""
    if not ci:
        manifest = stack.backend_python(MANIFEST).strip()
        require(
            bool(json.loads(manifest)["files"]),
            "The installed application manifest is empty.",
        )
        print(f"Cold-build application manifest: {manifest}", flush=True)

    print("Checking SQLite migration, explicit history save and storage ownership.", flush=True)
    entry = save_history(stack, origin)
    verify_database_lock(stack)
    if not ci:
        snapshot = verify_database_guard(stack)
        stack.up("--force-recreate", "backend", settings=snapshot)
        stack.expect_entry(entry)

    print("Recreating the backend and comparing persisted research history.", flush=True)
    backend_id = stack.container_id("backend")
    frontend_id = stack.container_id("frontend")
    stack.up("--force-recreate", "backend")
    require(
        stack.container_id("backend") != backend_id
        and stack.container_id("frontend") == frontend_id
        and stack.frontend_origin() == origin,
        "Expected only the backend to be recreated.",
    )
    stack.expect_entry(entry)

    if not ci:
        verify_cold_rebuild(stack, entry, manifest)
        print("Checking the synthetic Desktop Ollama transition.", flush=True)
        verify_ai_transition(stack, entry)

    print("Checking history deletion.", flush=True)
    origin = stack.frontend_origin()
    detail = f"{HISTORY}/{entry['id']}"
    require(
        request(origin, detail, method="DELETE", status=204) == b"",
        "DELETE returned content.",
    )
    request(origin, detail, status=404)
    if not ci:
        print("Checking request envelopes.", flush=True)
        verify_request_envelopes(origin)
    require(
        json.loads(request(origin, HISTORY))["items"] == [],
        "Synthetic history was not emptied.",
    )
    if not ci:
        print("Checking proxy routing with a recording stub.", flush=True)
        verify_proxy_recording(stack)
        origin = stack.frontend_origin()
        wait_for_proxy(origin)
    if not ci and browser_output is not None:
        print("Running Robot Browser against the isolated stack.", flush=True)
        run_command(
            [
                sys.executable,
                "-m",
                "robot",
                "--outputdir",
                str(browser_output),
                "--variable",
                f"FRONTEND_BASE_URL:{origin}",
                "tests/robot/suites/ui",
            ],
            env={**stack.docker.env, **stack.settings},
            capture=False,
            timeout=180,
            interrupts=stack.docker.interrupts,
        ).check_returncode()
    print("Checking graceful shutdown.", flush=True)
    stack.compose("stop", timeout=45)
    for service in ("backend", "frontend"):
        state = stack.inspect(service)["State"]
        require(
            state["Status"] == "exited" and state["ExitCode"] == 0,
            f"{service} did not exit cleanly.",
        )
    require(stack.database.is_file(), "The database was removed on shutdown.")
    print("History persistence, deletion and graceful shutdown verified.", flush=True)


def report_failure(operation) -> None:
    try:
        operation()
    except (Exception, KeyboardInterrupt) as error:
        print(f"Secondary Compose failure: {error}", file=sys.stderr)


def report_health(stack: Stack) -> None:
    ids = stack.compose("ps", "--all", "--quiet", capture=True, timeout=5).stdout.split()
    if not ids:
        return
    require(
        all(re.fullmatch(r"[a-f0-9]{64}", identifier) for identifier in ids),
        "Unexpected container ID in health diagnostics.",
    )
    health = stack.docker.run(
        "inspect", "--format", "{{.Name}} {{json .State.Health}}",
        *ids, capture=True, timeout=5,
    )
    print(
        f"Container health (last 8000 characters):\n{health.stdout.strip()[-8000:]}",
        file=sys.stderr,
    )


def run_isolated(
    docker: DockerCLI, directory: Path, browser_output: Path | None, *, ci: bool = False
) -> None:
    stack = Stack(directory, docker)
    # The unique project name comes from our newly allocated temporary directory.
    project_filter = ["--filter", f"label=com.docker.compose.project={stack.project}"]
    containers = docker.run(
        "ps", "--all", "--quiet", *project_filter, capture=True
    ).stdout
    networks = docker.run(
        "network", "ls", "--quiet", *project_filter, capture=True
    ).stdout
    require(
        not (containers.strip() or networks.strip()),
        "The isolated Compose project already has containers or networks.",
    )
    for service in ("backend", "frontend"):
        tags = docker.run(
            "image",
            "ls",
            "--quiet",
            "--filter",
            f"reference={stack.image_name(service)}:latest",
            capture=True,
        ).stdout.strip()
        require(
            not tags, f"The isolated project image tag already exists for {service}."
        )
    succeeded = False
    try:
        verify_stack(stack, browser_output, ci=ci)
        docker.interrupts.check()
        succeeded = True
    except Exception:
        report_failure(lambda: stack.compose("ps", "--all", timeout=5))
        report_failure(lambda: report_health(stack))
        report_failure(lambda: stack.compose("logs", "--no-color", "--tail", "60", timeout=5))
        raise
    finally:
        with docker.interrupts.during_cleanup():
            if succeeded:
                print(f"Removing the containers and network for {stack.project}.", flush=True)
                try:
                    stack.down()
                except Exception as error:
                    if not docker.interrupts.requested:
                        raise
                    print(f"Secondary Compose failure: {error}", file=sys.stderr)
            else:
                report_failure(stack.down)
    docker.interrupts.check()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--ci", action="store_true", help="Run the lightweight Compose smoke")
    modes.add_argument(
        "--browser-output", type=Path, help="Also run the existing Robot Browser suite"
    )
    args = parser.parse_args()
    interrupts = Interrupts()
    handlers = {
        sig: signal.signal(sig, interrupts.handle) for sig in (signal.SIGINT, signal.SIGTERM)
    }
    mode = "CI" if args.ci else "comprehensive"
    print(f"Running the {mode} Compose smoke.", flush=True)
    try:
        require(os.getuid() != 0, "Run the Compose smoke as a non-root user.")
        docker = DockerCLI(isolated_environment(), interrupts)
        directory = TemporaryDirectory(prefix="investagent-smoke-", dir="/tmp")
        try:
            run_isolated(docker, Path(directory.name).resolve(), args.browser_output, ci=args.ci)
        except (Exception, KeyboardInterrupt):
            report_failure(directory.cleanup)
            raise
        else:
            directory.cleanup()
        interrupts.check()
    except RuntimeError as error:
        sys.exit(f"Compose smoke failed: {error}")
    except KeyboardInterrupt:
        print("Compose smoke interrupted.", file=sys.stderr)
        sys.exit(130)
    finally:
        for sig, handler in handlers.items():
            signal.signal(sig, handler)


if __name__ == "__main__":
    main()
