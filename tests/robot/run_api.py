"""Run API acceptance against a freshly migrated database on an owned socket."""

import argparse
import json
import os
import signal
import socket
import subprocess
import sys
import time
from contextlib import ExitStack
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.error import URLError
from urllib.request import ProxyHandler, build_opener

ROOT = Path(__file__).resolve().parents[2]
BACKEND = ROOT / "backend"
BACKEND_PYTHON = BACKEND / ".venv" / "bin" / "python"
ROBOT_TIMEOUT_SECONDS = 120


def wait_until_ready(server: subprocess.Popen, origin: str) -> None:
    opener = build_opener(ProxyHandler({}))
    deadline = time.monotonic() + 20
    while time.monotonic() < deadline:
        if server.poll() is not None:
            raise RuntimeError(f"Isolated API exited during startup ({server.returncode}).")
        try:
            with opener.open(f"{origin}/api/v1/health", timeout=1) as response:
                if json.load(response)["status"] == "ok":
                    break
        except (URLError, TimeoutError):
            time.sleep(0.1)
    else:
        raise RuntimeError("Isolated API health endpoint did not become ready.")

    checks = {
        "/api/v1/ai/status": {"status": "disabled", "model": None},
        "/api/v1/research/history?limit=1": {"items": [], "limit": 1, "offset": 0},
    }
    for endpoint, expected in checks.items():
        try:
            with opener.open(f"{origin}{endpoint}", timeout=2) as response:
                if json.load(response) == expected:
                    continue
        except (URLError, TimeoutError, ValueError):
            pass
        raise RuntimeError("Isolated API did not report disabled AI and empty migrated history.")


def stop_process(process: subprocess.Popen) -> None:
    if process.poll() is not None:
        return
    process.terminate()
    try:
        process.wait(timeout=10)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait()


def wait_for_robot(server: subprocess.Popen, robot: subprocess.Popen) -> int:
    deadline = time.monotonic() + ROBOT_TIMEOUT_SECONDS
    while True:
        if (exit_code := server.poll()) is not None:
            raise RuntimeError(f"Isolated API exited during acceptance ({exit_code}).")
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise RuntimeError(f"Robot API acceptance exceeded {ROBOT_TIMEOUT_SECONDS} seconds.")
        try:
            result = robot.wait(timeout=min(remaining, 0.2))
        except subprocess.TimeoutExpired:
            continue
        if (exit_code := server.poll()) is not None:
            raise RuntimeError(f"Isolated API exited during acceptance ({exit_code}).")
        return result


def run_acceptance(output_dir: Path, suite: str | None) -> int:
    with TemporaryDirectory(prefix="investagent-robot-api-") as directory:
        database_path = Path(directory) / "history.sqlite3"
        environment = {
            key: value for key, value in os.environ.items() if not key.startswith("UVICORN_")
        }
        environment.pop("ROBOT_OPTIONS", None)
        environment.update(
            INVESTAGENT_DATABASE_PATH=str(database_path),
            INVESTAGENT_AI_PROVIDER="disabled",
            NO_PROXY="127.0.0.1",
            no_proxy="127.0.0.1",
        )
        subprocess.run(
            [str(BACKEND_PYTHON), "-m", "alembic", "upgrade", "head"],
            cwd=BACKEND,
            env=environment,
            check=True,
            timeout=30,
        )
        if not database_path.is_file():
            raise RuntimeError("Migration did not create the isolated test database.")

        # Pass the bound socket directly to Uvicorn. No other listener can claim
        # this address between port selection, startup, and the Robot run.
        with ExitStack() as processes:
            with socket.socket() as listener:
                listener.bind(("127.0.0.1", 0))
                origin = f"http://127.0.0.1:{listener.getsockname()[1]}"
                descriptor = listener.fileno()
                server = subprocess.Popen(
                    [
                        str(BACKEND_PYTHON),
                        "-m",
                        "uvicorn",
                        "investagent.main:app",
                        "--fd",
                        str(descriptor),
                        "--workers",
                        "1",
                        "--no-access-log",
                    ],
                    cwd=BACKEND,
                    env=environment,
                    pass_fds=(descriptor,),
                )
                processes.callback(stop_process, server)
            wait_until_ready(server, origin)
            robot_options = ["--suite", suite] if suite else []
            robot = subprocess.Popen(
                [
                    sys.executable,
                    "-m",
                    "robot",
                    "--outputdir",
                    str(output_dir),
                    "--variable",
                    f"API_BASE_URL:{origin}",
                    "--variable",
                    f"ISOLATED_HISTORY_API_BASE_URL:{origin}",
                    *robot_options,
                    "tests/robot/suites/api",
                ],
                cwd=ROOT,
                env=environment,
            )
            processes.callback(stop_process, robot)
            return wait_for_robot(server, robot)


def _interrupt(_signum: int, _frame: object) -> None:
    raise KeyboardInterrupt


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--outputdir", type=Path, default=ROOT / "test-results" / "api")
    parser.add_argument("--suite", help="Run a single Robot suite, such as History.")
    args = parser.parse_args()
    signal.signal(signal.SIGTERM, _interrupt)
    try:
        return run_acceptance(args.outputdir.resolve(), args.suite)
    except KeyboardInterrupt:
        print("Robot API acceptance interrupted.", file=sys.stderr)
        return 130
    except RuntimeError as error:
        print(error, file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
