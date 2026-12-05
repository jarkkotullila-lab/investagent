import fcntl
import json
import os
import subprocess
import sys
import time
from copy import deepcopy
from http.client import HTTPMessage
from io import BytesIO
from pathlib import Path
from types import SimpleNamespace
from urllib.error import HTTPError

import pytest

COMPOSE_TESTS = Path(__file__).resolve().parents[2] / "tests"

FAKE_DOCKER = r"""
import fcntl
import json
import os
import signal
import sys
import time
from pathlib import Path


def record(event):
    with Path(os.environ["FAKE_EVENTS"]).open("a") as log:
        print(event, file=log)


def start_plugin(mode):
    # Keep both stdout and stderr open in a real descendant. The owner's lock
    # and the alarm bound the helper's lifetime even if a test fails early.
    ready, notify = os.pipe()
    signal.alarm(15)
    child = os.fork()
    if child == 0:
        os.close(ready)
        signal.alarm(15)

        def terminate(_signal, _frame):
            record("plugin-received-sigterm")
            if mode != "inherited-pipes":
                sys.exit(0)

        signal.signal(signal.SIGTERM, terminate)
        with open(os.environ["FAKE_PLUGIN_LOCK"], "a") as active:
            fcntl.flock(active, fcntl.LOCK_EX)
            os.write(notify, b"1")
            os.close(notify)
            with open(os.environ["FAKE_OWNER_LOCK"], "r") as owner:
                # The test holds this lock until its teardown.
                fcntl.flock(owner, fcntl.LOCK_SH)
        sys.exit(0)
    os.close(notify)
    with os.fdopen(ready, "rb") as pipe:
        if pipe.read(1) != b"1":
            sys.exit("Synthetic plugin did not start")
    record(f"plugin-ready {os.getpid()} {child}")
    if mode.startswith("interrupt-"):
        os.kill(os.getppid(), getattr(signal, mode.removeprefix("interrupt-")))
    if mode != "inherited-pipes":
        os.waitpid(child, 0)


args = sys.argv[1:]
with open(os.environ["FAKE_LOG"], "a") as log:
    print(json.dumps({"args": args, "context": os.environ.get("DOCKER_CONTEXT")}), file=log)
context = os.environ.get("FAKE_CONTEXT", "test-local")
if args[:2] == ["--context", context]:
    args = args[2:]
mode = os.environ.get("FAKE_MODE", "")
socket = os.environ["FAKE_SOCKET"]
if args == ["context", "show"]:
    print(context)
elif args[:2] == ["context", "inspect"]:
    print("tcp://host.invalid:2376" if mode == "remote-engine" else f"unix://{socket}")
elif args in (["compose", "version"], ["buildx", "version"]):
    if mode == f"missing-{args[0]}":
        sys.exit(f"synthetic missing {args[0]} plugin")
    print(f"Docker {args[0]} version test")
elif args == ["buildx", "inspect", context]:
    if mode == "stall":
        time.sleep(120)
    driver = "remote" if mode == "remote-driver" else "docker"
    endpoint = "tcp://host.invalid:1234" if mode == "remote-node" else context
    print(f"Name: {context}\nDriver: {driver}\n\nNodes:\nName: {context}")
    print(f"Endpoint: {endpoint}\nStatus: running")
    if mode == "extra-node":
        print(f"Name: extra\nEndpoint: {socket}\nStatus: running")
elif args[0] == "version":
    arch = {"aarch64": "arm64", "x86_64": "amd64"}.get(os.uname().machine, os.uname().machine)
    platform = os.environ.get("FAKE_PLATFORM", f"linux/{arch}")
    engine_version = os.environ.get("FAKE_ENGINE_VERSION", "28.0.4")
    print(f"29.10.1 {engine_version} {platform}")
elif args == ["plugin-probe"]:
    start_plugin(mode)
elif args[0] == "ps" or args[:2] == ["network", "ls"]:
    pass
elif args[:2] == ["image", "ls"]:
    tags = json.loads(Path(os.environ["FAKE_IMAGES"]).read_text())
    reference = args[-1].removeprefix("reference=")
    if reference in tags:
        print(tags[reference])
elif args[:2] == ["buildx", "build"]:
    tags_path = Path(os.environ["FAKE_IMAGES"])
    tags = json.loads(tags_path.read_text())
    tag = args[args.index("--tag") + 1] + ":latest"
    if tag.endswith("-backend:latest") or mode in {"startup-failure", "success"}:
        tags[tag] = "shared-image"
        tags_path.write_text(json.dumps(tags))
    else:
        sys.exit("synthetic frontend build failure")
elif args[0] == "compose":
    operation, *params = args[args.index("--project-name") + 2:]
    if operation == "config" and params == ["--format", "json"]:
        provider = "ollama-docker-desktop" if mode == "unsafe-ai" else "disabled"
        print(json.dumps({"services": {"backend": {"environment": {
            "INVESTAGENT_AI_PROVIDER": provider
        }}}}))
    elif operation in {"ps", "config"}:
        if operation == "ps" and params == ["--all", "--quiet"] and mode == "startup-failure":
            print("a" * 64)
    elif operation == "up" and mode == "startup-failure" and "--no-build" in params:
        sys.exit("synthetic startup failure")
    elif operation == "up" and mode.startswith("interrupt-"):
        start_plugin(mode)
    elif operation == "logs":
        sys.exit("synthetic logs failure")
    elif mode == "success" and operation in {"up", "restart", "stop"}:
        pass
    elif mode == "success" and operation == "run":
        sys.exit("Another container is using the history directory.")
    elif operation == "down" and params == ["--remove-orphans"]:
        if mode == "cleanup-failure":
            sys.exit("synthetic down failure")
        if mode.startswith("interrupt-"):
            with open(os.environ["FAKE_PLUGIN_LOCK"], "a") as active:
                try:
                    fcntl.flock(active, fcntl.LOCK_EX | fcntl.LOCK_NB)
                except BlockingIOError:
                    sys.exit("Project teardown raced the still-running plugin")
            record("down-finished")
        if mode.startswith("teardown-signal"):
            record("down-started")
            os.kill(os.getppid(), signal.SIGTERM)
            deadline = time.monotonic() + 4
            while "signal-observed" not in Path(os.environ["FAKE_EVENTS"]).read_text():
                if time.monotonic() >= deadline:
                    sys.exit("Runner did not acknowledge SIGTERM during down")
                time.sleep(0.01)
            if mode == "teardown-signal-failure":
                sys.exit("synthetic interrupted down failure")
            record("down-finished")
    else:
        sys.exit(f"Unexpected Compose invocation: {args}")
elif args[:2] == ["inspect", "--format"] and mode == "startup-failure":
    print('synthetic container health: unhealthy')
else:
    sys.exit(f"Unexpected Docker invocation: {args}")
"""


