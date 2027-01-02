"""Golden wire-shape tests for the typed response payloads (ADR 0008).

They pin the wire format each model serializes to, so a change of types
can never silently alter what the frontend receives.
"""

from app.schemas.zotero import (
    SaveCredentialsResponse,
    TestConnectionResponse,
)


class TestZoteroActionWire:
    def test_save_credentials_shape(self) -> None:
        wire = SaveCredentialsResponse.model_validate({"integration_id": "abc"}).model_dump()
        assert wire == {"integration_id": "abc"}

    def test_connection_failure_shape(self) -> None:
        wire = TestConnectionResponse.model_validate(
            {"success": False, "problem": "key_refused"}
        ).model_dump()
        assert wire["success"] is False
        assert wire["problem"] == "key_refused"
