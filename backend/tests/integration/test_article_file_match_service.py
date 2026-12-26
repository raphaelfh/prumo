"""ArticleFileMatchService: exact DOI or PMID among the live full-text rows (spec 5.5)."""

from __future__ import annotations

from uuid import UUID

from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.article import Article, ArticleFile
from app.models.screening import FULL_TEXT
from app.schemas.article_file_match import FileMatchItem, FileMatchResult
from app.services.article_file_match_service import ArticleFileMatchService
from tests.integration.fixtures.review_scope import MANAGER, ReviewScope, build_review_scope
from tests.integration.helpers.screening_fixtures import (
    add_decision,
    enroll_articles,
    make_screening_article,
)
from tests.integration.helpers.shared_fixtures import make_project


async def _identify(db: AsyncSession, article_id: UUID, **fields: str) -> None:
    await db.execute(update(Article).where(Article.id == article_id).values(**fields))
    await db.flush()


def _item(filename: str = "a.pdf", **fields: str) -> FileMatchItem:
    return FileMatchItem(filename=filename, **fields)


async def _match(
    db: AsyncSession, scope: ReviewScope, *items: FileMatchItem
) -> list[FileMatchResult]:
    return (await ArticleFileMatchService(db).match(scope.project_id, list(items))).results


async def test_doi_matches_case_and_prefix_insensitively(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    await _identify(db_session, scope.inclusion_a, doi="https://doi.org/10.1000/ABC.1")

    [result] = await _match(db_session, scope, _item(doi="DOI:10.1000/abc.1"))

    assert (result.index, result.filename, result.status) == (0, "a.pdf", "matched")
    assert [c.article_id for c in result.candidates] == [scope.inclusion_a]
    assert result.candidates[0].title == "Inclusion A"
    assert result.candidates[0].has_main is False


async def test_pmid_matches_and_blank_or_non_numeric_ids_do_not(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    await _identify(db_session, scope.inclusion_b, pmid="424242")

    hit, blank, junk = await _match(
        db_session,
        scope,
        _item("hit.pdf", pmid=" 424242 "),
        _item("blank.pdf", pmid=" "),
        _item("junk.pdf", pmid="PMID-424242"),
    )

    assert [c.article_id for c in hit.candidates] == [scope.inclusion_b]
    assert (blank.status, junk.status) == ("unmatched", "unmatched")


async def test_a_tie_is_ambiguous_and_lists_both(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    await _identify(db_session, scope.inclusion_a, doi="10.1/x")
    await _identify(db_session, scope.inclusion_b, pmid="777")
    shared = await make_screening_article(
        db_session, scope.project_id, title="Twin", doi="10.9/twin"
    )
    twin = await make_screening_article(
        db_session, scope.project_id, title="Twin 2", doi="10.9/TWIN"
    )
    for assignment in await enroll_articles(
        db_session, scope.project_id, [shared, twin], by=MANAGER
    ):
        await add_decision(db_session, assignment, scope.reviewer_1, "include")
    await enroll_articles(db_session, scope.project_id, [shared, twin], by=MANAGER, phase=FULL_TEXT)

    cross, same_doi = await _match(
        db_session, scope, _item(doi="10.1/x", pmid="777"), _item("twin.pdf", doi="10.9/twin")
    )

    assert cross.status == "ambiguous"
    assert {c.article_id for c in cross.candidates} == {scope.inclusion_a, scope.inclusion_b}
    assert same_doi.status == "ambiguous"
    assert {c.article_id for c in same_doi.candidates} == {shared, twin}


async def test_only_live_full_text_rows_match(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    other = await make_project(db_session)
    foreign = await make_screening_article(db_session, other, title="Foreign", doi="10.5/foreign")
    await enroll_articles(db_session, other, [foreign], by=MANAGER, phase=FULL_TEXT)
    # Kept, so in full text although nobody read it there.
    await _identify(db_session, scope.awaiting_full_text, doi="10.5/awaiting")
    await _identify(db_session, scope.unanswered, doi="10.5/never")
    await _identify(db_session, scope.removed_duplicate, doi="10.5/removed")
    await enroll_articles(
        db_session, scope.project_id, [scope.removed_duplicate], by=MANAGER, phase=FULL_TEXT
    )
    await _identify(
        db_session, scope.inclusion_a, doi="10.5/foreign"
    )  # same DOI as the foreign report

    results = await _match(
        db_session,
        scope,
        _item("awaiting.pdf", doi="10.5/awaiting"),
        _item("never.pdf", doi="10.5/never"),
        _item("removed.pdf", doi="10.5/removed"),
        _item("foreign.pdf", doi="10.5/foreign"),
    )

    assert [r.status for r in results] == ["matched", "unmatched", "unmatched", "matched"]
    assert [c.article_id for c in results[3].candidates] == [
        scope.inclusion_a
    ]  # never the foreign one


async def test_a_conflict_report_matches_and_leaks_no_screening_state(
    db_session: AsyncSession,
) -> None:
    scope = await build_review_scope(db_session)
    await _identify(db_session, scope.unresolved, doi="10.7/conflict")

    [result] = await _match(db_session, scope, _item(doi="10.7/conflict"))

    assert result.status == "matched"
    assert set(result.model_dump()) == {"index", "filename", "status", "candidates"}
    assert set(result.candidates[0].model_dump()) == {"article_id", "title", "has_main"}


async def test_has_main_reads_the_main_file_only(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    await _identify(db_session, scope.inclusion_a, doi="10.2/a")
    await _identify(db_session, scope.inclusion_b, doi="10.2/b")
    for article_id, role in ((scope.inclusion_a, "MAIN"), (scope.inclusion_b, "SUPPLEMENT")):
        db_session.add(
            ArticleFile(
                project_id=scope.project_id,
                article_id=article_id,
                file_type="PDF",
                storage_key=f"{scope.project_id}/{article_id}/f.pdf",
                file_role=role,
            )
        )
    await db_session.flush()

    a, b = await _match(db_session, scope, _item(doi="10.2/a"), _item(doi="10.2/b"))

    assert (a.candidates[0].has_main, b.candidates[0].has_main) == (True, False)


async def test_results_keep_request_order_and_two_files_may_share_a_report(
    db_session: AsyncSession,
) -> None:
    scope = await build_review_scope(db_session)
    await _identify(db_session, scope.inclusion_a, doi="10.3/a")

    results = await _match(
        db_session,
        scope,
        _item("one.pdf", doi="10.3/a"),
        _item("two.pdf"),
        _item("three.pdf", doi="10.3/a"),
    )

    assert [(r.index, r.filename, r.status) for r in results] == [
        (0, "one.pdf", "matched"),
        (1, "two.pdf", "unmatched"),
        (2, "three.pdf", "matched"),
    ]
    assert results[0].candidates == results[2].candidates


async def test_doi_prefix_and_whitespace_variants_match(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    await _identify(db_session, scope.inclusion_a, doi="10.4/variants")

    results = await _match(
        db_session,
        scope,
        _item("a.pdf", doi="  http://dx.doi.org/10.4/VARIANTS "),
        _item("b.pdf", doi="https://doi.org/10.4/variants"),
        _item("c.pdf", doi="doi: 10.4/variants"),
    )

    assert [r.status for r in results] == ["matched", "matched", "matched"]
