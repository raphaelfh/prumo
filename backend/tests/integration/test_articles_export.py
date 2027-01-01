"""What the Articles export holds, on real Postgres: the references, where each article stands in
screening, and the files it has in the zip."""

from __future__ import annotations

import csv
import io
import re
import zipfile
from typing import Any
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.article import ArticleFile
from app.services.articles_export_service import ArticlesExportService
from tests.integration.conftest import SEED
from tests.integration.helpers.screening_fixtures import (
    add_decision,
    enroll_articles,
    make_screening_article,
    remove_duplicate,
    set_policy,
)
from tests.integration.helpers.shared_fixtures import make_project

MANAGER = SEED.primary_profile


def _storage(missing: str = "") -> AsyncMock:
    async def download(_bucket: str, key: str) -> bytes:
        if key == missing:
            raise OSError("no such file")
        return key.encode()

    return AsyncMock(
        download=AsyncMock(side_effect=download),
        get_signed_url=AsyncMock(return_value="https://example.com/export"),
    )


def _service(db: AsyncSession, storage: AsyncMock | None = None) -> ArticlesExportService:
    return ArticlesExportService(db=db, user_id=str(MANAGER), storage=storage or _storage())


def _table(content: bytes) -> list[dict[str, str]]:
    return list(csv.DictReader(io.StringIO(content.decode("utf-8-sig"))))


async def _add_file(
    db: AsyncSession, project_id: UUID, article_id: UUID, name: str, role: str = "MAIN"
) -> str:
    key = f"{project_id}/{article_id}/{name}"
    db.add(
        ArticleFile(
            project_id=project_id,
            article_id=article_id,
            file_type="pdf",
            storage_key=key,
            original_filename=name,
            file_role=role,
        )
    )
    await db.flush()
    return key


@pytest.fixture
async def project(db_session: AsyncSession) -> dict[str, Any]:
    """Four articles: excluded, waiting, a removed copy of the first, and one without a PDF."""
    db = db_session
    project_id = await make_project(db)
    told: dict[str, Any] = {"authors": ["Gonçalves, R"], "publication_year": 2021}
    made = [
        await make_screening_article(
            db, project_id, title="Ação em saúde", volume="22", pages="220-228", **told
        ),
        await make_screening_article(db, project_id, title="Ação em saúde", **told),
        await make_screening_article(db, project_id, title="A copy"),
        await make_screening_article(db, project_id, title="No file"),
    ]
    for article_id in made[:3]:
        await _add_file(db, project_id, article_id, "paper.pdf")
    await remove_duplicate(db, project_id, made[2], made[0])
    return {"id": project_id, "articles": made}


async def _start_screening(db: AsyncSession, project: dict[str, Any]) -> None:
    await set_policy(db, project["id"], title_abstract="one_person")
    [first] = await enroll_articles(db, project["id"], project["articles"][:1], by=MANAGER)
    await add_decision(db, first, MANAGER, "exclude", reason="Not ML")


async def test_the_csv_tells_where_each_article_stands(
    db_session: AsyncSession, project: dict[str, Any]
) -> None:
    await _start_screening(db_session, project)
    content, media_type, name, skipped = await _service(db_session).run_export(
        project["id"], project["articles"], ["csv"], "none"
    )
    rows = _table(content)
    assert (media_type, skipped) == ("text/csv", [])
    assert name.endswith(".csv")
    assert [r["screening_status"] for r in rows] == [
        "excluded",
        "to_screen",
        "removed_duplicate",
        "to_screen",
    ]
    assert (rows[0]["volume"], rows[0]["pages"]) == ("22", "220–228")
    assert "pdf_file" not in rows[0]


async def test_the_csv_tells_a_kept_article_from_one_nobody_screened(
    db_session: AsyncSession, project: dict[str, Any]
) -> None:
    db = db_session
    kept, unscreened, copy, _ = project["articles"]
    await set_policy(db, project["id"], title_abstract="one_person", full_text="one_person")
    [first] = await enroll_articles(db, project["id"], [kept], by=MANAGER)
    await add_decision(db, first, MANAGER, "include")
    content, *_ = await _service(db).run_export(
        project["id"], [kept, unscreened, copy], ["csv"], "none"
    )
    assert [(r["screening_phase"], r["screening_status"]) for r in _table(content)] == [
        ("full_text", "to_screen"),
        ("title_abstract", "to_screen"),
        ("", "removed_duplicate"),
    ]


