"""THE way to the Celery queue: publish a task, read a job, cancel a job.

Each is a blocking network call, so async code awaits the functions here
(``scripts/fitness/check_queue_calls.py``). A publish takes a connection of its own whose
every step has a time limit, and is tried once: Celery's default waits for minutes on a
broker that accepts and then says nothing, and tries again, which can queue the work twice.
A worker does try again: no request waits there, and a restart of the broker must not stop
a batch.
"""

from __future__ import annotations

import asyncio
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from types import SimpleNamespace
from typing import Any
from uuid import uuid4

from celery import Task
from celery.app.control import Control
from celery.states import READY_STATES
from kombu import Connection, Producer
from kombu.exceptions import OperationalError

from app.worker.celery_app import celery_app
from app.worker.off_loop import QueueNotAnsweringError, off_loop

#: Per step of a publish, on a connection of its own. ``max_retries``: of the connection.
_ONE_TRY = {"socket_connect_timeout": 1.0, "socket_timeout": 1.0, "max_retries": 0}
#: Seconds between the tries of a publish made inside a task.
_WORKER_PAUSES = (1, 2, 4, 8)


def _connection() -> Connection:
    return celery_app.connection_for_write(transport_options=_ONE_TRY)


def publish_now(
    task: Task[Any, Any],
    args: Sequence[Any] = (),
    kwargs: Mapping[str, Any] | None = None,
    **options: Any,
) -> str:
    """Publish from synchronous worker code; the id of the job. Raises what the broker raises.

    Async code awaits ``publish``: on a running event loop this refuses.
    """
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        pass
    else:
        raise RuntimeError("publish_now would block the event loop: await publish instead")
    job_id = str(options.pop("task_id", None) or uuid4())
    # Celery subscribes to a task's result before it publishes the task, over a connection
    # with no such limits. Nobody here waits on a result: the status routes read it. The
    # backend is one per thread. ``setattr`` for vulture: only Celery calls it.
    setattr(celery_app.backend, "on_task_call", lambda *_args: None)  # noqa: B010
    with _connection() as connection:
        task.apply_async(
            args=tuple(args),
            kwargs=dict(kwargs or {}),
            task_id=job_id,
            **{**options, "connection": connection, "retry": False},
        )
    return job_id


async def publish(
    task: Task[Any, Any],
    args: Sequence[Any] = (),
    kwargs: Mapping[str, Any] | None = None,
    **options: Any,
) -> str:
    """Publish without holding the event loop; the id of the job.

    Raises what the broker raises, or ``QueueNotAnsweringError``. After either the message
    may still arrive: the task must bear that, whatever the caller stored about the failure.
    Inside a task it is tried again, under the same id, before it raises.
    """
    options["task_id"] = options.get("task_id") or str(uuid4())
    for pause in _WORKER_PAUSES if celery_app.current_worker_task is not None else ():
        try:
            return await off_loop(publish_now, task, args, kwargs, **options)
        except (OperationalError, QueueNotAnsweringError):
            await asyncio.sleep(pause)
    return await off_loop(publish_now, task, args, kwargs, **options)


@dataclass(frozen=True)
class Job:
    """A job as the result store has it; ``result`` only once it is over."""

    state: str
    result: Any


def _read_now(job_id: str) -> Job:
    from celery.result import AsyncResult

    found: Any = AsyncResult(job_id, app=celery_app)
    state = found.state
    return Job(state=state, result=found.result if state in READY_STATES else None)


async def read_job(job_id: str) -> Job:
    """The state of a job; ``QueueNotAnsweringError`` (503) when it cannot be read."""
    try:
        return await off_loop(_read_now, job_id)
    except QueueNotAnsweringError:
        raise
    except Exception as exc:
        raise QueueNotAnsweringError from exc


class _OneTryProducer(Producer):
    """Celery's mailbox publishes with ``retry=True``: a second wait on a broker that hangs."""

    def publish(self, *args: Any, **options: Any) -> Any:
        return super().publish(*args, **{**options, "retry": False})


def _revoke_now(job_id: str) -> None:
    control: Any = Control(celery_app)
    with _connection() as connection:
        pool = SimpleNamespace(acquire=lambda: _OneTryProducer(connection, auto_declare=False))
        setattr(control.mailbox, "producer_pool", pool)  # noqa: B010
        control.revoke(job_id, terminate=True, connection=connection)


async def revoke_job(job_id: str) -> None:
    """Cancel a job; ``QueueNotAnsweringError`` (503) when the workers could not be told."""
    try:
        await off_loop(_revoke_now, job_id)
    except QueueNotAnsweringError:
        raise
    except Exception as exc:
        raise QueueNotAnsweringError from exc
