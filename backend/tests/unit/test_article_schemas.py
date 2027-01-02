"""Validation tests for ``app.schemas.article``.

Pure Pydantic v2 validation: no DB, no async, no fixtures. These pin
numeric bounds, Literal members, and the camelCase wire shape — the
alias drift class that has caused production incidents in this repo.
"""

from datetime import datetime
from types import SimpleNamespace
from uuid import uuid4

import pytest
from pydantic import ValidationError

from app.schemas.article import (
    ArticleFileResponse,
    ConfirmUploadRequest,
)

PROJECT_ID = uuid4()
ARTICLE_ID = uuid4()
FILE_ID = uuid4()


# =================== ArticleFileResponse ===================


def _file_response_attrs() -> SimpleNamespace:
    return SimpleNamespace(
        id=FILE_ID,
        project_id=PROJECT_ID,
        article_id=ARTICLE_ID,
        file_type="pdf",
        storage_key="key/abc.pdf",
        original_filename="abc.pdf",
        bytes=1024,
        file_role="MAIN",
        extraction_status="pending",
        extraction_error=None,
        extracted_at=None,
        has_text=False,
        created_at=datetime(2026, 1, 1),
        updated_at=datetime(2026, 1, 2),
    )


class TestArticleFileResponse:
    def test_from_attributes(self) -> None:
        model = ArticleFileResponse.model_validate(_file_response_attrs())
        assert model.id == FILE_ID
        assert model.file_role == "MAIN"

    def test_defaults(self) -> None:
        attrs = _file_response_attrs()
        del attrs.extraction_status
        del attrs.has_text
        model = ArticleFileResponse.model_validate(attrs)
        assert model.extraction_status == "pending"
        assert model.has_text is False

    def test_dump_by_alias_emits_camel_case(self) -> None:
        wire = ArticleFileResponse.model_validate(_file_response_attrs()).model_dump(by_alias=True)
        assert "projectId" in wire
        assert "articleId" in wire
        assert "fileRole" in wire
        assert "extractionStatus" in wire
        assert "hasText" in wire
        assert "createdAt" in wire


# =================== ConfirmUploadRequest ===================


class TestConfirmUploadRequest:
    def _kw(self, **kw: object) -> dict[str, object]:
        base: dict[str, object] = {
            "articleId": str(ARTICLE_ID),
            "storageKey": "key/abc.pdf",
            "originalFilename": "abc.pdf",
            "contentType": "application/pdf",
            "bytes": 2048,
        }
        base.update(kw)
        return base

    def test_valid_default_role(self) -> None:
        model = ConfirmUploadRequest(**self._kw())
        assert model.file_role == "MAIN"
        assert model.bytes == 2048

    def test_invalid_role_rejected(self) -> None:
        with pytest.raises(ValidationError):
            ConfirmUploadRequest(**self._kw(fileRole="NOPE"))

    def test_bytes_required(self) -> None:
        kw = self._kw()
        del kw["bytes"]
        with pytest.raises(ValidationError):
            ConfirmUploadRequest(**kw)

    def test_bytes_coerced_from_int_string(self) -> None:
        model = ConfirmUploadRequest(**self._kw(bytes="2048"))
        assert model.bytes == 2048

    def test_dump_by_alias_emits_camel_case(self) -> None:
        wire = ConfirmUploadRequest(**self._kw()).model_dump(by_alias=True)
        assert "articleId" in wire
        assert "storageKey" in wire
        assert "originalFilename" in wire
        assert "contentType" in wire
        assert "fileRole" in wire
        assert "bytes" in wire
