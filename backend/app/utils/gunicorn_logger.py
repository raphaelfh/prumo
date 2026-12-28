"""gunicorn's own lines as JSON: ``--logger-class app.utils.gunicorn_logger.JsonLogger``.

The master never loads the app, so ``configure_logging`` does not run there. In the worker
it does, at the start of the app. Until then uvicorn uses the handler given here, and the
root has it too: importing the MCP server gives a root without one a Rich handler.
"""

from __future__ import annotations

import logging

from gunicorn.config import Config
from gunicorn.glogging import Logger

from app.utils.json_logs import json_handler

#: Loaded by its name, from the boot command in the Dockerfile.
__all__ = ["JsonLogger"]


class JsonLogger(Logger):  # type: ignore[misc]  # gunicorn has no types
    def setup(self, cfg: Config) -> None:
        super().setup(cfg)
        handler = json_handler()
        self.error_log.handlers = [handler]
        logging.getLogger().handlers = [handler]
