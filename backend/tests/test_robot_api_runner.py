import importlib.util
import subprocess
from pathlib import Path
from unittest.mock import Mock, call

import pytest

_RUNNER_PATH = Path(__file__).resolve().parents[2] / "tests" / "robot" / "run_api.py"
_SPEC = importlib.util.spec_from_file_location("robot_api_runner", _RUNNER_PATH)
assert _SPEC is not None and _SPEC.loader is not None
runner = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(runner)


@pytest.fixture
def isolated_processes(monkeypatch: pytest.MonkeyPatch):
    server = Mock(spec=subprocess.Popen)
    server.poll.return_value = None
    robot = Mock(spec=subprocess.Popen)
    robot.poll.return_value = None

    listener = Mock()
    listener.fileno.return_value = 10
    listener.getsockname.return_value = ("127.0.0.1", 49152)
    socket_context = Mock()
    socket_context.__enter__ = Mock(return_value=listener)
    socket_context.__exit__ = Mock(return_value=False)

    def simulate_migration(_arguments, *, cwd, env, check, timeout):
        assert env["INVESTAGENT_AI_PROVIDER"] == "disabled"
        Path(env["INVESTAGENT_DATABASE_PATH"]).touch()

    def confirm_ready(process, origin):
        assert process is server
        assert origin == "http://127.0.0.1:49152"
        socket_context.__exit__.assert_called_once()

    monkeypatch.setattr(runner.socket, "socket", Mock(return_value=socket_context))
    monkeypatch.setattr(runner.subprocess, "run", Mock(side_effect=simulate_migration))
    spawn = Mock(side_effect=[server, robot])
    monkeypatch.setattr(runner.subprocess, "Popen", spawn)
    monkeypatch.setattr(runner, "wait_until_ready", confirm_ready)
    return server, robot, spawn, socket_context


def test_reaps_robot_and_removes_database_if_api_exits_after_readiness(
    tmp_path: Path, isolated_processes
) -> None:
    server, robot, spawn, _ = isolated_processes

    def wait_then_observe_api_exit(*, timeout):
        if timeout <= 0.2:
            server.poll.return_value = 17
            raise subprocess.TimeoutExpired("robot", timeout)
        return 0

    robot.wait.side_effect = wait_then_observe_api_exit
    with pytest.raises(RuntimeError, match=r"API exited during acceptance \(17\)"):
        runner.run_acceptance(tmp_path, None)

    assert spawn.call_args_list[0].kwargs["pass_fds"] == (10,)
    assert spawn.call_args_list[1].kwargs.get("pass_fds") is None
    database_path = Path(spawn.call_args_list[0].kwargs["env"]["INVESTAGENT_DATABASE_PATH"])
    assert not database_path.parent.exists()
    robot.terminate.assert_called_once()
    assert robot.wait.call_args_list[-1] == call(timeout=10)
    server.terminate.assert_not_called()


def test_server_spawn_failure_closes_socket_and_removes_database(
    tmp_path: Path, isolated_processes
) -> None:
    _, _, spawn, socket_context = isolated_processes
    spawn.side_effect = OSError("Synthetic spawn failure")

    with pytest.raises(OSError, match="Synthetic spawn failure"):
        runner.run_acceptance(tmp_path, None)

    socket_context.__exit__.assert_called_once()
    assert spawn.call_count == 1
    assert not Path(spawn.call_args.kwargs["env"]["INVESTAGENT_DATABASE_PATH"]).parent.exists()


@pytest.mark.parametrize("completion", ["success", "failure", "interrupt", "deadline"])
def test_acceptance_reaps_both_children(
    tmp_path: Path, isolated_processes, monkeypatch: pytest.MonkeyPatch, completion: str
) -> None:
    server, robot, spawn, _ = isolated_processes

    if completion == "deadline":
        monkeypatch.setattr(runner, "ROBOT_TIMEOUT_SECONDS", 0)
        robot.wait.side_effect = [subprocess.TimeoutExpired("robot", 10), -9]
        with pytest.raises(RuntimeError, match="acceptance exceeded"):
            runner.run_acceptance(tmp_path, None)
        robot.kill.assert_called_once()
        assert robot.wait.call_args_list == [call(timeout=10), call()]
    elif completion == "interrupt":
        robot.wait.side_effect = [KeyboardInterrupt, -15]
        with pytest.raises(KeyboardInterrupt):
            runner.run_acceptance(tmp_path, None)
        robot.terminate.assert_called_once()
    else:
        status = 0 if completion == "success" else 1

        def finish_robot(*, timeout):
            robot.poll.return_value = status
            return status

        robot.wait.side_effect = finish_robot
        assert runner.run_acceptance(tmp_path, None) == status
        robot.terminate.assert_not_called()

    server.terminate.assert_called_once()
    server.wait.assert_called_once_with(timeout=10)
    assert not Path(spawn.call_args.kwargs["env"]["INVESTAGENT_DATABASE_PATH"]).parent.exists()
