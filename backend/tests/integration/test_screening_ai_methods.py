"""What Methods says of the AI in screening, against a slow count of the rows."""

from __future__ import annotations

import random
from collections import Counter
from datetime import UTC, datetime, timedelta
from typing import Any
from unittest.mock import AsyncMock
from uuid import UUID

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.external_selection import ExternalSelection
from app.models.screening import FULL_TEXT, TITLE_ABSTRACT
from app.repositories.screening_ai_repository import ScreeningAiRepository
from app.services.screening_ai_reading import identity_now
from app.services.screening_assignment_states import AssignmentSnapshot, load_assignments
from app.services.screening_policy import load_policy
from app.utils.rate_limiter import limiter
from app.worker.tasks import screening_ai_tasks
from tests.integration.helpers.ai_check import (
    AGAINST,
    answer_all,
    ask_check,
    check_project,
    finished,
    started,
)
from tests.integration.helpers.ai_match import (
    ABSTRACT,
    CRITERIA,
    MANAGER,
    answer,
    findings,
    match_project,
    new_run,
    reading_project,
    ready_to_read,
    results,
    runs,
    save_choice,
    set_criteria,
    store_reading,
    turn_on,
    url,
)
from tests.integration.helpers.screening_ai_fixtures import (
    add_suggestion,
    add_view,
    make_run,
    request,
)
from tests.integration.helpers.screening_fixtures import (
    add_decision,
    add_member,
    add_ruling,
    enroll_articles,
    make_screening_article,
    set_policy,
    withdraw_decision,
)

LONG_AGO = datetime.now(UTC) - timedelta(days=2)


@pytest.fixture(autouse=True)
def kicks(monkeypatch: pytest.MonkeyPatch) -> None:
    ready_to_read(monkeypatch)
    monkeypatch.setattr(screening_ai_tasks, "kick_ai_reading", AsyncMock())


async def _facts(db: AsyncSession, project: UUID, who: UUID = MANAGER) -> dict[str, Any] | None:
    path = f"/api/v1/projects/{project}/reporting/methods"
    response = await request(db, who, "GET", path)
    assert response.status_code == 200, response.text
    return response.json()["data"]["screening_ai"]


async def _match(db: AsyncSession, project: UUID, who: UUID = MANAGER) -> dict[str, Any]:
    facts = await _facts(db, project, who)
    assert facts is not None
    return facts["title_abstract"]


# --- the slow count ---------------------------------------------------------------------------


async def _table(db: AsyncSession, project: UUID, sql: str) -> list[Any]:
    joined = (
        f"SELECT x.*, {sql} JOIN screening_assignments a ON a.id = x.assignment_id "
        "WHERE a.project_id = :p AND a.phase = 'title_abstract' ORDER BY x.at"
    )
    return list((await db.execute(text(joined), {"p": str(project)})).all())


def _against(row: Any, *, was: bool = False) -> bool:
    """A criterion speaks against the record; with ``was`` also by a verdict since lost."""
    kinds = {c["id"]: c["kind"] for c in row.asked}
    return any(
        verdict == ("not_met" if kinds[f["id"]] == "inclusion" else "met")
        for f in row.criteria
        for verdict in ([f["verdict"], f["said"]] if was else [f["verdict"]])
    )