@pytest.fixture
def smoke(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.syspath_prepend(str(COMPOSE_TESTS))
    import compose_smoke

    return compose_smoke


@pytest.fixture
def fake_docker(tmp_path: Path, smoke, monkeypatch: pytest.MonkeyPatch):
    binary = tmp_path / "docker"
    binary.write_text(f"#!{sys.executable}\n" + FAKE_DOCKER)
    binary.chmod(0o700)
    log = tmp_path / "cli.jsonl"
    images = tmp_path / "images.json"
    images.write_text(
        json.dumps(
            {"pre-existing:latest": "existing-image", "other-project:latest": "shared-image"}
        )
    )
    address = str(tmp_path / "docker.sock")
    monkeypatch.setattr(Path, "is_socket", lambda path: str(path) == address)
    env = {
        **smoke.isolated_environment(),
        "PATH": f"{tmp_path}:{os.environ['PATH']}",
        "FAKE_SOCKET": address,
        "FAKE_LOG": str(log),
        "FAKE_IMAGES": str(images),
    }
    return env, log, images


def invocations(path: Path) -> list[dict]:
    return [json.loads(line) for line in path.read_text().splitlines()]


@pytest.mark.parametrize("mode", ["remote-engine", "remote-driver", "remote-node", "extra-node"])
def test_unverified_builder_stops_before_project_operations(smoke, fake_docker, mode: str) -> None:
    env, log, _ = fake_docker
    with pytest.raises(RuntimeError, match="Unix socket|single-node"):
        smoke.DockerCLI({**env, "FAKE_MODE": mode})
    commands = invocations(log)
    if mode == "remote-engine":
        assert len(commands) == 2
        assert commands[0]["args"] == ["context", "show"]
        assert commands[1]["args"][:5] == [
            "--context", "test-local", "context", "inspect", "test-local",
        ]
    assert not any(
        "--project-name" in entry["args"] or "build" in entry["args"]
        for entry in commands
    )


@pytest.mark.parametrize(
    "version",
    ["28.0.0", "29.10.1", "28.0.0-ce", "28.0.0+build.1", "28.3.2-0ubuntu1~24.04.1"],
)
def test_supported_engine_versions_reach_builder_verification(smoke, fake_docker, version) -> None:
    env, log, _ = fake_docker
    smoke.DockerCLI({**env, "FAKE_ENGINE_VERSION": version})
    assert invocations(log)[-1]["args"][-3:] == ["buildx", "inspect", "test-local"]


@pytest.mark.parametrize("version", ["27.5.1", "28.0.0-rc.1", "latest", "28.0", ""])
def test_rejected_engine_versions_stop_before_plugins_or_project(smoke, fake_docker, version):
    env, log, _ = fake_docker
    with pytest.raises(RuntimeError, match=r"Docker Engine server (version )?28\.0\.0"):
        smoke.DockerCLI({**env, "FAKE_ENGINE_VERSION": version})
    commands = invocations(log)
    assert len(commands) == 3
    assert commands[-1]["args"][:3] == ["--context", "test-local", "version"]


def test_isolated_environment_removes_inherited_docker_build_settings(
    smoke,
    fake_docker,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    settings = {
        "BUILDX_BUILDER": "remote-builder",
        "BUILDX_CONFIG": "/alternate",
        "BUILDKIT_HOST": "tcp://host.invalid:1234",
        "DOCKER_DEFAULT_PLATFORM": "linux/386",
        "TARGETPLATFORM": "linux/386",
        "BUILDPLATFORM": "linux/386",
        "COMPOSE_BAKE": "1",
        "DOCKER_CONTEXT": "remote-engine",
        "DOCKER_HOST": "tcp://host.invalid:2376",
    }
    for key, value in settings.items():
        monkeypatch.setenv(key, value)
    cleaned = smoke.isolated_environment()
    assert not settings.keys() & cleaned.keys()
    env, log, _ = fake_docker
    docker = smoke.DockerCLI({**cleaned, **env})
    assert docker.context == docker.env["DOCKER_CONTEXT"] == "test-local"
    assert docker.platform in {"linux/amd64", "linux/arm64"}
    commands = invocations(log)
    assert all(entry["context"] is None for entry in commands[:2])
    assert all(entry["context"] == "test-local" for entry in commands[2:])


@pytest.mark.parametrize("platform, allowed", [("linux/amd64", True), ("linux/arm64", False)])
def test_native_amd64_default_builder(smoke, fake_docker, monkeypatch, platform, allowed) -> None:
    env, log, _ = fake_docker
    monkeypatch.setattr(smoke.os, "uname", lambda: SimpleNamespace(machine="x86_64"))
    env = {**env, "FAKE_CONTEXT": "default", "FAKE_PLATFORM": platform}
    if allowed:
        docker = smoke.DockerCLI(env)
        assert docker.context == "default"
        assert docker.platform == "linux/amd64"
    else:
        with pytest.raises(RuntimeError, match="Expected a native Linux build platform"):
            smoke.DockerCLI(env)
        assert not any("build" in entry["args"] or "up" in entry["args"]
                       for entry in invocations(log))


def test_missing_docker_fails_clearly(smoke, tmp_path) -> None:
    with pytest.raises(RuntimeError, match="Could not run Docker command: docker context show"):
        smoke.DockerCLI({"PATH": str(tmp_path)})


@pytest.mark.parametrize("plugin", ["compose", "buildx"])
def test_missing_docker_plugin_fails_before_project_operations(smoke, fake_docker, plugin) -> None:
    env, log, _ = fake_docker
    with pytest.raises(RuntimeError, match=f"synthetic missing {plugin} plugin"):
        smoke.DockerCLI({**env, "FAKE_MODE": f"missing-{plugin}"})
    assert not any("--project-name" in entry["args"] for entry in invocations(log))


def test_stalled_builder_inspection_has_deadline(smoke, fake_docker, monkeypatch) -> None:
    env, log, _ = fake_docker
    run = smoke.DockerCLI.run

    def short_deadline(self, *args, **kwargs):
        if args[:2] == ("buildx", "inspect"):
            kwargs["timeout"] = 0.4
        return run(self, *args, **kwargs)

    monkeypatch.setattr(smoke.DockerCLI, "run", short_deadline)
    with pytest.raises(RuntimeError, match="timed out after 0.4s"):
        smoke.DockerCLI({**env, "FAKE_MODE": "stall"})
    assert invocations(log)[-1]["args"][-3:] == ["buildx", "inspect", "test-local"]


def test_pre_existing_project_image_prevents_build_or_cleanup(smoke, fake_docker, tmp_path) -> None:
    env, log, images = fake_docker
    project = tmp_path / "known-project"
    project.mkdir()
    existing = {"known-project-backend:latest": "pre-existing", "tag:latest": "pre-existing"}
    images.write_text(json.dumps(existing))
    with pytest.raises(RuntimeError, match="image tag already exists"):
        smoke.run_isolated(smoke.DockerCLI(env), project, None)
    assert json.loads(images.read_text()) == existing
    assert not any("build" in item["args"] or "down" in item["args"] for item in invocations(log))


def optimized_smoke(env: dict, *args: str) -> subprocess.CompletedProcess:
    return subprocess.run(
        [
            sys.executable,
            "-O",
            "-c",
            "from unittest.mock import patch; import compose_smoke; "
            "with_socket = patch('pathlib.Path.is_socket', return_value=True); "
            "with_socket.start(); compose_smoke.main()",
            *args,
        ],
        env={**env, "PYTHONPATH": str(COMPOSE_TESTS)},
        text=True,
        capture_output=True,
        timeout=12,
    )


@pytest.fixture
def process_events(fake_docker, tmp_path):
    env, command_log, _ = fake_docker
    events = tmp_path / "events"
    plugin_lock = tmp_path / "plugin.lock"
    owner_lock = tmp_path / "owner.lock"
    with owner_lock.open("w") as owner:
        fcntl.flock(owner, fcntl.LOCK_EX)
        yield {
            **env,
            "FAKE_EVENTS": str(events),
            "FAKE_PLUGIN_LOCK": str(plugin_lock),
            "FAKE_OWNER_LOCK": str(owner_lock),
        }, command_log, events, plugin_lock
    if plugin_lock.exists():
        wait_for_plugin_exit(plugin_lock)


def wait_for_plugin_exit(plugin_lock: Path) -> None:
    deadline = time.monotonic() + 2
    with plugin_lock.open("r") as active:
        while True:
            try:
                fcntl.flock(active, fcntl.LOCK_SH | fcntl.LOCK_NB)
                return
            except BlockingIOError:
                if time.monotonic() >= deadline:
                    pytest.fail("The synthetic Docker plugin still holds its process lock")
                time.sleep(0.01)


@pytest.mark.parametrize("mode", ["plugin-timeout", "inherited-pipes"])
def test_command_timeout_terminates_plugin_and_reaps_cli(smoke, process_events, mode):
    env, _, events, plugin_lock = process_events
    docker = smoke.DockerCLI({**env, "FAKE_MODE": mode})
    with subprocess.Popen([sys.executable, "-c", "import signal; signal.pause()"],
                          start_new_session=True) as unrelated:
        try:
            with pytest.raises(RuntimeError, match="timed out after 2s"):
                docker.run("plugin-probe", capture=True, timeout=2)
            ready, terminated = events.read_text().splitlines()
            label, parent_pid, _ = ready.split()
            assert label == "plugin-ready"
            assert terminated == "plugin-received-sigterm"
            wait_for_plugin_exit(plugin_lock)
            with pytest.raises(ProcessLookupError):
                os.kill(int(parent_pid), 0)
            assert unrelated.poll() is None
        finally:
            unrelated.kill()


@pytest.mark.parametrize("mode", [
    "interrupt-SIGINT", "interrupt-SIGTERM", "teardown-signal", "teardown-signal-failure",
])
def test_real_signals_preserve_exit_status_and_teardown(process_events, mode):
    env, log, events, _ = process_events
    result = subprocess.run(
        [
            sys.executable, "-O", "-c",
            """
import os
from pathlib import Path
from unittest.mock import patch
import compose_smoke

original = compose_smoke.Interrupts.handle

def observe_signal(self, *args):
    original(self, *args)
    with Path(os.environ["FAKE_EVENTS"]).open("a") as events:
        print("signal-observed", file=events)

def verify_stack(stack, _, *, ci):
    if os.environ["FAKE_MODE"].startswith("interrupt-"):
        stack.up()

with patch.object(Path, "is_socket", return_value=True), \
     patch.object(compose_smoke.Interrupts, "handle", observe_signal), \
     patch.object(compose_smoke, "verify_stack", verify_stack):
    compose_smoke.main()
""",
            "--ci",
        ],
        env={**env, "FAKE_MODE": mode, "PYTHONPATH": str(COMPOSE_TESTS)},
        text=True,
        capture_output=True,
        timeout=20,
    )
    assert result.returncode == 130, result.stderr
    assert "Compose smoke interrupted." in result.stderr
    trace = events.read_text().splitlines()
    if mode.startswith("interrupt-"):
        assert trace[0].startswith("plugin-ready ")
        assert trace[1:] == ["signal-observed", "plugin-received-sigterm", "down-finished"]
    elif mode == "teardown-signal-failure":
        assert trace == ["down-started", "signal-observed"]
        assert "synthetic interrupted down failure" in result.stderr
    else:
        assert trace == ["down-started", "signal-observed", "down-finished"]
    command = invocations(log)[-1]["args"]
    assert command[-2:] == ["down", "--remove-orphans"]
    env_file = Path(command[command.index("--env-file") + 1])
    assert not env_file.parent.exists()


@pytest.mark.parametrize("mode", ["", "cleanup-failure"])
def test_partial_build_under_optimization_keeps_image_references_and_original_error(
    fake_docker,
    mode: str,
) -> None:
    env, log, images = fake_docker
    result = optimized_smoke({**env, "FAKE_MODE": mode}, "--ci")
    assert result.returncode != 0
    assert "synthetic frontend build failure" in result.stderr
    assert "synthetic logs failure" in result.stderr
    if mode:
        assert "synthetic down failure" in result.stderr
    commands = invocations(log)
    builds = [item["args"] for item in commands if "build" in item["args"]]
    assert len(builds) == 2
    for args in builds:
        assert args[args.index("--builder") + 1] == "test-local"
        assert args[args.index("--platform") + 1] in {"linux/arm64", "linux/amd64"}
        assert "--no-cache" not in args
    assert commands[-1]["args"][-2:] == ["down", "--remove-orphans"]
    tags = json.loads(images.read_text())
    (backend_image,) = (value for tag, value in tags.items() if tag.endswith("-backend:latest"))
    assert backend_image == tags["other-project:latest"] == "shared-image"
    assert tags["pre-existing:latest"] == "existing-image"


def test_ci_rejects_enabled_ai_before_building_or_starting_under_optimization(fake_docker) -> None:
    env, log, _ = fake_docker
    result = optimized_smoke({**env, "FAKE_MODE": "unsafe-ai"}, "--ci")
    assert result.returncode == 1
    assert "base Compose configuration to disable AI" in result.stderr
    assert not any("build" in entry["args"] or "up" in entry["args"]
                   for entry in invocations(log))
    assert invocations(log)[-1]["args"][-2:] == ["down", "--remove-orphans"]


def test_ci_rejects_browser_option_without_accessing_docker(fake_docker) -> None:
    env, log, _ = fake_docker
    result = optimized_smoke(env, "--ci", "--browser-output", "unused")
    assert result.returncode == 2
    assert "--browser-output" in result.stderr
    assert not log.exists()


@pytest.mark.parametrize(
    "args, build_count, run_browser",
    [(["--ci"], 2, False), ([], 4, False), (["--browser-output", "report"], 4, True)],
)
def test_smoke_modes(smoke, fake_docker, monkeypatch, args, build_count, run_browser) -> None:
    env, log, _ = fake_docker
    monkeypatch.setattr(sys, "argv", ["compose_smoke.py", *args])
    monkeypatch.setattr(smoke, "isolated_environment", lambda: {**env, "FAKE_MODE": "success"})
    # Stub the service responses. Keep the runner's command construction and
    # project lifecycle on the fake Docker CLI, including the lock probe.
    origin = "http://127.0.0.1:49152"
    monkeypatch.setattr(smoke.Stack, "frontend_origin", lambda _: origin)
    monkeypatch.setattr(smoke.Stack, "inspect", lambda *_: {
        "State": {"Status": "exited", "ExitCode": 0}
    })
    monkeypatch.setattr(smoke, "verify_runtime", lambda *_: None)
    monkeypatch.setattr(smoke, "verify_live_proxy", lambda *_: None)
    monkeypatch.setattr(smoke, "wait_for_proxy", lambda _: None)
    monkeypatch.setattr(smoke.Stack, "backend_python", lambda *_: '{"files":{"app.py":"hash"}}')
    monkeypatch.setattr(smoke, "verify_database_guard", lambda stack: stack.settings)

    def container_id(_, service):
        replacements = sum(
            "--force-recreate" in item["args"] and item["args"][-1] in (service, "--force-recreate")
            for item in invocations(log)
        )
        return f"{service}-{replacements}"

    monkeypatch.setattr(smoke.Stack, "container_id", container_id)
    entry = {
        "id": "sample", "company_name": "Synthetic", "created_at": "2026-01-01",
        "submitted_provenance": None, "analysis": {"summary": "Synthetic result"},
    }

    def save_history(stack, _):
        stack.database.touch()
        return entry

    monkeypatch.setattr(smoke, "save_history", save_history)
    deleted = False

    def request(url, path, *, method="GET", status=200):
        nonlocal deleted
        assert url == origin
        if path == f"{smoke.HISTORY}/sample":
            if method == "DELETE":
                assert status == 204
                deleted = True
                return b""
            if status == 404:
                assert deleted
                return b""
            assert not deleted
            return json.dumps(entry).encode()
        assert path in {smoke.HISTORY, f"{smoke.HISTORY}?limit=20&offset=0"}
        summary = {k: v for k, v in entry.items() if k != "analysis"}
        return json.dumps({"items": [] if deleted else [summary]}).encode()

    monkeypatch.setattr(smoke, "request", request)
    extended_checks = []
    monkeypatch.setattr(smoke, "verify_ai_transition", lambda *_: extended_checks.append("AI"))
    monkeypatch.setattr(
        smoke, "verify_request_envelopes", lambda *_: extended_checks.append("size")
    )
    monkeypatch.setattr(smoke, "verify_proxy_recording", lambda *_: extended_checks.append("proxy"))
    browser_commands = []
    run = smoke.run_command

    def run_command(command, **kwargs):
        assert kwargs["timeout"] > 0
        if command[1:3] == ["-m", "robot"]:
            browser_commands.append(command)
            return subprocess.CompletedProcess(command, 0)
        assert command[0] == "docker"
        return run(command, **kwargs)

    monkeypatch.setattr(smoke, "run_command", run_command)
    smoke.main()

    assert deleted
    ci = args == ["--ci"]
    assert extended_checks == ([] if ci else ["AI", "size", "proxy"])
    assert bool(browser_commands) is run_browser
    if run_browser:
        assert f"FRONTEND_BASE_URL:{origin}" in browser_commands[0]
    commands = [item["args"] for item in invocations(log)]
    builds = [command for command in commands if "build" in command]
    assert len(builds) == build_count
    assert [Path(command[-1]).name for command in builds] == ["backend", "frontend"] * (
        build_count // 2
    )
    assert all(("--no-cache" in command) == (not ci) for command in builds)
    override_commands = [command for command in commands if str(smoke.DESKTOP) in command]
    assert len(override_commands) == 1
    assert override_commands[0][-2:] == ["config", "--quiet"]
    ups = [command for command in commands if "up" in command]
    assert len(ups) == (2 if ci else 5)
    assert all("--no-build" in command and "never" in command for command in ups)
    assert commands[-1][-2:] == ["down", "--remove-orphans"]
    env_file = Path(commands[-1][commands[-1].index("--env-file") + 1])
    assert not env_file.parent.exists()


@pytest.mark.parametrize(
    "filename, content_type, status, body, error",
    [
        ("app.js", "text/javascript", 200, b"export {};", None),
        ("app.js", "application/javascript", 200, b"export {};", None),
        ("app.js", "Application/X-JavaScript; charset=utf-8", 200, b"export {};", None),
        ("app.css", "text/css", 200, b"body {}", None),
        ("app.css", "text/css; charset=UTF-8", 200, b"body {}", None),
        ("app.js", "text/html", 200, b"<html>Fallback</html>", "Unexpected Content-Type"),
        ("app.css", "text/html", 200, b"<html>Fallback</html>", "Unexpected Content-Type"),
        ("app.js", None, 200, b"export {};", "Unexpected Content-Type"),
        ("app.css", "text/plain", 200, b"body {}", "Unexpected Content-Type"),
        ("app.js", "text/javascript", 404, b"Missing", "expected 200, got 404"),
        ("app.css", "text/css", 200, b"", "Empty asset"),
    ],
)
def test_static_asset_checks(smoke, monkeypatch, filename, content_type, status, body, error):
    origin = "http://127.0.0.1:49152"
    index = b'<script src="/assets/app.js"></script><link href="/assets/app.css" rel="stylesheet">'
    responses = {
        "/": (200, "text/html", index),
        "/assets/app.js": (200, "text/javascript", b"export {};"),
        "/assets/app.css": (200, "text/css", b"body {}"),
    }
    responses[f"/assets/{filename}"] = (status, content_type, body)

    def open_asset(req, *, timeout):
        response_status, media_type, data = responses[req.selector]
        headers = HTTPMessage()
        if media_type is not None:
            headers["Content-Type"] = media_type
        response = BytesIO(data)
        if response_status != 200:
            raise HTTPError(req.full_url, response_status, "Synthetic failure", headers, response)
        response.status = response_status
        response.headers = headers
        return response

    monkeypatch.setattr(smoke.HTTP, "open", open_asset)
    if error is None:
        smoke.verify_static_assets(origin)
    else:
        with pytest.raises(RuntimeError, match=error):
            smoke.verify_static_assets(origin)


@pytest.fixture
def history_record(smoke) -> dict:
    submission = smoke.HISTORY_SUBMISSION
    research = submission["request"]
    return {
        "id": "sample", "created_at": "2026-01-01",
        "company_name": research["company_name"],
        "sources": deepcopy(research["sources"]),
        "analysis": deepcopy(submission["analysis"]),
        "submitted_provenance": deepcopy(submission["submitted_provenance"]),
    }


@pytest.mark.parametrize("changed", ["company_name", "submitted_provenance", "extra_detail"])
def test_history_list_requires_summary_contract(smoke, monkeypatch, history_record, changed):
    origin = "http://127.0.0.1:49152"
    stack = smoke.Stack.__new__(smoke.Stack)
    monkeypatch.setattr(stack, "frontend_origin", lambda: origin)
    monkeypatch.setattr(smoke, "wait_for_proxy", lambda _: None)
    summary = {k: v for k, v in history_record.items() if k not in {"sources", "analysis"}}
    if changed == "extra_detail":
        summary["sources"] = history_record["sources"]
    else:
        summary[changed] = None

    def request(_, path):
        assert path == f"{smoke.HISTORY}?limit=20&offset=0"
        return json.dumps({"items": [summary]}).encode()

    monkeypatch.setattr(smoke, "request", request)
    with pytest.raises(RuntimeError, match="history list"):
        stack.expect_entry(history_record)


@pytest.mark.parametrize("phase", ["save", "detail"])
@pytest.mark.parametrize("changed", ["opportunities", "risks", "submitted_provenance",
                                    "source_references", "sources"])
def test_history_record_requires_submitted_contents(
    smoke, monkeypatch, history_record, phase, changed,
):
    origin = "http://127.0.0.1:49152"
    stack = smoke.Stack.__new__(smoke.Stack)
    monkeypatch.setattr(stack, "frontend_origin", lambda: origin)
    monkeypatch.setattr(smoke, "wait_for_proxy", lambda _: None)
    corrupted = deepcopy(history_record)
    if changed == "submitted_provenance":
        corrupted[changed] = None
    elif changed == "sources":
        corrupted[changed].reverse()
    elif changed == "opportunities":
        corrupted["analysis"][changed] = []
    else:
        corrupted["analysis"][changed].reverse()
    summary = {k: v for k, v in history_record.items() if k not in {"sources", "analysis"}}

    def request(_, path, *, method="GET", status=200, payload=None):
        if phase == "save":
            assert path == smoke.HISTORY
            if method == "GET":
                return b'{"items":[]}'
            assert method == "POST" and status == 201 and payload == smoke.HISTORY_SUBMISSION
            return json.dumps(corrupted).encode()
        if path == f"{smoke.HISTORY}?limit=20&offset=0":
            return json.dumps({"items": [summary]}).encode()
        assert path == f"{smoke.HISTORY}/sample"
        return json.dumps(corrupted).encode()

    monkeypatch.setattr(smoke, "request", request)
    if phase == "save":
        with pytest.raises(RuntimeError, match="Unexpected saved entry"):
            smoke.save_history(stack, origin)
    else:
        with pytest.raises(RuntimeError, match="saved entry changed"):
            stack.expect_entry(history_record)


def test_interrupted_compose_work_runs_scoped_cleanup(
    smoke,
    fake_docker,
    monkeypatch,
    tmp_path,
) -> None:
    env, log, _ = fake_docker
    project = tmp_path / "interrupted-project"
    project.mkdir()

    def cancel(*_, **__):
        raise KeyboardInterrupt

    monkeypatch.setattr(smoke, "verify_stack", cancel)
    with pytest.raises(KeyboardInterrupt):
        smoke.run_isolated(smoke.DockerCLI(env), project, None)
    assert invocations(log)[-1]["args"][-2:] == ["down", "--remove-orphans"]


@pytest.mark.parametrize("ci", [False, True])
def test_partial_startup_shuts_down_only_project_and_keeps_images(
    smoke,
    fake_docker,
    tmp_path,
    capfd,
    ci,
) -> None:
    env, log, images = fake_docker
    project = tmp_path / "partial-startup"
    project.mkdir()
    with pytest.raises(RuntimeError, match=r"Docker command failed.*\bup\b"):
        smoke.run_isolated(
            smoke.DockerCLI({**env, "FAKE_MODE": "startup-failure"}), project, None, ci=ci
        )
    diagnostics = capfd.readouterr().err
    assert "synthetic startup failure" in diagnostics
    assert "synthetic container health: unhealthy" in diagnostics
    assert "synthetic logs failure" in diagnostics
    commands = invocations(log)
    assert commands[-1]["args"][-4:] == ["--project-name", project.name, "down", "--remove-orphans"]
    tags = json.loads(images.read_text())
    assert tags["partial-startup-backend:latest"] == tags["partial-startup-frontend:latest"]
    assert tags["other-project:latest"] == "shared-image"
    assert tags["pre-existing:latest"] == "existing-image"
