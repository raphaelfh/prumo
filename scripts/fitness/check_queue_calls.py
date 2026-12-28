#!/usr/bin/env python3
"""check_queue_calls.py — prumo fitness function.

A call to the Celery queue blocks its thread, and on a broker that hangs it blocks for
minutes. Made in async code it stops every request of the API. AST-parses every `.py`
under `backend/app/` and reports:

- outside `app/worker/publish.py`: `.delay`, `.apply_async` and `.send_task`, called or only
  named (`asyncio.to_thread(task.delay, ...)` has no time limit and takes the threads of
  everything else); `AsyncResult`; `control.revoke` and `control.broadcast`;
- outside `app/worker/queue_health.py`: the blocking probes `is_queue_available` and
  `is_worker_alive`. Async code awaits `queue_available` and `worker_alive`;
- `publish_now` inside an `async def`, or in a file outside `app/worker/`. It is for the
  synchronous code of the worker; async code awaits `publish`.

A synchronous function has no exception: async code calls it, and it blocks just the same.

It cannot see a name built at run time (`getattr(task, "del" + "ay")`), an aliased import of
a probe or of `publish_now`, nor another blocking call that has nothing to do with Celery.

Exit codes: 0 clean | 1 a call outside its module | 2 the scan cannot be trusted — no
files, or one does not parse.
"""

from __future__ import annotations

import argparse
import ast
import sys
from collections.abc import Iterator
from pathlib import Path

DEFAULT_REPO_ROOT = Path(__file__).resolve().parent.parent.parent
APP_ROOT = "backend/app"
WORKER = f"{APP_ROOT}/worker/"
PUBLISH = f"{WORKER}publish.py"
PROBES_HOME = f"{WORKER}queue_health.py"

PUBLISHES = frozenset({"delay", "apply_async", "send_task"})
CONTROLS = frozenset({"revoke", "broadcast"})
PROBES = frozenset({"is_queue_available", "is_worker_alive"})


def _name(node: ast.AST) -> str | None:
    """The last name of `a`, `x.a` or `import a`; a definition is not a use."""
    if isinstance(node, ast.Attribute):
        return node.attr
    if isinstance(node, ast.Name):
        return node.id
    return None


def _uses(node: ast.AST, in_async: bool = False) -> Iterator[tuple[ast.AST, bool]]:
    """Every node, with whether an `async def` holds it."""
    in_async = in_async or isinstance(node, ast.AsyncFunctionDef)
    for child in ast.iter_child_nodes(node):
        yield child, in_async
        yield from _uses(child, in_async)


def _finding(node: ast.AST, in_async: bool, rel: str) -> str | None:
    name = _name(node)
    if name is None:
        return None
    if rel != PUBLISH:
        if isinstance(node, ast.Attribute) and name in PUBLISHES:
            return f".{name}: await app.worker.publish.publish(task, args, kwargs)"
        if name == "AsyncResult":
            return "AsyncResult: await app.worker.publish.read_job(job_id)"
        if isinstance(node, ast.Attribute) and name in CONTROLS and _name(node.value) == "control":
            return f"control.{name}: await app.worker.publish.revoke_job(job_id)"
    if rel != PROBES_HOME and name in PROBES:
        return f"{name}: await queue_health.queue_available() or worker_alive()"
    if name == "publish_now" and rel != PUBLISH and (in_async or not rel.startswith(WORKER)):
        return "publish_now: await app.worker.publish.publish(task, args, kwargs)"
    return None


def scan(root: Path) -> list[str]:
    paths = sorted((root / APP_ROOT).rglob("*.py"))
    if not paths:
        raise ValueError(f"no .py file under {APP_ROOT}")
    findings: list[str] = []
    for path in paths:
        rel = path.relative_to(root).as_posix()
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        for node, in_async in _uses(tree):
            reason = _finding(node, in_async, rel)
            if reason is not None:
                findings.append(f"{rel}:{getattr(node, 'lineno', 0)}  {reason}")
    return findings


def main(argv: list[str]) -> int:
    p = argparse.ArgumentParser(description="prumo Celery calls off the event loop")
    p.add_argument("--repo-root", default=None)
    args = p.parse_args(argv)
    root = Path(args.repo_root).resolve() if args.repo_root else DEFAULT_REPO_ROOT

    try:
        findings = scan(root)
    except (SyntaxError, UnicodeDecodeError, ValueError) as exc:
        print(f"check_queue_calls.py: ERROR {exc}", file=sys.stderr)
        return 2
    if not findings:
        print("check_queue_calls.py: OK")
        return 0
    print(f"check_queue_calls.py: FAIL ({len(findings)} violations)")
    print("A call to the queue blocks its thread: on the event loop, every request waits.")
    for finding in findings:
        print(f"  {finding}")
    return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
