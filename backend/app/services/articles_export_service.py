"""
Articles Export Service.

Exports articles as CSV, RIS and RDF (``exports.article_references``), with their files in a ZIP if
asked; uploads it to storage and returns a signed URL.
"""

import io
import re
import zipfile
from collections.abc import Callable, Sequence
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from functools import partial
from pathlib import PurePath
from typing import Any
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.logging import LoggerMixin
from app.infrastructure.storage.base import StorageAdapter
from app.models.article import Article, ArticleFile, FileRole
from app.repositories.article_repository import ArticleRepository
from app.repositories.project_repository import ProjectMemberRepository, ProjectRepository
from app.repositories.screening_repository import ScreeningRepository
from app.schemas.screening import ScreeningRecordRow
from app.services.exports.article_references import (
    ExportedArticle,
    build_csv,
    build_rdf,
    build_ris,
)
from app.services.exports.file_name import export_file_name, file_name_part
from app.services.screening_review_service import ScreeningReviewService

_BUCKET = "articles"
_MEDIA_TYPES = {
    "csv": "text/csv",
    "ris": "application/x-research-info-systems",
    "rdf": "application/rdf+xml",
}


def _sanitize_folder_name(title: str | None, article_id: UUID) -> str:
    """Build a folder name: id_sanitized_title. Strips invalid characters, and cuts the title so
    that the files in it stay under the path limit of Windows."""
    safe = (title or "").strip()
    safe = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "", safe)[:40].strip() or "article"
    safe = re.sub(r"\s+", "_", safe)
    return f"{article_id}_{safe}"


def _stored_name(file: ArticleFile) -> str:
    name = file.original_filename or file.storage_key.split("/")[-1] or f"{file.id}.bin"
    return re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", name)


def _name_after(article: Article, file: ArticleFile) -> str:
    """The main file of an article, named by its first author, year and title."""
    first_author = (article.authors or [""])[0].split(",")[0]
    parts = [first_author, str(article.publication_year or ""), article.title or ""]
    stem = file_name_part(" ".join(p for p in parts if p)) or str(article.id)
    return stem + (PurePath(_stored_name(file)).suffix or ".pdf")


def _untaken(name: str, taken: set[str]) -> str:
    """``name``, numbered when another file of the folder has it; no system tells case apart
    for sure."""
    path, n = PurePath(name), 1
    while name.casefold() in taken:
        n += 1
        name = f"{path.stem}_{n}{path.suffix}"
    taken.add(name.casefold())
    return name


def _is_main(file: ArticleFile) -> bool:
    return (file.file_role or "").upper() == FileRole.MAIN.value


def _screening_status(row: ScreeningRecordRow) -> str:
    """The status as the Articles list tells it (``articleStage.ts``), which puts the step
    before an open one: here it has its own column. What the AI decided alone is not told as a
    person's answer."""
    if row.outcome_kind == "ai" and row.outcome:
        return "excluded_by_ai" if row.outcome == "exclude" else "kept_by_ai"
    if row.held_as_duplicate and row.status == "to_screen":
        return "possible_duplicate"
    if row.selected_elsewhere and row.status in ("to_screen", "in_review"):
        return "selected_elsewhere"
    return row.status


