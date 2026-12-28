"""Canary for scripts/fitness/check_queue_calls.py.

Plants each way back to the event loop in a temp repo root and asserts the check exits 1.
Without this, a change that breaks the AST walker would lie green.
"""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[4]
CHECK = REPO_ROOT / "scripts" / "fitness" / "check_queue_calls.py"


def _run(*args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(CHECK), *args], capture_output=True, text=True, timeout=60
    )


def _plant(root: Path, rel: str, body: str) -> subprocess.CompletedProcess[str]:
    path = root / "backend/app" / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(body)
    return _run("--repo-root", str(root))


@pytest.mark.parametrize(
    ("body", "named"),
    [
        ("async def f():\n    task.delay(1)\n", ".delay"),
        ("async def f():\n    task.apply_async(args=(1,), retry=False)\n", ".apply_async"),
        ("async def f():\n    celery_app.send_task('x')\n", ".send_task"),
        ("async def f():\n    await asyncio.to_thread(task.delay, 1)\n", ".delay"),
        ("def kick():\n    task.delay(1)\n", ".delay"),
        ("async def f():\n    return AsyncResult(job).state\n", "AsyncResult"),
        ("async def f():\n    celery_app.control.revoke(job)\n", "control.revoke"),
        ("async def f():\n    return is_queue_available()\n", "is_queue_available"),
        ("async def f():\n    return queue_health.is_worker_alive()\n", "is_worker_alive"),
        ("async def f():\n    publish_now(task)\n", "publish_now"),
        ("def f():\n    publish_now(task)\n", "publish_now"),
        ("async def f():\n    getattr(task, 'delay')(1)\n", ".delay"),
        ("async def f():\n    methodcaller('delay', 1)(task)\n", ".delay"),
        ("async def f():\n    c = celery_app.control\n    c.revoke(job)\n", "control"),
        ("async def f():\n    from celery.app.control import Control\n", "control"),
        ("async def f():\n    from celery.result import AsyncResult as R\n", "AsyncResult"),
        ("async def f():\n    from x import is_queue_available as up\n", "is_queue_available"),
        ("async def f():\n    from x import publish_now as send\n", "publish_now"),
        ("async def f():\n    from celery import group\n", "group"),
    ],
)
def test_fires_on_a_blocking_call(tmp_path: Path, body: str, named: str) -> None:
    proc = _plant(tmp_path, "services/planted.py", body)
    assert proc.returncode == 1, proc.stdout + proc.stderr
    assert "backend/app/services/planted.py:2" in proc.stdout
    assert named in proc.stdout


def test_fires_on_a_renamed_publish_now_in_the_worker(tmp_path: Path) -> None:
    """Under another name the check could not tell where it is called."""
    proc = _plant(tmp_path, "worker/tasks/planted.py", "from x import publish_now as send\n")
    assert proc.returncode == 1, proc.stdout + proc.stderr


def test_fires_on_publish_now_in_async_worker_code(tmp_path: Path) -> None:
    body = "def task():\n    async def run():\n        publish_now(other)\n"
    proc = _plant(tmp_path, "worker/tasks/planted.py", body)
    assert proc.returncode == 1, proc.stdout + proc.stderr
    assert "planted.py:3" in proc.stdout


@pytest.mark.parametrize(
    ("rel", "body"),
    [
        ("services/ok.py", "async def f(retry_delay):\n    await publish(task, (retry_delay,))\n"),
        ("services/ok.py", "async def f():\n    return await queue_health.queue_available()\n"),
        ("services/ok.py", "async def f():\n    settings.delay_seconds, run.revoke()\n"),
        ("worker/tasks/ok.py", "def task():\n    publish_now(other)\n"),
        ("worker/tasks/ok.py", "from app.worker.publish import publish_now\n"),
        ("services/ok.py", "def f(self, trial):\n    self.delay = trial.arms.control\n"),
        ("services/ok.py", "from itertools import chain\nFIELDS = getattr(x, 'group')\n"),
        ("worker/publish.py", "def publish_now(task):\n    task.apply_async()\n"),
        ("worker/queue_health.py", "def is_queue_available():\n    return is_worker_alive()\n"),
    ],
)
def test_clean_code_passes(tmp_path: Path, rel: str, body: str) -> None:
    proc = _plant(tmp_path, rel, body)
    assert proc.returncode == 0, proc.stdout + proc.stderr


def test_a_scan_that_cannot_be_trusted_is_not_green(tmp_path: Path) -> None:
    assert _run("--repo-root", str(tmp_path)).returncode == 2
    assert _plant(tmp_path, "services/broken.py", "def f(:\n").returncode == 2