async def test_before_screening_only_a_removed_duplicate_has_a_status(
    db_session: AsyncSession, project: dict[str, Any]
) -> None:
    content, *_ = await _service(db_session).run_export(
        project["id"], project["articles"], ["csv"], "none"
    )
    rows = _table(content)
    assert [r["screening_status"] for r in rows] == ["", "", "removed_duplicate", ""]
    assert {r["screening_phase"] for r in rows} == {""}


async def test_each_pdf_of_the_zip_leads_to_its_article(
    db_session: AsyncSession, project: dict[str, Any]
) -> None:
    content, media_type, _, skipped = await _service(db_session).run_export(
        project["id"], project["articles"], ["csv", "ris"], "main_only"
    )
    zf = zipfile.ZipFile(io.BytesIO(content))
    rows = _table(zf.read("articles.csv"))
    assert (media_type, skipped) == ("application/zip", [])
    files = [r["pdf_file"] for r in rows]
    assert files == [
        "Goncalves_2021_Acao_em_saude.pdf",
        "Goncalves_2021_Acao_em_saude_2.pdf",
        "A_copy.pdf",
        "",
    ]
    assert sorted(zf.namelist()) == sorted([*files[:3], "articles.csv", "articles.ris"])
    for article_id, file in zip(project["articles"], files[:3], strict=False):
        assert str(article_id) in zf.read(file).decode()
    assert re.findall(r"L1  - (.*)\r", zf.read("articles.ris").decode()) == files[:3]


async def test_a_file_that_cannot_be_read_is_named_as_left_out(
    db_session: AsyncSession, project: dict[str, Any]
) -> None:
    first = project["articles"][0]
    key = f"{project['id']}/{first}/paper.pdf"
    content, _, _, skipped = await _service(db_session, _storage(missing=key)).run_export(
        project["id"], [first], ["csv"], "main_only"
    )
    zf = zipfile.ZipFile(io.BytesIO(content))
    assert [s["storage_key"] for s in skipped] == [key]
    assert sorted(zf.namelist()) == ["README_export.txt", "articles.csv"]
    assert _table(zf.read("articles.csv"))[0]["pdf_file"] == ""


async def test_all_files_go_in_one_folder_per_article(
    db_session: AsyncSession, project: dict[str, Any]
) -> None:
    first = project["articles"][0]
    await _add_file(db_session, project["id"], first, "Paper.pdf", role="SUPPLEMENT")
    db_session.expire_all()
    content, *_ = await _service(db_session).run_export(
        project["id"], [first], ["csv", "rdf"], "all"
    )
    zf = zipfile.ZipFile(io.BytesIO(content))
    folders = {n.split("/")[0] for n in zf.namelist()}
    [folder] = folders
    assert folder.startswith(str(first))
    names = {n.split("/")[1] for n in zf.namelist()}
    assert len(names) == 4
    assert {"article.csv", "article.rdf"} < names
    [row] = _table(zf.read(f"{folder}/article.csv"))
    assert b"/paper.pdf" in zf.read(f"{folder}/{row['pdf_file']}")


async def test_several_formats_come_in_one_zip(
    db_session: AsyncSession, project: dict[str, Any]
) -> None:
    content, media_type, name, _ = await _service(db_session).run_export(
        project["id"], project["articles"], ["ris", "csv"], "none"
    )
    assert (media_type, name.rpartition(".")[2]) == ("application/zip", "zip")
    # Short: the folder that the zip is extracted to has the project's name.
    assert zipfile.ZipFile(io.BytesIO(content)).namelist() == ["articles.csv", "articles.ris"]


async def test_an_export_in_the_background_is_stored_under_its_own_name(
    db_session: AsyncSession, project: dict[str, Any]
) -> None:
    storage = _storage()
    result = await _service(db_session, storage).run_export_async(
        project["id"], project["articles"], ["ris"], "none", "job-1"
    )
    bucket, path, _, media_type = storage.upload.await_args.args
    assert (bucket, media_type) == ("articles", "application/x-research-info-systems")
    assert re.fullmatch(rf"exports/{MANAGER}/job-1/.+_articles_\d{{8}}-\d{{6}}\.ris", path)
    assert (result["download_url"], result["skipped_files"]) == ("https://example.com/export", [])


async def test_no_article_no_file(db_session: AsyncSession) -> None:
    content, media_type, *_ = await _service(db_session).run_export(uuid4(), [], ["csv"], "none")
    assert (content, media_type) == (b"", "application/octet-stream")
