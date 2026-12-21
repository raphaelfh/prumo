from uuid import uuid4

from app.api.mcp.errors import McpErrorCode
from app.api.mcp.tools._ai_run_errors import start_error
from app.services.extraction_batch_service import BatchScopeError


def test_a_scope_refusal_is_plan_stale_naming_the_articles_change() -> None:
    error = start_error(BatchScopeError("left", left_scope=(uuid4(),)), None)
    assert error is not None and error.code is McpErrorCode.PLAN_STALE
    assert error.extras["changes"] == ["articles"]


def test_an_ownership_refusal_stays_not_found() -> None:
    error = start_error(BatchScopeError("outside the project"), None)
    assert error is not None and error.code is McpErrorCode.NOT_FOUND
