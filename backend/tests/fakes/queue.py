"""What a test puts in place of a task's ``apply_async``, so that no broker is reached."""

from __future__ import annotations

from collections.abc import Callable
from typing import Any


def published(task: Callable[..., Any]) -> Callable[..., Any]:
    """An ``apply_async`` that calls ``task`` with the arguments the worker would get.

    ``app.worker.publish`` calls it in a thread, as it calls the real one.
    """

    def apply_async(*, args: Any, kwargs: Any, **_options: Any) -> Any:
        return task(*args, **kwargs)

    return apply_async
