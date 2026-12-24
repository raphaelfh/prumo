"""What a RIS import answers about its search: was it there before this import?"""

from __future__ import annotations

from datetime import date
from uuid import uuid4

from app.schemas.search_run import ImportSearch
from tests.integration.helpers.ris_import import (
    OTHER_SHA,
    Factory,
    import_file,
    ris_batch,
    ris_record,
    send_batch,
)
from tests.integration.helpers.shared_fixtures import throwaway_project

SEARCH = ImportSearch(source="embase", searched_on=date(2026, 3, 1))
RECORDS = [ris_record(f"Study {n}") for n in range(4)]


async def test_a_new_search_did_not_exist(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        answers = await import_file(session_factory, pid, RECORDS, size=2, search=SEARCH)

        assert [answer.search_existed for answer in answers] == [False, False]


async def test_without_a_search_there_is_none_that_existed(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as pid:
        [answer] = await import_file(session_factory, pid, RECORDS)

        assert (answer.search, answer.search_existed) == (None, False)


async def test_a_joined_search_existed(session_factory: Factory) -> None:
    """By the file, or by id; in every batch of the import."""
    async with throwaway_project(session_factory) as pid:
        [first] = await import_file(session_factory, pid, RECORDS, search=SEARCH)
        assert first.search is not None

        same_file = await import_file(session_factory, pid, RECORDS, size=2, search=SEARCH)
        by_id = await import_file(
            session_factory,
            pid,
            RECORDS,
            sha=OTHER_SHA,
            size=2,
            search=ImportSearch(id=first.search.id),
        )

        assert [a.search_existed for a in same_file + by_id] == [True] * 4


async def test_a_resent_batch_and_the_rest_answer_as_the_first(session_factory: Factory) -> None:
    """A lost answer sends the first batch again; Continue sends a later one by its run."""
    async with throwaway_project(session_factory) as pid:
        start = ris_batch(RECORDS[:2], total=4, search=SEARCH)
        first = await send_batch(session_factory, pid, start)
        resent = await send_batch(session_factory, pid, start)
        rest = ris_batch(RECORDS[2:], first=2, run_id=first.sync_run_id)
        later = await send_batch(session_factory, pid, rest)
        again = await send_batch(session_factory, pid, rest)

        assert not any(a.search_existed for a in (first, resent, later, again))


async def test_a_new_import_that_goes_on_in_a_run_finds_its_search(
    session_factory: Factory,
) -> None:
    """The unfinished file picked again: the search was there before this import."""
    async with throwaway_project(session_factory) as pid:
        [first] = await import_file(session_factory, pid, RECORDS[:2], total=4, search=SEARCH)

        answers = await import_file(session_factory, pid, RECORDS, size=2, search=SEARCH)

        assert {a.sync_run_id for a in answers} == {first.sync_run_id}
        assert [a.search_existed for a in answers] == [True, True]


async def test_a_run_given_its_search_by_a_later_import_of_the_same_press(
    session_factory: Factory,
) -> None:
    """A run without a search that the resent first batch names one for: it made it."""
    async with throwaway_project(session_factory) as pid:
        import_id = uuid4()
        await import_file(session_factory, pid, RECORDS[:2], total=4, import_id=import_id)

        [answer] = await import_file(
            session_factory, pid, RECORDS[:2], total=4, import_id=import_id, search=SEARCH
        )

        assert answer.search is not None and answer.search_existed is False