async def _recount(db: AsyncSession, project: UUID) -> dict[str, Any]:
    """Decision 34 from the stored rows. Only the outcomes come from the app."""
    loaded = await load_assignments(db, project_id=project, phase=FULL_TEXT, every_phase=True)
    policy = await load_policy(db, project)
    records = loaded.states(TITLE_ABSTRACT, policy)
    reports = loaded.states(FULL_TEXT, policy)
    decided = {i: s for i, s in records.items() if s.state.outcome is not None}
    identity = await identity_now(db, project, TITLE_ABSTRACT)
    texts = {
        t.assignment_id: t.input_hash
        for t in await ScreeningAiRepository(db).phase_texts(project, TITLE_ABSTRACT)
    }
    rows = [
        r
        for r in await _table(
            db,
            project,
            "a.id AS record FROM (SELECT s.*, s.created_at AS at, r.identity, r.consent_id, "
            "r.prompt -> 'criteria' AS asked FROM screening_ai_suggestions s "
            "JOIN screening_ai_runs r ON r.id = s.run_id) x",
        )
        if r.consent_id is not None
    ]
    views = await _table(
        db, project, "a.id AS record FROM (SELECT *, first_seen_at AS at FROM screening_ai_views) x"
    )
    answers = await _table(
        db, project, "a.id AS record FROM (SELECT *, created_at AS at FROM screening_decisions) x"
    )
    rulings = await _table(
        db,
        project,
        "a.id AS record FROM (SELECT *, created_at AS at FROM screening_arbitrations) x",
    )
    undone = {a.withdraws_id for a in answers if a.withdraws_id}

    choices = (
        await db.execute(
            text(
                "SELECT match_shows, created_at AS at FROM screening_policies "
                "WHERE project_id = :p AND phase = 'title_abstract' ORDER BY created_at"
            ),
            {"p": str(project)},
        )
    ).all()

    checks = await _checks(db, project)

    def saw(record: UUID, person: UUID, at: datetime, *what: str) -> bool:
        """A result: a place in the order is none."""
        kinds = what or ("match", "findings", "second_look", "earlier", "suggestion")
        return any(
            v.record == record and v.person_id == person and v.at <= at and v.what in kinds
            for v in views
        )

    def ai_first(at: datetime) -> bool:
        before = [c.match_shows for c in choices if c.at <= at]
        return bool(before) and before[-1] == "before"

    def suggested(record: UUID, person: UUID, at: datetime) -> str | None:
        """What the person had last been shown as the AI's suggestion."""
        opened = [
            v.suggestion_id
            for v in views
            if (v.record, v.person_id, v.what) == (record, person, "suggestion") and v.at <= at
        ]
        row = next((r for r in rows if opened and r.id == opened[-1]), None)
        if row is None or 2 * sum(f["verdict"] == "unclear" for f in row.criteria) > len(
            row.criteria
        ):
            return None
        if row.side == "exclude" and _against(row) and row.match < 50:
            return "exclude"
        lost = any(f["lost"] for f in row.criteria)
        if row.side == "include" and not _against(row) and not lost and row.match >= 50:
            return "include"
        return None

    n: Counter[str] = Counter()
    for record in records:
        mine = [r for r in rows if r.record == record]
        now = [r for r in mine if r.identity == identity and r.input_hash == texts[record]]
        read = [r for r in mine if r.outcome == "read"]
        read_now = [r for r in now if r.outcome == "read"]
        if read_now:
            n["read"] += 1
        elif now:
            n[now[-1].outcome] += 1
        elif read:
            n["outdated"] += 1
        if record not in decided:
            continue

        s: AssignmentSnapshot = decided[record]
        given = [a for a in answers if a.record == record and a.withdraws_id is None]
        ruled = [r for r in rulings if r.record == record]
        for d in s.decisions:
            drawn = any(c.at <= d.created_at <= (c.ended_at or d.created_at) for c in checks)
            if ai_first(d.created_at) and not drawn:
                about = (record, d.reviewer_id, d.created_at)
                if saw(*about, "findings", "second_look"):
                    n["findings_shown"] += 1
                elif saw(*about, "match", "earlier", "order"):
                    n["placed"] += 1
                else:
                    n["neither"] += 1
                if side := suggested(*about):
                    same = (side == "exclude") == (d.decision == "exclude")
                    n["followed" if same else "not_followed"] += 1
            if not saw(record, d.reviewer_id, d.created_at):
                n["before"] += 1
                continue
            n["after"] += 1
            first = [
                g.decision
                for g in given
                if g.reviewer_id == d.reviewer_id and not saw(record, g.reviewer_id, g.at)
            ]
            n["changed_after"] += bool(first) and first[-1] != d.decision
        if s.ruling is not None:
            n["rulings_after"] += saw(record, s.ruling.decided_by, s.ruling.created_at)

        behind = (
            [(s.ruling.decided_by, s.ruling.created_at)]
            if s.ruling is not None
            else [(d.reviewer_id, d.created_at) for d in s.decisions if d.decision == "exclude"]
        )
        further = any(
            r.article_id == s.article_id and (r.decisions or r.ruling) for r in reports.values()
        )
        reached = max(at for _, at in behind) if behind else None
        waits = False
        if s.state.outcome.decision == "exclude" and not further:
            older = [r for r in read if r.at <= reached]
            could = older[-1:] + [r for r in read if r.at > reached]
            waits = any(not _against(r, was=True) for r in could) and not any(
                saw(record, person, at) for person, at in behind
            )
        n["waiting"] += waits
        if not waits:
            acted = [(g.at, g.decision, g.reviewer_id) for g in given if g.id not in undone]
            acted += [(r.at, r.decision, r.decided_by) for r in ruled]
            acted = sorted(a for a in acted if saw(record, a[2], a[0], "second_look"))
            if acted:
                n["kept" if acted[0][1] == "exclude" else "changed"] += 1

        ends = s.ruling.created_at if s.ruling else max(d.created_at for d in s.decisions)
        if read_now and not any(v.record == record and v.at <= ends for v in views):
            last = read_now[-1]
            if any(f["lost"] for f in last.criteria):
                n["lost"] += 1
            else:
                excluded = s.state.outcome.decision == "exclude"
                n["fitted" if excluded == _against(last) else "not_fitted"] += 1

    open_ = len(records) > len(decided) or any(c.ended_at is None for c in checks)
    of_article = {s.article_id: i for i, s in records.items()}
    return {
        "read": n["read"],
        "not_scored": {"no_abstract": n["no_abstract"], "failed": n["failed"]},
        "outdated": n["outdated"],
        "answers": {k: n[k] for k in ("before", "after", "changed_after")},
        "ai_first": {k: n[k] for k in ("findings_shown", "placed", "neither")}
        | {k: None if open_ else n[k] for k in ("followed", "not_followed")}
        if any(c.match_shows == "before" for c in choices)
        else None,
        "rulings_after": n["rulings_after"],
        "second_look": None if open_ else {k: n[k] for k in ("kept", "changed", "waiting")},
        "full_text_answers_after": sum(
            saw(of_article[r.article_id], d.reviewer_id, d.created_at)
            for r in reports.values()
            if r.state.outcome is not None
            for d in r.decisions
        ),
        "agreement": None
        if open_
        else {
            "fitted": n["fitted"],
            "not_fitted": n["not_fitted"],
            "lost_finding": n["lost"],
        },
    }


async def _checks(db: AsyncSession, project: UUID) -> list[Any]:
    sql = (
        "SELECT *, started_at AS at FROM screening_ai_checks WHERE project_id = :p ORDER BY number"
    )
    return list((await db.execute(text(sql), {"p": str(project)})).all())


async def _recount_checks(db: AsyncSession, project: UUID) -> list[dict[str, Any]]:
    """Each check from the records it judged; one that is open or was given up judged none."""
    loaded = await load_assignments(db, project_id=project, phase=TITLE_ABSTRACT)
    records = loaded.states(TITLE_ABSTRACT, await load_policy(db, project))
    counted = []
    for check in await _checks(db, project):
        rows = (
            await db.execute(
                text("SELECT * FROM screening_ai_check_records WHERE check_id = :c"),
                {"c": str(check.id)},
            )
        ).all()
        judged = {r.assignment_id: r for r in rows if r.person_outcome is not None}
        kept = [r for r in judged.values() if r.person_outcome != "exclude"]
        now = {i: records[i].state.outcome for i in judged if i in records}
        told = check.ended_how in ("finished", "too_few")
        counted.append(
            {
                "number": check.number,
                "ended_how": check.ended_how,
                "people": check.needed,
                "drawn": len(rows),
                "answered": len(judged) if told else check.answered,
                "kept": len(kept) if told else check.kept,
                "dropped": sum(r.would_drop for r in kept)
                if check.ended_how == "finished"
                else None,
                "changed_later": sum(
                    o is not None and o.decision != judged[i].person_outcome for i, o in now.items()
                )
                if told
                else None,
            }
        )
    return counted