class ArticlesExportService(LoggerMixin):
    """
    Article export service (CSV, RIS, RDF) with an option to include files.
    """

    def __init__(
        self,
        db: AsyncSession,
        user_id: str,
        storage: StorageAdapter,
        trace_id: str | None = None,
    ) -> None:
        self.db = db
        self.user_id = user_id
        self.storage = storage
        self.trace_id = trace_id or ""

    def _articles_repo(self) -> ArticleRepository:
        return ArticleRepository(self.db)

    def _project_members_repo(self) -> ProjectMemberRepository:
        return ProjectMemberRepository(self.db)

    async def get_articles_for_export(
        self,
        project_id: UUID,
        article_ids: list[UUID],
        *,
        include_files: bool = True,
    ) -> list[Article]:
        """Load articles by IDs within the project; checks permission via project_id."""
        repo = self._articles_repo()
        return await repo.get_by_ids(
            article_ids,
            project_id,
            include_files=include_files,
        )

    async def _rows(
        self, project_id: UUID, articles: Sequence[Article], *, with_status: bool
    ) -> list[ExportedArticle]:
        """The articles with what screening says of them to the person who exports."""
        removed = await ScreeningRepository(self.db).removed_among(
            project_id=project_id, article_ids=[a.id for a in articles]
        )
        stands: dict[UUID, ScreeningRecordRow] = {}
        if with_status:
            read = await ScreeningReviewService(self.db).records(
                project_id, UUID(self.user_id), phase=None
            )
            # Until somebody chose who decides, every record waits and the list says nothing.
            if read.reviewer_count is not None:
                stands = {row.article_id: row for row in read.rows}
        return [
            ExportedArticle(
                article=a,
                screening_status=_screening_status(row) if row else None,
                screening_phase=row.phase if row else None,
                removed_duplicate=a.id in removed,
            )
            for a, row in ((a, stands.get(a.id)) for a in articles)
        ]

    async def _add_files(
        self,
        zf: zipfile.ZipFile,
        article: Article,
        files: Sequence[tuple[ArticleFile, str]],
        skipped: list[dict[str, Any]],
    ) -> str | None:
        """Put each file in the zip under its name. Returns that of the main one, None without it."""
        main: str | None = None
        for file, name in files:
            try:
                data = await self.storage.download(_BUCKET, file.storage_key)
            except Exception as e:
                skipped.append(
                    {
                        "article_id": str(article.id),
                        "storage_key": file.storage_key,
                        "reason": str(e),
                    }
                )
                continue
            zf.writestr(name, data)
            if main is None and _is_main(file):
                main = PurePath(name).name
        return main

    async def run_export(
        self,
        project_id: UUID,
        article_ids: list[UUID],
        formats: list[str],
        file_scope: str,
        job_id: str | None = None,  # noqa: ARG002
    ) -> tuple[bytes, str, str, list[dict[str, Any]]]:
        """
        Run a synchronous export: generates the content (CSV/RIS/RDF and optionally a ZIP with files).
        Return (content_bytes, content_type, suggested_filename, skipped_files).
        """
        with_files = file_scope != "none"
        articles = await self.get_articles_for_export(
            project_id, article_ids, include_files=with_files
        )
        if not articles:
            return b"", "application/octet-stream", "export.bin", []

        project = await ProjectRepository(self.db).get_by_id(project_id)
        named = partial(
            export_file_name,
            project.name if project else "",
            "articles",
            generated_at=datetime.now(UTC),
        )
        builders: dict[str, Callable[[Sequence[ExportedArticle]], bytes]] = {
            "csv": partial(build_csv, with_files=with_files),
            "ris": build_ris,
            "rdf": build_rdf,
        }
        wanted = {f.lower() for f in formats}
        asked = [f for f in builders if f in wanted]
        rows = await self._rows(project_id, articles, with_status="csv" in asked)
        if not with_files and len(asked) == 1:
            [only] = asked
            return builders[only](rows), _MEDIA_TYPES[only], named(extension=only), []

        skipped: list[dict[str, Any]] = []
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:

            def add_references(path: str, of: Sequence[ExportedArticle]) -> None:
                for extension in asked:
                    zf.writestr(f"{path}.{extension}", builders[extension](of))

            if file_scope == "all":
                # One folder per article, with its references and every file of it.
                for row in rows:
                    article = row.article
                    folder = _sanitize_folder_name(article.title, article.id)
                    taken = {f"article.{extension}" for extension in asked}
                    files = [
                        (f, f"{folder}/{_untaken(_stored_name(f), taken)}")
                        for f in article.files or []
                    ]
                    main = await self._add_files(zf, article, files, skipped)
                    add_references(f"{folder}/article", [replace(row, pdf_file=main)])
            else:
                # Flat: a PDF is known by its name, which the references carry.
                taken = {f"articles.{extension}" for extension in asked}
                if with_files:
                    for i, row in enumerate(rows):
                        main_file = next((f for f in row.article.files or [] if _is_main(f)), None)
                        if main_file is None:
                            continue
                        name = _untaken(_name_after(row.article, main_file), taken)
                        main = await self._add_files(zf, row.article, [(main_file, name)], skipped)
                        rows[i] = replace(row, pdf_file=main)
                add_references("articles", rows)
            if skipped:
                manifest = "Skipped files (could not be included):\n" + "\n".join(
                    f"{s['article_id']}\t{s['storage_key']}\t{s['reason']}" for s in skipped
                )
                zf.writestr("README_export.txt", manifest)
        return buf.getvalue(), "application/zip", named(extension="zip"), skipped

    async def run_export_async(
        self,
        project_id: UUID,
        article_ids: list[UUID],
        formats: list[str],
        file_scope: str,
        job_id: str,
    ) -> dict[str, Any]:
        """
        Run the export and upload its file, under its own name, to storage; returns download_url, expires_at, skipped_files.
        """
        content, content_type, name, skipped = await self.run_export(
            project_id, article_ids, formats, file_scope, job_id=job_id
        )
        path = f"exports/{self.user_id}/{job_id}/{name}"
        await self.storage.upload(_BUCKET, path, content, content_type)
        expires_in = 3600
        download_url = await self.storage.get_signed_url(_BUCKET, path, expires_in=expires_in)
        expires_at = (datetime.now(UTC) + timedelta(seconds=expires_in)).isoformat()
        return {
            "download_url": download_url,
            "expires_at": expires_at,
            "skipped_files": [
                {
                    "articleId": s["article_id"],
                    "storageKey": s["storage_key"],
                    "reason": s["reason"],
                }
                for s in skipped
            ],
        }
