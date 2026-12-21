"""The audit read model cannot carry a payload (decision 10)."""

from app.schemas.audit import AuditEntryRead, AuditPageRead

_FORBIDDEN = {"input", "before", "after", "request_id", "token_id", "agent_token_id"}


def test_entry_model_has_no_payload_fields() -> None:
    assert not (_FORBIDDEN & set(AuditEntryRead.model_fields))


def test_page_model_fields() -> None:
    assert set(AuditPageRead.model_fields) == {"items", "total", "limit", "offset"}