# --- any order of changes -----------------------------------------------------------------------

READINGS: list[dict[str, Any]] = [
    {"verdicts": ("met", "not_mentioned")},
    {"verdicts": ("met", "unclear")},
    {"verdicts": ("not_met", "not_mentioned")},
    {"verdicts": ("met", "met")},
    {"verdicts": ("not_met", "not_mentioned"), "side": "exclude", "match": 18},
    {"verdicts": ("met", "met"), "side": "exclude", "match": 50},
    {"verdicts": ("unclear", "not_mentioned"), "said": ("not_met", None)},
    {"outcome": "failed"},
    {"outcome": "no_abstract"},
]


class _Story:
    """One project and what its people do to it, in an order the seed gives."""

    def __init__(self, db: AsyncSession, seed: int) -> None:
        self.db, self.chance = db, random.Random(seed)
        self.hand: list[int | None] = []

    async def begin(self) -> None:
        self.project, self.records = await match_project(self.db, [ABSTRACT] * 7, decides=None)
        await set_policy(self.db, self.project, title_abstract="one_person", full_text="one_person")
        self.record, self.people = self.records[0], [MANAGER]
        self.people += [await add_member(self.db, self.project, "reviewer") for _ in range(2)]
        await self.db.commit()
        await turn_on(self.db, self.project)
        self.run = (await runs(self.db, self.project))[0].id
        for record in self.records[:5]:
            await store_reading(self.db, self.run, record, **self.chance.choice(READINGS))
        await self.db.commit()

    async def step(self) -> str:
        limiter.reset()
        steps = [self.answer] * 6 + [self.second_look] * 3 + [self.look, self.show_now] * 2
        steps += [self.read, self.undo, self.rule, self.full_text] * 2
        steps += [self.rule, self.rule, self.decides, self.decides]
        steps += [self.tick, self.criteria, self.line, self.leave]
        steps += [self.shows] * 2 + [self.order] * 2
        step = self.chance.choice(steps)
        await step()
        return step.__name__

    async def _post(self, who: UUID, path: str, body: dict[str, Any]) -> Any:
        """Any of these may be refused in the state the story is in; none may break."""
        response = await request(self.db, who, "POST", path, body)
        assert response.status_code < 500, response.text
        return response.json().get("data")

    def _one(self) -> tuple[UUID, str]:
        """Half the time the record of the step before, so that one record sees many things."""
        if self.chance.random() < 0.5:
            self.record = self.chance.choice(self.records)
        return self.chance.choice(self.people), f"/api/v1/screening/assignments/{self.record}"

    def _decision(self) -> str:
        return self.chance.choice(["exclude", "exclude", "include", "maybe"])

    async def answer(self) -> None:
        who, path = self._one()
        await self._post(who, f"{path}/decisions", {"decision": self._decision()})

    async def look(self) -> None:
        who = self.chance.choice(self.people)
        await results(self.db, who, self.project, *self.records)

    async def show_now(self) -> None:
        who, path = self._one()
        await self._post(who, f"{path}/ai-findings", {"show_now": self.chance.random() < 0.5})

    async def second_look(self) -> None:
        who = self.chance.choice(self.people)
        path = url(self.project, "ai/differences")
        for row in await self._post(who, path, {"phase": TITLE_ABSTRACT}) or []:
            record, settle = f"/api/v1/screening/assignments/{row['assignment_id']}", row["settle"]
            if self.chance.random() < 0.4:
                continue
            body: dict[str, Any] = {"decision": self._decision()}
            if settle["by"] == "answer":
                body["confirms_decision_id"] = settle["confirms_decision_id"]
                await self._post(who, f"{record}/decisions", body)
            else:
                await self._rule(who, record, body["decision"])

    async def rule(self) -> None:
        """Two people differ on an open record, some time ago, and one of the team rules."""
        who, path = self._one()
        read = (await request(self.db, MANAGER, "GET", path)).json()["data"]
        if read["outcome"] is None and read["my_decision"] is None:
            for person, said in zip(self.people, ("exclude", "include"), strict=False):
                await add_decision(self.db, self.record, person, said)
            await self.db.commit()
        if self.chance.random() < 0.5:
            await self._post(who, f"{path}/ai-findings", {"show_now": False})
        await self._rule(who, path, self._decision())

    async def _rule(self, who: UUID, path: str, decision: str) -> None:
        read = (await request(self.db, who, "GET", path)).json()["data"]
        given = [read["my_decision"], *(read["peer_decisions"] or [])]
        ruled_on = [d["id"] for d in given if d]
        if ruled_on:
            body = {"ruled_on_decision_ids": ruled_on, "decision": decision}
            body["seen_ruling_id"] = read["ruling_id"]
            await self._post(who, f"{path}/arbitration", body)

    async def undo(self) -> None:
        who, path = self._one()
        mine = (await request(self.db, who, "GET", path)).json()["data"]["my_decision"]
        if mine:
            await self._post(
                who, url(self.project, "undo"), {"phase": TITLE_ABSTRACT, "decision_id": mine["id"]}
            )

    async def read(self) -> None:
        run = await new_run(self.db, self.project)
        for record in self.chance.sample(self.records, 3):
            await store_reading(self.db, run, record, **self.chance.choice(READINGS))
        await self.db.commit()

    async def full_text(self) -> None:
        found = await self.db.execute(
            text(
                "SELECT id FROM screening_assignments "
                "WHERE project_id = :p AND phase = 'full_text' ORDER BY md5(id::text)"
            ),
            {"p": str(self.project)},
        )
        reports = list(found.scalars())
        if reports:
            path = f"/api/v1/screening/assignments/{self.chance.choice(reports)}/decisions"
            await self._post(self.chance.choice(self.people), path, {"decision": "include"})

    async def tick(self) -> None:
        policy = await load_policy(self.db, self.project)
        if policy.title_abstract.ai_match:
            assert (await save_choice(self.db, self.project, {"match": False})).status_code == 200
        else:
            await turn_on(self.db, self.project)

    async def shows(self) -> None:
        """To AI first and back, where one person decides and the AI is on."""
        policy = (await load_policy(self.db, self.project)).title_abstract
        if policy.ai_match and policy.current == "one_person":
            ai = {"match": True, "shows": "after" if policy.ai_first else "before"}
            assert (await save_choice(self.db, self.project, ai)).status_code == 200

    async def order(self) -> None:
        body = {"phase": TITLE_ABSTRACT}
        await self._post(self.chance.choice(self.people), url(self.project, "ai/order"), body)

    async def decides(self) -> None:
        now = (await load_policy(self.db, self.project)).title_abstract.current
        other = "two_people" if now == "one_person" else "one_person"
        assert (await save_choice(self.db, self.project, decides=other)).status_code == 200

    async def criteria(self) -> None:
        inclusion = [self.chance.choice(["Adults", "Children"])]
        await set_criteria(self.db, self.project, CRITERIA | {"inclusion": inclusion})
        await self.db.commit()
        if (await load_policy(self.db, self.project)).title_abstract.ai_match:
            await turn_on(self.db, self.project)

    async def line(self) -> None:
        stored = await request(self.db, MANAGER, "GET", url(self.project, "policy"))
        before = stored.json()["data"]["title_abstract"]["id"]
        value = self.chance.choice([None, 20, 60])
        body = {
            "phase": TITLE_ABSTRACT,
            "value": value,
            "expected_policy_id": before,
        }
        response = await request(self.db, MANAGER, "PUT", url(self.project, "ai/line"), body)
        assert response.status_code < 500, response.text
        latest = (await load_policy(self.db, self.project)).title_abstract.latest
        if latest is not None and str(latest.id) != before:
            self.hand.append(value)

    async def settle(self) -> None:
        """Every record gets an outcome: two agree on the ones without an answer, and one of
        the team rules on the others."""
        policy = await load_policy(self.db, self.project)
        loaded = await load_assignments(self.db, project_id=self.project, phase=TITLE_ABSTRACT)
        for record, snapshot in loaded.states(TITLE_ABSTRACT, policy).items():
            if snapshot.state.outcome is not None:
                continue
            if snapshot.decisions:
                await add_ruling(self.db, record, MANAGER, "exclude")
                continue
            for person in self.people[: 1 if policy.title_abstract.current == "one_person" else 2]:
                await add_decision(self.db, record, person, "exclude")

    async def leave(self) -> None:
        if len(self.people) > 2:
            gone = self.people.pop()
            await self.db.execute(
                text("DELETE FROM project_members WHERE project_id = :p AND user_id = :u"),
                {"p": str(self.project), "u": str(gone)},
            )
            await self.db.commit()


