"""
Articles Export Service.

Builds article exports as CSV, RIS and RDF; assembles a ZIP with an option to include files;
uploads it to storage and returns a signed URL.
"""

import csv
import io
import re
import zipfile
from datetime import UTC, datetime
from functools import partial
from typing import Any
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.logging import LoggerMixin
from app.infrastructure.storage.base import StorageAdapter
from app.models.article import Article
from app.repositories.article_repository import ArticleRepository
from app.repositories.project_repository import ProjectMemberRepository, ProjectRepository
from app.services.exports.csv_cell import csv_cell
from app.services.exports.file_name import export_file_name


def _sanitize_folder_name(title: str | None, article_id: UUID) -> str:
    """Build a folder name: id_sanitized_title. Strips invalid characters, and cuts the title so
    that the files in it stay under the path limit of Windows."""
    safe = (title or "").strip()
    safe = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "", safe)[:40].strip() or "article"
    safe = re.sub(r"\s+", "_", safe)
    return f"{article_id}_{safe}"


def _authors_ris(authors: list[str] | None) -> list[str]:
    """Format authors for RIS (AU - one per line)."""
    if not authors:
        return []
    out = []
    for a in authors:
        a = (a or "").strip()
        if a:
            out.append(a)
    return out


def _build_csv(articles: list[Article]) -> bytes:
    """Generate a CSV with columns: title, authors, publication_year, journal_title, doi, pmid, keywords, abstract."""
    buf = io.StringIO()
    writer = csv.writer(buf, quoting=csv.QUOTE_MINIMAL)
    writer.writerow(
        [
            "title",
            "authors",
            "publication_year",
            "journal_title",
            "doi",
            "pmid",
            "keywords",
            "abstract",
        ]
    )
    for a in articles:
        writer.writerow(
            [
                csv_cell(a.title),
                csv_cell("; ".join(a.authors or [])),
                a.publication_year or "",
                csv_cell(a.journal_title),
                csv_cell(a.doi),
                csv_cell(a.pmid),
                csv_cell("; ".join(a.keywords or [])),
                csv_cell((a.abstract or "").replace("\n", " ")),
            ]
        )
    # The byte order mark: without it Excel reads the accents as other letters.
    return buf.getvalue().encode("utf-8-sig")


def _build_ris(articles: list[Article]) -> bytes:
    """Generate RIS: TY, TI, AU, PY, JO, AB, DO, AN, ER per record."""
    lines: list[str] = []
    for a in articles:
        lines.append("TY  - JOUR")
        lines.append(f"TI  - {(a.title or '').replace(chr(10), ' ').replace(chr(13), '')}")
        for au in _authors_ris(a.authors):
            lines.append(f"AU  - {au}")
        if a.publication_year:
            lines.append(f"PY  - {a.publication_year}")
        if a.journal_title:
            lines.append(f"JO  - {(a.journal_title or '').replace(chr(10), ' ')}")
        if a.abstract:
            lines.append(f"AB  - {(a.abstract or '').replace(chr(10), ' ').replace(chr(13), '')}")
        if a.doi:
            lines.append(f"DO  - {a.doi}")
        if a.pmid:
            lines.append(f"AN  - {a.pmid}")
        lines.append("ER  - ")
    return "\r\n".join(lines).encode("utf-8")


def _build_rdf(articles: list[Article]) -> bytes:
    """Generate minimal RDF compatible with Zotero (Bibliontology-style)."""
    # Namespaces and minimal RDF document for Zotero import
    parts = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"',
        '  xmlns:dc="http://purl.org/dc/elements/1.1/"',
        '  xmlns:bibo="http://purl.org/ontology/bibo/">',
    ]
    for a in articles:
        aid = a.id.hex
        parts.append(f'  <rdf:Description rdf:about="#{aid}">')
        parts.append('    <rdf:type rdf:resource="http://purl.org/ontology/bibo/AcademicArticle"/>')
        parts.append(f"    <dc:title>{_xml_esc(a.title or '')}</dc:title>")
        for au in a.authors or []:
            if (au or "").strip():
                parts.append(f"    <dc:creator>{_xml_esc(au.strip())}</dc:creator>")
        if a.journal_title:
            parts.append(f'    <bibo:Journal rdf:resource="#journal_{aid}"/>')
        if a.publication_year:
            parts.append(f"    <bibo:issued>{a.publication_year}</bibo:issued>")
        if a.abstract:
            parts.append(
                f"    <bibo:abstract>{_xml_esc((a.abstract or '')[:2000])}</bibo:abstract>"
            )
        if a.doi:
            parts.append(f"    <bibo:doi>{_xml_esc(a.doi)}</bibo:doi>")
        parts.append("  </rdf:Description>")
    parts.append("</rdf:RDF>")
    return "\n".join(parts).encode("utf-8")


