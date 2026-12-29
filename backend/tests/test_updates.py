"""Leaving update requests, and the updater script that serves them."""
import json
import os
import subprocess
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest

from backend import updates

SCRIPT = Path(__file__).parents[2] / "updater" / "update.sh"


@pytest.fixture
def directory(tmp_path, monkeypatch):
    monkeypatch.setenv("PHOSON_UPDATE_DIR", str(tmp_path))
    return tmp_path


def test_updates_need_a_configured_updater(directory, monkeypatch):
    assert not updates.supported()
    (directory / "updater.json").write_text("{}")
    assert updates.supported()
    monkeypatch.delenv("PHOSON_UPDATE_DIR")
    assert not updates.supported()


def test_one_request_at_a_time_and_a_forgotten_one_fails(directory):
    assert updates.request_update("0.2.0")["state"] == "requested"
    with pytest.raises(updates.UpdateInProgress):
        updates.request_update("0.3.0")
    assert json.loads((directory / "request.json").read_text())["version"] == "0.2.0"
    late = datetime.now(UTC) + timedelta(minutes=3)
    assert updates.status(late)["state"] == "failed"


def _git(repo, *args):
    subprocess.run(["git", "-C", str(repo), "-c", "user.name=t", "-c", "user.email=t@example.com", *args],
                   check=True, capture_output=True)


def _release(repo, version):
    (repo / "backend").mkdir(exist_ok=True)
    (repo / "backend" / "pyproject.toml").write_text(f'version = "{version}"\n')
    _git(repo, "add", "-A")
    _git(repo, "commit", "-m", version)
    _git(repo, "tag", f"v{version}")


@pytest.fixture
def installation(tmp_path):
    """A checkout of 0.1.0 whose origin has released 0.2.0, with a fake Docker."""
    origin, install, bin_dir = tmp_path / "origin", tmp_path / "install", tmp_path / "bin"
    origin.mkdir()
    _git(origin, "init", "-b", "main")
    (origin / ".gitignore").write_text("var/\n")
    _release(origin, "0.1.0")
    subprocess.run(["git", "clone", str(origin), str(install)], check=True, capture_output=True)
    _release(origin, "0.2.0")
    update = tmp_path / "update"
    update.mkdir()
    (install / ".env").write_text("POSTGRES_USER=phoson\nPHOSON_VERSION=0.1.0\n")
    bin_dir.mkdir()
    docker = bin_dir / "docker"
    docker.write_text('#!/bin/sh\necho "$@" >> "$DOCKER_LOG"\n'
                      'case " $* " in *" $DOCKER_FAILS "*) exit 1 ;; *" --services "*) echo server ;; esac\n')
    docker.chmod(0o755)

    def run(version, fails="nothing"):
        (update / "request.json").write_text(json.dumps({"version": version}))
        env = {**os.environ, "PATH": f"{bin_dir}:{os.environ['PATH']}",
               "DOCKER_LOG": str(tmp_path / "docker.log"), "DOCKER_FAILS": fails,
               "PHOSON_DIR": str(install), "UPDATE_DIR": str(update)}
        subprocess.run(["sh", str(SCRIPT), "once"], env=env, capture_output=True, timeout=60)
        status = json.loads((update / "status.json").read_text())
        installed = (install / "backend" / "pyproject.toml").read_text()
        log = tmp_path / "docker.log"
        return status, installed, log.read_text() if log.exists() else ""

    return run


def test_the_updater_backs_up_pulls_and_restarts(installation, tmp_path):
    status, installed, log = installation("0.2.0")
    assert status["state"] == "succeeded", status
    assert '"0.2.0"' in installed
    assert log.index("pg_dump") < log.index(" pull ") < log.index(" up -d --no-build server")
    assert " run -d --rm --no-deps updater replace" in log
    assert "PHOSON_VERSION=0.2.0" in (tmp_path / "install" / ".env").read_text()


@pytest.mark.parametrize("url,removed", [("http://host.docker.internal:8765", True), ("http://sandbox:8765", False),
                                         ("http://sandbox:8765 # or http://host.docker.internal:8765", False)])
def test_a_sandbox_container_left_behind_is_removed(installation, tmp_path, url, removed):
    env = tmp_path / "install" / ".env"
    env.write_text(env.read_text() + f"SANDBOX_URL={url}\n")
    log = tmp_path / "docker.log"
    environment = {**os.environ, "PATH": f"{tmp_path / 'bin'}:{os.environ['PATH']}", "DOCKER_LOG": str(log),
                   "DOCKER_FAILS": "nothing", "PHOSON_DIR": str(tmp_path / "install"), "UPDATE_DIR": str(tmp_path / "update")}
    # It hands the folder to the server's user, which only root may do.
    chown = tmp_path / "bin" / "chown"
    chown.write_text("#!/bin/sh\n")
    chown.chmod(0o755)
    # The service waits for requests forever; what it does on start happens first.
    with pytest.raises(subprocess.TimeoutExpired):
        subprocess.run(["sh", str(SCRIPT), "serve"], env=environment, capture_output=True, timeout=3)
    assert (log.exists() and " rm --stop --force sandbox" in log.read_text()) is removed


def test_a_failed_download_leaves_the_previous_version(installation, tmp_path):
    status, installed, log = installation("0.2.0", fails="pull")
    assert status["state"] == "failed"
    assert '"0.1.0"' in installed
    assert " up -d" not in log
    # Still on its branch, so `git pull` keeps working.
    head = subprocess.run(["git", "-C", str(tmp_path / "install"), "branch", "--show-current"], capture_output=True, text=True)
    assert head.stdout.strip() == "main"


@pytest.mark.parametrize("version", ["0.0.9", "0.1.0", "9.9.9", "main; rm -rf /"])
def test_the_updater_refuses_what_is_not_a_newer_release(installation, version):
    status, installed, log = installation(version)
    assert status["state"] == "failed"
    assert '"0.1.0"' in installed
    assert " up -d" not in log