@pytest.mark.parametrize("seed", range(10))
async def test_methods_equal_a_recount_of_the_rows(db_session: AsyncSession, seed: int) -> None:
    story = _Story(db_session, seed)
    await story.begin()
    told: list[str] = []
    for n in range(45):
        told.append(await story.step())
        facts = await _match(db_session, story.project)
        counted = await _recount(db_session, story.project)
        assert {k: facts[k] for k in counted} == counted, (seed, told)
        assert [m["value"] for m in facts["line"]["moves"]] == story.hand, (seed, told)
        if n % 3:
            continue
        # What is held back while a record waits, had the last of them been answered now.
        then = await db_session.begin_nested()
        await story.settle()
        facts = await _match(db_session, story.project)
        counted = await _recount(db_session, story.project)
        assert counted["second_look"] is not None and counted["agreement"] is not None
        assert {k: facts[k] for k in counted} == counted, (seed, told, "settled")
        await then.rollback()


async def test_the_answers_after_the_match_are_told_from_those_before(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project, records, run = await reading_project(db, [ABSTRACT] * 3)
    for record in records:
        await store_reading(db, run, record, verdicts=("not_met", "not_mentioned"))
    await db.commit()
    await answer(db, MANAGER, records[0], "include")
    await findings(db, MANAGER, records[0])
    await answer(db, MANAGER, records[0], "exclude")  # changed after it
    await findings(db, MANAGER, records[1], show_now=True)
    await answer(db, MANAGER, records[1], "exclude")  # the first answer, after it
    await answer(db, MANAGER, records[2], "exclude")
    facts = await _match(db, project)
    assert facts["answers"] == {"before": 1, "after": 2, "changed_after": 1}
    assert facts["agreement"] == {"fitted": 1, "not_fitted": 0, "lost_finding": 0}


async def test_second_look_and_full_text_are_told(db_session: AsyncSession) -> None:
    db = db_session
    project, records = await match_project(db, [ABSTRACT] * 3, decides=None)
    await set_policy(db, project, title_abstract="one_person", full_text="one_person")
    await db.commit()
    await turn_on(db, project)
    (run,) = await runs(db, project)
    for record in records:
        await store_reading(db, run.id, record)
    await db.commit()
    for record in records:
        await answer(db, MANAGER, record, "exclude")
    path, body = url(project, "ai/differences"), {"phase": TITLE_ABSTRACT}
    assert (await _match(db, project))["second_look"] == {"kept": 0, "changed": 0, "waiting": 3}
    doors = {
        row["assignment_id"]: row["settle"]["confirms_decision_id"]
        for row in (await request(db, MANAGER, "POST", path, body)).json()["data"]
    }
    confirms = doors[str(records[0])]
    await answer(db, MANAGER, records[0], "exclude", confirms_decision_id=confirms)
    await answer(db, MANAGER, records[1], "include")
    facts = await _match(db, project)
    assert facts["second_look"] == {"kept": 1, "changed": 1, "waiting": 1}
    assert facts["full_text_answers_after"] == 0
    report = await db.scalar(
        text("SELECT id FROM screening_assignments WHERE project_id = :p AND phase = 'full_text'"),
        {"p": str(project)},
    )
    await answer(db, MANAGER, report, "include")
    assert (await _match(db, project))["full_text_answers_after"] == 1


async def _first(db: AsyncSession, project: UUID, shows: str = "before") -> None:
    ai = {"match": True, "shows": shows}
    assert (await save_choice(db, project, ai)).status_code == 200


async def _place(db: AsyncSession, project: UUID, who: UUID = MANAGER) -> None:
    body = {"phase": TITLE_ABSTRACT}
    response = await request(db, who, "POST", url(project, "ai/order"), body)
    assert response.status_code == 200, response.text


async def test_three_counts_findings_placed_unread_add_up(db_session: AsyncSession) -> None:
    db = db_session
    project, records, run = await reading_project(db, [ABSTRACT] * 6)
    before, opened, listed, placed, unread, later = records
    for record in (before, opened, listed, placed, later):
        await store_reading(db, run, record)
    await db.commit()
    await answer(db, MANAGER, before, "include")
    assert (await _match(db, project))["ai_first"] is None
    await _first(db, project)
    await _place(db, project)
    await findings(db, MANAGER, opened)
    await results(db, MANAGER, project, listed)
    for record in (opened, listed, placed, unread):
        await answer(db, MANAGER, record, "include")
    facts = await _match(db, project)
    counts = facts["ai_first"]
    assert counts == {
        "findings_shown": 1,
        "placed": 2,
        "neither": 1,
        "followed": None,  # a record still waits
        "not_followed": None,
    }
    assert facts["answers"] == {"before": 3, "after": 2, "changed_after": 0}

    # Left, the answers given under it stay counted, and one given under the tick is not.
    await _first(db, project, "after")
    await answer(db, MANAGER, later, "include")
    facts = await _match(db, project)
    assert facts["ai_first"] == counts | {"followed": 1, "not_followed": 0}
    assert facts["answers"] == {"before": 4, "after": 2, "changed_after": 0}


async def test_followed_and_not_followed_leave_out_unsure(db_session: AsyncSession) -> None:
    db = db_session
    project, records = await match_project(db, [ABSTRACT] * 6, decides=None)
    await set_policy(db, project, title_abstract="one_person", full_text="one_person")
    await db.commit()
    await turn_on(db, project)
    run = (await runs(db, project))[0].id
    out = {"side": "exclude", "verdicts": ("not_met", "not_mentioned"), "match": 5}
    unsure = {"side": "unsure", "verdicts": ("met", "not_mentioned")}
    given = zip(records, (out, out, {}, {}, unsure, out), strict=True)
    for record, reading in given:
        await store_reading(db, run, record, **reading)
    await db.commit()
    await _first(db, project)
    await _place(db, project)
    for record in records[:5]:
        await findings(db, MANAGER, record)
    decisions = ("exclude", "include", "maybe", "exclude", "exclude", "include")
    for record, decision in zip(records, decisions, strict=True):
        await answer(db, MANAGER, record, decision)
    counts = (await _match(db, project))["ai_first"]
    # Followed: the first, and the third, as Maybe keeps the record. Not: the second and fourth.
    # The last one was placed only, so its suggestion was never shown.
    assert (counts["followed"], counts["not_followed"]) == (2, 2)
    assert (counts["findings_shown"], counts["placed"], counts["neither"]) == (5, 1, 0)


async def test_findings_opened_without_a_suggestion_are_neither_followed_nor_not(
    db_session: AsyncSession,
) -> None:
    """An outdated reading suggests nothing, so no answer follows it or goes against it."""
    db = db_session
    project, (shown, outdated), run = await reading_project(db, [ABSTRACT] * 2)
    for record in (shown, outdated):
        await store_reading(db, run, record)
    await db.commit()
    await _first(db, project)
    assert (await findings(db, MANAGER, shown))["side"] == "include"
    await answer(db, MANAGER, shown, "include")
    await set_criteria(db, project, {"inclusion": ["Children"], "exclusion": []})
    await db.commit()
    assert (await findings(db, MANAGER, outdated))["side"] is None
    await answer(db, MANAGER, outdated, "exclude")

    counts = (await _match(db, project))["ai_first"]

    assert counts["findings_shown"] == 2
    assert (counts["followed"], counts["not_followed"]) == (1, 0)


async def test_a_suggestion_counts_though_the_findings_were_seen_before_it(
    db_session: AsyncSession,
) -> None:
    """Shown now under the tick, then opened again under AI first, which adds the side."""
    db = db_session
    project, (record,), run = await reading_project(db, [ABSTRACT])
    await store_reading(db, run, record)
    await db.commit()
    assert (await findings(db, MANAGER, record, show_now=True))["side"] is None
    await _first(db, project)
    assert (await findings(db, MANAGER, record))["side"] == "include"
    await answer(db, MANAGER, record, "exclude")

    counts = (await _match(db, project))["ai_first"]

    assert (counts["followed"], counts["not_followed"]) == (0, 1)


async def test_ai_first_counts_what_was_shown_before_the_answer(db_session: AsyncSession) -> None:
    db = db_session
    project, (opened_after, read_twice, listed), run = await reading_project(db, [ABSTRACT] * 3)
    out: dict[str, Any] = {"side": "exclude", "verdicts": ("not_met", "not_mentioned"), "match": 5}
    for record in (opened_after, read_twice, listed):
        await store_reading(db, run, record)
    await db.commit()
    await _first(db, project)
    # Opened only once it was answered: nothing was shown before, and nothing was followed.
    await answer(db, MANAGER, opened_after, "include")
    await findings(db, MANAGER, opened_after)
    # Two readings opened: the answer goes with the later one.
    assert (await findings(db, MANAGER, read_twice))["side"] == "include"
    await store_reading(db, await new_run(db, project), read_twice, **out)
    await db.commit()
    assert (await findings(db, MANAGER, read_twice))["side"] == "exclude"
    await answer(db, MANAGER, read_twice, "exclude")
    # Listed in Second look, which says what the AI found, and answered again.
    await answer(db, MANAGER, listed, "exclude")
    body = {"phase": TITLE_ABSTRACT}
    shown = await request(db, MANAGER, "POST", url(project, "ai/differences"), body)
    assert [d["assignment_id"] for d in shown.json()["data"]] == [str(listed)]
    await answer(db, MANAGER, listed, "exclude", rationale="again")

    assert (await _match(db, project))["ai_first"] == {
        "findings_shown": 2,
        "placed": 0,
        "neither": 1,
        "followed": 1,
        "not_followed": 0,
    }


async def test_an_answer_after_ai_first_and_the_tick_is_not_after_seeing_the_ai(
    db_session: AsyncSession,
) -> None:
    """Only placed under AI first, then answered under the tick: it may come to Second look."""
    db = db_session
    project, (record,), run = await reading_project(db, [ABSTRACT])
    await store_reading(db, run, record)
    await db.commit()
    await _first(db, project)
    await _place(db, project)
    await _first(db, project, "after")
    await answer(db, MANAGER, record, "exclude")
    facts = await _match(db, project)
    assert facts["answers"] == {"before": 1, "after": 0, "changed_after": 0}
    assert facts["second_look"]["waiting"] == 1
    assert sum(facts["ai_first"][k] for k in ("findings_shown", "placed", "neither")) == 0
    assert facts == facts | await _recount(db, project)


def _hour(n: int) -> datetime:
    return LONG_AGO + timedelta(hours=n)


async def test_a_change_is_against_the_last_answer_of_one_s_own_before_it(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project, (twice, ruled), run = await reading_project(db, [ABSTRACT] * 2)
    for record in (twice, ruled):
        reading = await store_reading(db, run, record, at=_hour(0))
        await add_view(db, reading, record, MANAGER, at=_hour(3))
        await add_decision(db, record, MANAGER, "exclude", created_at=_hour(4))
    await add_decision(db, twice, MANAGER, "include", created_at=_hour(1))
    await add_decision(db, twice, MANAGER, "exclude", created_at=_hour(2))
    await add_decision(db, ruled, MANAGER, "exclude", created_at=_hour(1))
    await add_ruling(db, ruled, MANAGER, "include", created_at=_hour(2))  # no answer
    await db.commit()
    facts = await _match(db, project)
    assert facts["answers"] == {"before": 0, "after": 2, "changed_after": 0}


async def test_a_second_look_is_told_by_what_first_settled_it(db_session: AsyncSession) -> None:
    db = db_session
    project, records, run = await reading_project(db, [ABSTRACT] * 4)
    kept_first, undone, again, further = records
    colleague = await add_member(db, project, "reviewer")
    for record in records:
        reading = await store_reading(db, run, record, at=_hour(0))
        await add_decision(db, record, MANAGER, "exclude", created_at=_hour(1))
        if record != further:
            await add_view(db, reading, record, MANAGER, what="second_look", at=_hour(2))
    await add_decision(db, kept_first, MANAGER, "exclude", created_at=_hour(3))
    await add_decision(db, kept_first, MANAGER, "include", created_at=_hour(4))
    mistaken = await add_decision(db, undone, MANAGER, "include", created_at=_hour(3))
    await withdraw_decision(db, undone, MANAGER, mistaken)
    await add_decision(db, undone, MANAGER, "exclude", created_at=_hour(4))
    # Settled, and then ruled on by one who had not seen it: it waits again, and only that.
    await add_decision(db, again, MANAGER, "exclude", created_at=_hour(3))
    await add_ruling(db, again, colleague, "exclude", created_at=_hour(4))
    await db.commit()
    assert (await _match(db, project))["second_look"] == {"kept": 2, "changed": 0, "waiting": 2}

    article = await db.scalar(
        text("SELECT article_id FROM screening_assignments WHERE id = :i"), {"i": str(further)}
    )
    (report,) = await enroll_articles(db, project, [article], by=MANAGER, phase="full_text")
    await add_decision(db, report, MANAGER, "include")
    await db.commit()
    assert (await _match(db, project))["second_look"]["waiting"] == 1


async def test_a_full_text_answer_is_told_only_once_the_report_has_an_outcome(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project, (record,) = await match_project(db, [ABSTRACT], decides=None)
    await set_policy(db, project, title_abstract="one_person", full_text="two_people")
    people = [await add_member(db, project, "reviewer") for _ in range(2)]
    await db.commit()
    await turn_on(db, project)
    (run,) = await runs(db, project)
    reading = await store_reading(db, run.id, record, at=LONG_AGO)
    await db.commit()
    await answer(db, people[0], record, "include")
    await add_view(db, reading, record, people[0], at=LONG_AGO)
    report = await db.scalar(
        text("SELECT id FROM screening_assignments WHERE project_id = :p AND phase = 'full_text'"),
        {"p": str(project)},
    )
    before = await _match(db, project)
    await add_decision(db, report, people[0], "include")
    await db.commit()
    assert await _match(db, project) == before
    assert before["full_text_answers_after"] == 0
    await add_decision(db, report, people[1], "include")
    await db.commit()
    assert (await _match(db, project))["full_text_answers_after"] == 1


async def test_a_ruling_by_somebody_who_had_seen_it_is_told(db_session: AsyncSession) -> None:
    db = db_session
    project, (record,), run = await reading_project(db, [ABSTRACT], decides="two_people")
    people = [await add_member(db, project, "reviewer") for _ in range(2)]
    await store_reading(db, run, record)
    await db.commit()
    path = f"/api/v1/screening/assignments/{record}"
    for who, said in zip(people, ("exclude", "include"), strict=True):
        await add_decision(db, record, who, said)
    await db.commit()
    read = (await request(db, people[0], "GET", path)).json()["data"]
    assert (await findings(db, people[0], record))["state"] == "shown"
    given = [read["my_decision"]["id"], read["peer_decisions"][0]["id"]]
    body = {"ruled_on_decision_ids": given, "decision": "include"}
    ruled = await request(db, people[0], "POST", f"{path}/arbitration", body)
    assert ruled.status_code == 200, ruled.text
    facts = await _match(db, project)
    assert (facts["rulings_after"], facts["line"]["value"]) == (1, None)
    assert facts["answers"] == {"before": 2, "after": 0, "changed_after": 0}
    # Somebody had seen it before the outcome was reached: no word on agreement.
    assert facts["agreement"] == {"fitted": 0, "not_fitted": 0, "lost_finding": 0}


# --- what it tells ------------------------------------------------------------------------------


async def test_no_ai_no_facts(db_session: AsyncSession) -> None:
    project, _records = await match_project(db_session, [ABSTRACT])
    assert await _facts(db_session, project) is None


async def test_nothing_tells_that_a_colleague_answered(db_session: AsyncSession) -> None:
    db = db_session
    project, (record, _other), run = await reading_project(db, [ABSTRACT] * 2, decides="two_people")
    first, second = [await add_member(db, project, "reviewer") for _ in range(2)]
    await store_reading(db, run, record)
    await db.commit()
    before = await _match(db, project, second)
    await add_decision(db, record, first, "exclude")
    await db.commit()
    assert await _match(db, project, second) == before
    await add_decision(db, record, second, "include")  # they differ: no outcome yet
    await db.commit()
    assert (await findings(db, first, record))["state"] == "shown"
    assert await _match(db, project, MANAGER) == before


@pytest.mark.parametrize("decides", ["one_person", "two_people"])
async def test_what_the_ai_found_is_not_counted_while_a_record_waits(
    db_session: AsyncSession, decides: str
) -> None:
    """Read before and after one answer, the figures would tell what the AI found there."""
    db = db_session
    project, records, run = await reading_project(db, [ABSTRACT] * 2, decides=decides)
    people = [await add_member(db, project, "reviewer") for _ in range(2)]
    viewer = await add_member(db, project, "viewer")
    for record in records:
        await store_reading(db, run, record)
    await db.commit()

    async def told() -> list[tuple[Any, Any]]:
        read = [await _match(db, project, who) for who in (MANAGER, *people, viewer)]
        return [(facts["second_look"], facts["agreement"]) for facts in read]

    held_back = [(None, None)] * 4
    assert await told() == held_back
    for person in people if decides == "two_people" else people[:1]:
        await add_decision(db, records[0], person, "exclude")
    await db.commit()
    assert await told() == held_back
    if decides == "two_people":
        for person, said in zip(people, ("exclude", "include"), strict=True):
            await add_decision(db, records[1], person, said)
            await db.commit()
            assert await told() == held_back
        await add_ruling(db, records[1], people[0], "exclude")
    else:
        await add_decision(db, records[1], people[1], "exclude")
    await db.commit()
    found = {"kept": 0, "changed": 0, "waiting": 2}
    assert await told() == [(found, {"fitted": 0, "not_fitted": 2, "lost_finding": 0})] * 4


@pytest.mark.parametrize("was_read", [False, True])
async def test_a_record_selected_elsewhere_holds_the_figures_back_only_when_it_was_read(
    db_session: AsyncSession, was_read: bool
) -> None:
    """Nobody is asked about it, but somebody may answer it."""
    db = db_session
    project, (record, chosen), run = await reading_project(db, [ABSTRACT] * 2)
    await store_reading(db, run, record)
    if was_read:
        await store_reading(db, run, chosen)
    article = await db.scalar(
        text("SELECT article_id FROM screening_assignments WHERE id = :i"), {"i": str(chosen)}
    )
    db.add(
        ExternalSelection(
            project_id=project, article_id=article, source="Registry", created_by=MANAGER
        )
    )
    await add_decision(db, record, MANAGER, "exclude")
    await db.commit()
    facts = await _match(db, project)
    assert (facts["second_look"] is None, facts["agreement"] is None) == (was_read, was_read)


async def test_not_scored_records_are_named_by_reason(db_session: AsyncSession) -> None:
    db = db_session
    project, records, run = await reading_project(db, [ABSTRACT, ABSTRACT, None, ABSTRACT])
    await store_reading(db, run, records[0])
    await store_reading(db, run, records[1], outcome="failed")
    await store_reading(db, run, records[2], outcome="no_abstract")
    await db.commit()
    facts = await _match(db, project)
    assert (facts["read"], facts["outdated"]) == (1, 0)
    assert facts["not_scored"] == {"no_abstract": 1, "failed": 1}
    assert len(facts["models"]) == len(facts["prompt_versions"]) == 1
    assert facts["first_read_at"] == facts["last_read_at"] is not None
    # Read again and scored, it is named no more.
    await store_reading(db, await new_run(db, project), records[1])
    await db.commit()
    assert (await _match(db, project))["not_scored"] == {"no_abstract": 1, "failed": 0}


async def test_old_pre_screens_are_named_once(db_session: AsyncSession) -> None:
    db = db_session
    project, records = await match_project(db, [ABSTRACT] * 3)
    old = await make_run(db, project, MANAGER, records, created_at=LONG_AGO)
    for record in records[:2]:
        await add_suggestion(db, old, record)
    await add_suggestion(db, old, records[2], outcome="failed")
    for record in records:
        await add_decision(db, record, MANAGER, "exclude")
    await db.commit()
    facts = await _facts(db, project)
    assert facts is not None and facts["title_abstract"] is None
    (run,) = facts["earlier_runs"]
    assert (run["records"], datetime.fromisoformat(run["ran_at"])) == (2, LONG_AGO)
    # The match counts none of it.
    await turn_on(db, project)
    facts = await _facts(db, project)
    assert facts is not None and facts["earlier_runs"] == [run]
    match = facts["title_abstract"]
    assert (match["read"], match["outdated"], match["models"]) == (0, 0, [])
    assert match["agreement"] == {"fitted": 0, "not_fitted": 0, "lost_finding": 0}
    assert match["second_look"]["waiting"] == 0


async def test_every_member_reads_the_same_facts(db_session: AsyncSession) -> None:
    db = db_session
    project, records, run = await reading_project(db, [ABSTRACT] * 2)
    for record in records:
        await store_reading(db, run, record)
    await db.commit()
    await answer(db, MANAGER, records[0], "exclude")
    await findings(db, MANAGER, records[0])
    facts = await _facts(db, project)
    for role in ("reviewer", "viewer"):
        assert await _facts(db, project, await add_member(db, project, role)) == facts


async def test_it_stays_told_after_the_tick_is_off(db_session: AsyncSession) -> None:
    db = db_session
    project, records, run = await reading_project(db, [ABSTRACT])
    await store_reading(db, run, records[0])
    await db.commit()
    await answer(db, MANAGER, records[0], "include")
    on = await _match(db, project)
    assert (await save_choice(db, project, {"match": False})).status_code == 200
    off = await _match(db, project)
    assert on["agreement"] == {"fitted": 1, "not_fitted": 0, "lost_finding": 0}
    assert off | {"line": None} == on | {"line": None}


# --- the random check -----------------------------------------------------------------------------


async def _import(db: AsyncSession, project: UUID) -> list[UUID]:
    """Eleven more records, as of now: the whole test is one transaction."""
    articles = [
        await make_screening_article(db, project, title=f"New {i}", abstract=ABSTRACT)
        for i in range(11)
    ]
    return await enroll_articles(db, project, articles, by=MANAGER, enrolled_at=datetime.now(UTC))


async def test_every_check_is_named_given_up_ones_too(db_session: AsyncSession) -> None:
    project, records, run = await check_project(db_session, 12, against=[0, 1])
    first = await started(db_session, project)
    facts = await _facts(db_session, project)
    assert facts is not None
    (open_,) = facts["checks"]
    figures = ("answered", "kept", "dropped", "shown_percent", "placed_before", "seen_before")
    assert {open_[k] for k in (*figures, "left_the_review", "changed_later", "ended_at")} == {None}
    assert (open_["number"], open_["drawn"], open_["people"]) == (1, 12, 1)

    await answer_all(db_session, MANAGER, first["next"][:2])
    assert (await ask_check(db_session, project, "give_up", first["check_id"])).status_code == 200

    more = await _import(db_session, project)
    for at, record in enumerate(more):
        await store_reading(db_session, run, record, **(AGAINST if at == 0 else {}))
    await db_session.commit()
    second = await started(db_session, project)
    await answer_all(db_session, MANAGER, second["next"])
    result = (await finished(db_session, project, second["check_id"]))["result"]

    facts = await _facts(db_session, project)
    assert facts is not None
    given_up, done = facts["checks"]
    assert (given_up["ended_how"], given_up["answered"], given_up["kept"]) == ("given_up", 2, 2)
    assert given_up["dropped"] is None and given_up["shown_percent"] is None
    assert (done["number"], done["ended_how"], done["drawn"]) == (2, "finished", 11)
    assert {k: done[k] for k in figures} == {k: result[k] for k in figures}
    assert done["changed_later"] == 0
    assert done["model"] == facts["title_abstract"]["models"][0]
    assert done["prompt_version"] == facts["title_abstract"]["prompt_versions"][0]


async def test_an_answer_changed_after_the_check_is_told_not_counted_anew(
    db_session: AsyncSession,
) -> None:
    project, records, _ = await check_project(db_session, 10)
    check = await started(db_session, project)
    await answer_all(db_session, MANAGER, records)
    await finished(db_session, project, check["check_id"])
    await answer(db_session, MANAGER, records[0], "exclude")

    facts = await _facts(db_session, project)
    assert facts is not None
    (told,) = facts["checks"]
    assert (told["kept"], told["changed_later"]) == (10, 1)


async def test_an_answer_taken_back_after_the_check_is_not_told(db_session: AsyncSession) -> None:
    project, records, _ = await check_project(db_session, 10)
    check = await started(db_session, project)
    await answer_all(db_session, MANAGER, records[:-1])
    last = (await answer(db_session, MANAGER, records[-1], "include"))["my_decision"]["id"]
    await finished(db_session, project, check["check_id"])
    body = {"phase": TITLE_ABSTRACT, "decision_id": last}
    undone = await request(db_session, MANAGER, "POST", url(project, "undo"), body)
    assert undone.status_code == 200, undone.text

    facts = await _facts(db_session, project)
    assert facts is not None
    (told,) = facts["checks"]
    assert (told["kept"], told["changed_later"]) == (10, 0)


async def test_a_review_without_a_check_names_none(db_session: AsyncSession) -> None:
    project, _, _ = await check_project(db_session, 1)
    facts = await _facts(db_session, project)
    assert facts is not None and facts["checks"] == []


@pytest.mark.parametrize("seed", range(6))
async def test_methods_equal_a_recount_with_checks_in_the_sequence(
    db_session: AsyncSession, seed: int
) -> None:
    chance = random.Random(seed)
    decides = chance.choice(["one_person", "two_people"])
    project, _, run = await check_project(db_session, 11, against=[2, 5], decides=decides)
    people = [MANAGER]
    if decides == "two_people":
        people.append(await add_member(db_session, project, "reviewer"))
    await db_session.commit()

    async def same(told: str) -> None:
        facts = await _facts(db_session, project)
        assert facts is not None
        counted = await _recount(db_session, project)
        phase = facts["title_abstract"]
        assert {k: phase[k] for k in counted} == counted, (seed, told)
        by_hand = await _recount_checks(db_session, project)
        assert [{k: c[k] for k in by_hand[0]} for c in facts["checks"]] == by_hand, (seed, told)

    for part in range(2):
        limiter.reset()
        check = await started(db_session, project)
        await same("started")
        for record in check["next"]:
            said = chance.choice(["include", "maybe", "include", "exclude"])
            for person in people:
                await answer_all(db_session, person, [UUID(record)], said)
        await same("answered")
        end = "give_up" if chance.random() < 0.4 else "finish"
        response = await ask_check(db_session, project, end, check["check_id"])
        assert response.status_code == 200, response.text
        await same(end)
        for record in chance.sample(check["next"], 4):
            now = chance.choice(["include", "exclude"])
            await add_ruling(db_session, UUID(record), MANAGER, now)
        await db_session.commit()
        await same("changed")
        if part == 0:
            for record in await _import(db_session, project):
                await store_reading(db_session, run, record, **chance.choice([AGAINST, {}]))
            await db_session.commit()