def _xml_esc(s: str) -> str:
    return s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace('"', "&quot;")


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
        articles = await self.get_articles_for_export(
            project_id,
            article_ids,
            include_files=(file_scope != "none"),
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
        skipped: list[dict[str, Any]] = []
        bucket = "articles"

        if file_scope == "none":
            # Metadata only: one or more files; with a single format, return it directly
            if len(formats) == 1:
                fmt = formats[0].lower()
                if fmt == "csv":
                    content = _build_csv(articles)
                    return content, "text/csv", named(extension="csv"), []
                if fmt == "ris":
                    content = _build_ris(articles)
                    return (
                        content,
                        "application/x-research-info-systems",
                        named(extension="ris"),
                        [],
                    )
                if fmt == "rdf":
                    content = _build_rdf(articles)
                    return content, "application/rdf+xml", named(extension="rdf"), []
            # Multiple formats -> ZIP
            buf = io.BytesIO()
            with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
                if "csv" in [f.lower() for f in formats]:
                    zf.writestr("articles.csv", _build_csv(articles))
                if "ris" in [f.lower() for f in formats]:
                    zf.writestr("articles.ris", _build_ris(articles))
                if "rdf" in [f.lower() for f in formats]:
                    zf.writestr("articles.rdf", _build_rdf(articles))
            return buf.getvalue(), "application/zip", named(extension="zip"), []

        # file_scope main_only or all: always a ZIP
        zip_buf = io.BytesIO()
        with zipfile.ZipFile(zip_buf, "w", zipfile.ZIP_DEFLATED) as zf:
            if file_scope == "main_only":
                # Flat: metadata files + one file per article (main)
                if "csv" in [f.lower() for f in formats]:
                    zf.writestr("articles.csv", _build_csv(articles))
                if "ris" in [f.lower() for f in formats]:
                    zf.writestr("articles.ris", _build_ris(articles))
                if "rdf" in [f.lower() for f in formats]:
                    zf.writestr("articles.rdf", _build_rdf(articles))
                for art in articles:
                    main_file = next(
                        (
                            f
                            for f in (art.files or [])
                            if (getattr(f, "file_role", None) or "").upper() == "MAIN"
                        ),
                        None,
                    )
                    if main_file:
                        try:
                            data = await self.storage.download(bucket, main_file.storage_key)
                            name = main_file.original_filename or f"{art.id}.pdf"
                            name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", name)
                            zf.writestr(name, data)
                        except Exception as e:
                            skipped.append(
                                {
                                    "article_id": str(art.id),
                                    "storage_key": main_file.storage_key,
                                    "reason": str(e),
                                }
                            )
                    # else: article without main file -> metadata only, no error
            else:
                # all: one folder per article, named id_sanitized_title
                for art in articles:
                    folder = _sanitize_folder_name(art.title, art.id)
                    if "csv" in [f.lower() for f in formats]:
                        zf.writestr(f"{folder}/article.csv", _build_csv([art]))
                    if "ris" in [f.lower() for f in formats]:
                        zf.writestr(f"{folder}/article.ris", _build_ris([art]))
                    if "rdf" in [f.lower() for f in formats]:
                        zf.writestr(f"{folder}/article.rdf", _build_rdf([art]))
                    for f in art.files or []:
                        try:
                            data = await self.storage.download(bucket, f.storage_key)
                            name = (
                                f.original_filename or f.storage_key.split("/")[-1] or f"{f.id}.bin"
                            )
                            name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", name)
                            zf.writestr(f"{folder}/{name}", data)
                        except Exception as e:
                            skipped.append(
                                {
                                    "article_id": str(art.id),
                                    "storage_key": f.storage_key,
                                    "reason": str(e),
                                }
                            )
            if skipped:
                manifest = "Skipped files (could not be included):\n" + "\n".join(
                    f"{s['article_id']}\t{s['storage_key']}\t{s['reason']}" for s in skipped
                )
                zf.writestr("README_export.txt", manifest)
        return zip_buf.getvalue(), "application/zip", named(extension="zip"), skipped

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
        await self.storage.upload("articles", path, content, content_type)
        expires_in = 3600
        download_url = await self.storage.get_signed_url("articles", path, expires_in=expires_in)
        from datetime import timedelta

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
