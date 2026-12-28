#!/usr/bin/env python3
"""check_queue_calls.py — prumo fitness function.

A call to the Celery queue blocks its thread, and on a broker that hangs it blocks for
minutes. Made in async code it stops every request of the API. AST-parses every `.py`
under `backend/app/` and reports:

- outside `app/worker/publish.py`: `.delay`, `.apply_async` and `.send_task`, called or only
  named (`asyncio.to_thread(task.delay, ...)` has no time limit and takes the threads of
  everything else); `AsyncResult`; Celery's `control`; an import of `group`, `chain` or
  `chord`, which publish when they are called;
- outside `app/worker/queue_health.py`: the blocking probes `is_queue_available` and
  `is_worker_alive`. Async code awaits `queue_available` and `worker_alive`;
- `publish_now` inside an `async def`, in a file outside `app/worker/`, or imported under
  another name. It is for the synchronous code of the worker; async code awaits `publish`.

A name written as text (`getattr(task, "delay")`) and an import of a name both count as a use.

A synchronous function has no exception: async code calls it, and it blocks just the same.

It cannot see a name built at run time (`getattr(task, "del" + "ay")`), nor another blocking
call that has nothing to do with Celery. It takes any `x.delay` that is read for a task's:
give a field of your own another name.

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
PROBES = frozenset({"is_queue_available", "is_worker_alive"})
CANVAS = frozenset({"group", "chain", "chord"})
APPS = frozenset({"celery_app", "current_app"})
LOOKUPS = frozenset({"getattr", "attrgetter", "methodcaller"})

PUBLISH_NOW = "publish_now: await app.worker.publish.publish(task, args, kwargs)"
CONTROL = "control.revoke: await app.worker.publish.revoke_job(job_id)"


def _name(node: ast.AST) -> str | None:
    """The last name of `a` or `x.a`; a definition is not a use."""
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


def _blocking(name: str, rel: str) -> str | None:
    """What to say of a use of `name` in the file `rel`, whatever way it is reached."""
    if rel != PUBLISH and name in PUBLISHES:
        return f".{name}: await app.worker.publish.publish(task, args, kwargs)"
    if rel != PUBLISH and name == "AsyncResult":
        return "AsyncResult: await app.worker.publish.read_job(job_id)"
    if rel != PROBES_HOME and name in PROBES:
        return f"{name}: await queue_health.queue_available() or worker_alive()"
    return None


def _imported(node: ast.ImportFrom, in_async: bool, rel: str) -> str | None:
    module = node.module or ""
    if rel != PUBLISH and module == "celery.app.control":
        return CONTROL
    for alias in node.names:
        if module.split(".")[0] == "celery" and alias.name in CANVAS:
            return f"{alias.name}: await app.worker.publish.publish(task, ..., link=...)"
        if alias.name == "publish_now" and alias.asname:
            return PUBLISH_NOW
        if alias.name in PUBLISHES:
            continue  # a task's is `x.delay`
        reason = _blocking(alias.name, rel) or _publish_now(alias.name, in_async, rel)
        if reason is not None:
            return reason
    return None


def _publish_now(name: str, in_async: bool, rel: str) -> str | None:
    if name == "publish_now" and rel != PUBLISH and (in_async or not rel.startswith(WORKER)):
        return PUBLISH_NOW
    return None


def _finding(node: ast.AST, in_async: bool, rel: str) -> str | None:
    if isinstance(node, ast.ImportFrom):
        return _imported(node, in_async, rel)
    if isinstance(node, ast.Call) and _name(node.func) in LOOKUPS:
        for argument in node.args:
            if isinstance(argument, ast.Constant) and isinstance(argument.value, str):
                name = argument.value
                reason = _blocking(name, rel) or _publish_now(name, in_async, rel)
                if reason is not None:
                    return reason
        return None
    name = _name(node)
    if name is None or isinstance(getattr(node, "ctx", None), ast.Store):
        return None
    if rel != PUBLISH and name == "control" and isinstance(node, ast.Attribute):
        if _name(node.value) in APPS:
            return CONTROL
        return None
    if isinstance(node, ast.Name) and name in PUBLISHES:
        return None  # a variable of that name; a task's is `x.delay`
    return _blocking(name, rel) or _publish_now(name, in_async, rel)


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
