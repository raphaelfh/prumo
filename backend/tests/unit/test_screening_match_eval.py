"""The comparison tool of the AI match: figures worked by hand, and what may be sent when.

No model is ever called: the runner is given a stub in place of the call and of the build.
"""

from __future__ import annotations

import asyncio
import csv
import dataclasses
import hashlib
import io
import json
import os
import random
import re
import signal
import subprocess
import sys
import time
import zipfile
from collections.abc import Callable
from pathlib import Path
from typing import Any

import httpx
import pytest
from openai import AsyncOpenAI
from pydantic_ai.exceptions import ModelHTTPError
from pydantic_ai.models import override_allow_model_requests
from pydantic_ai.models.openai import OpenAIChatModel
from pydantic_ai.providers.openai import OpenAIProvider
from screening_match_eval import prepare, runner, scoring
from screening_match_eval.manifest import (
    COCHRANE,
    COCHRANE_REVIEWS,
    SEED,
    SYNERGY,
    CochraneReview,
    EvalRecord,
    EvalReview,
    EvalSet,
    Role,
    load_set,
    save_set,
)
from screening_match_eval.scoring import (
    Reading,
    average_precision,
    chosen_rule,
    kept_above_line,
    share,
    unread_at_95,
    upper_limit,
)

from app.llm.extractor import CallOptions, LlmUsage, attach_failed_usage, extract_structured
from app.llm.prompts import screening_match as prompt
from app.llm.provider import build_model
from app.schemas.screening_match import MatchCriterion, MatchFinding, MatchOutput, MatchRecord
from app.services import screening_ai_runner as product

BACKEND = Path(__file__).parents[2]
ABOUT = {"kept_means": "included in the review"}


# --- figures worked by hand -------------------------------------------------------------


def test_average_precision_worked_by_hand() -> None:
    # kept, other, kept: 1/1 * 1/2 + 2/3 * 1/2
    assert average_precision([(90, True, 1), (80, False, 1), (70, True, 1)]) == pytest.approx(5 / 6)
    assert average_precision([(90, True, 1), (80, True, 1), (70, False, 1)]) == 1.0


def test_average_precision_takes_ties_together_in_any_order() -> None:
    tied = [(50, True, 1.0), (50, False, 1.0), (50, False, 1.0)]
    assert average_precision(tied) == pytest.approx(1 / 3)
    assert average_precision(tied[::-1]) == pytest.approx(1 / 3)


def test_average_precision_counts_weights() -> None:
    # the other record stands for 9: 1/1 * 1/2 + 2/11 * 1/2... the second kept comes last
    items = [(90, True, 1.0), (80, False, 9.0), (70, True, 1.0)]
    assert average_precision(items) == pytest.approx(0.5 + 0.5 * 2 / 11)


def test_average_precision_without_a_kept_record_is_nothing() -> None:
    assert average_precision([(90, False, 1)]) is None


def test_unread_at_95_worked_by_hand() -> None:
    # 20 kept: 19 of them are 95%; the 19th stands at 40, with one other record above it.
    kept = [(100 - 3 * i, True, 1.0) for i in range(19)] + [(1, True, 1.0)]
    others = [(99, False, 1.0), (30, False, 6.0), (0, False, 3.0)]
    # unread: the last kept, 6 and 3, out of 30
    assert unread_at_95(kept + others) == pytest.approx(10 / 30)
    tied = [(50, True, 1.0), (50, False, 1.0), (10, False, 2.0)]
    assert unread_at_95(tied) == pytest.approx(0.5)


def test_share_is_weighted_and_empty_is_nothing() -> None:
    assert share([(True, 1.0), (False, 3.0)]) == 0.25
    assert share([]) is None


def test_the_line_is_the_plans_rule() -> None:
    matches = list(range(1, 59))
    assert scoring.line_of(matches) == 3  # 58 * 5 // 100 = 2: the third from below
    assert sum(m >= 3 for m in matches) == 56
    assert scoring.line_of(matches[:9]) is None


def test_kept_above_the_line_uses_what_there_is() -> None:
    assert kept_above_line(list(range(9)), 10) is None
    assert kept_above_line([70] * 50, 30) == (30, 1.0)
    # only 50 kept in the sample: all 50 are used, and 2 stand below
    assert kept_above_line(list(range(50)), 60) == (50, pytest.approx(48 / 50))


@pytest.mark.parametrize(
    ("differences", "rule"),
    [
        ([0.03] * 6, "mean"),
        ([0.029] * 6, "overall"),
        ([0.2, 0.2, 0.2, 0.2, -0.01, -0.01], "overall"),  # better in 4 only
        ([0.05, 0.05, 0.05, 0.05, 0.05, -0.05], "mean"),
        ([0.05] * 5, None),  # five reviews cannot decide
        ([0.05, 0.05, 0.05, 0.05, 0.05, None], None),
    ],
)
def test_the_rule_is_the_plans(differences: list[float | None], rule: str | None) -> None:
    pairs = [(None if d is None else 0.5, None if d is None else 0.5 + d) for d in differences]
    assert chosen_rule(pairs) == rule


def _readings(role: Role, matches: list[tuple[int, bool, str]], review: str) -> list[Reading]:
    return [
        Reading(
            review=review,
            record=f"{review}:{n}",
            role=role,
            kept=kept,
            weight=1.0,
            match={"overall": m, "mean": m},
            shown={"overall": side, "mean": side},  # type: ignore[dict-item]
            findings=2,
            lost=0,
        )
        for n, (m, kept, side) in enumerate(matches)
    ]


def test_the_two_stop_figures_worked_by_hand() -> None:
    ten = [(80, True, "include")] * 18
    rows: list[Reading] = []
    for i in range(6):
        extra = (
            [(29, True, "exclude"), (30, True, "unsure")] if i < 4 else [(80, True, "include")] * 2
        )
        rows += _readings("deciding", [*ten, *extra, (10, False, "exclude")], f"r{i}")
    rows += _readings("reported", [(0, True, "exclude")] * 50, "s")
    rows += _readings("trial", [(0, True, "exclude")] * 50, "t")

    report = scoring.build_report(rows, repeats=[], failed=[], about=ABOUT)

    # 4 of 120 kept records under 30, and the same 4 suggested Exclude
    assert report["rule"] == "overall"
    for figure in report["stops"].values():
        assert (figure["count"], figure["kept"], figure["stop"]) == (4, 120, False)
        assert figure["share"] == pytest.approx(4 / 120)
        assert figure["upper"] == pytest.approx(upper_limit(4, 120))
        # The review that causes a figure is seen.
        assert [(r["review"], r["count"], r["kept"]) for r in figure["reviews"]] == [
            *((f"r{i}", 1, 20) for i in range(4)),
            *((f"r{i}", 0, 20) for i in (4, 5)),
        ]
    text = scoring.report_markdown(report)
    assert "4 of 120, 3.3% (limit 10%; one-sided 95% upper limit 7.5%)" in text
    assert "  - r0: 1 of 20, 5.0% (upper limit 21.6%)" in text
    assert "included in the end" in text and "no clear reason to change" in text

    worse = [r for r in rows if r.role != "deciding"]
    for i in range(6):
        worse += _readings(
            "deciding",
            [*[(80, True, "include")] * 8, (29, True, "exclude"), (29, True, "unsure")],
            f"r{i}",
        ) + _readings("deciding", [(10, False, "exclude")], f"r{i}")
    stops = scoring.build_report(worse, repeats=[], failed=[], about=ABOUT)["stops"]
    assert (stops["kept_under_30"]["stop"], stops["kept_suggested_exclude"]["stop"]) == (True, True)


@pytest.mark.parametrize(
    ("count", "of", "percent"),
    # The exact limits of the method report; none of n is 1 - 0.05 ** (1 / n).
    [(0, 197, 1.5), (5, 197, 5.3), (9, 197, 7.8), (10, 197, 8.5), (19, 197, 13.8), (20, 197, 14.4)],
)
def test_the_upper_limit_is_exact(count: int, of: int, percent: float) -> None:
    assert round(100 * upper_limit(count, of), 1) == percent


def test_the_upper_limit_at_its_ends() -> None:
    assert upper_limit(0, 10) == pytest.approx(1 - 0.05**0.1)
    assert upper_limit(10, 10) == 1.0


def test_the_others_above_the_median_kept_record_are_named_by_id_only() -> None:
    rows = _readings(
        "deciding",
        [(60, True, "include"), (70, True, "include"), (80, True, "include")]
        + [(70, False, "include"), (71, False, "include"), (90, False, "include")],
        "r",
    )
    rows += _readings("trial", [(10, True, "include"), (99, False, "include")], "t")

    report = scoring.build_report(rows, repeats=[], failed=[], about=ABOUT)

    assert report["others_above"] == [{"review": "r", "median": 70, "records": ["r:5", "r:4"]}]
    assert "- r, above 70: r:5, r:4" in scoring.report_markdown(report)


def test_the_report_can_be_read_without_the_code() -> None:
    names = {"CD013042": "Lateral elbow pain", "CD015432": "Ibuprofen in children"}
    rows: list[Reading] = []
    for name in names:
        rows += _readings("deciding", [(80, True, "include"), (10, False, "exclude")], name)

    text = scoring.report_markdown(
        scoring.build_report(rows, repeats=[], failed=[], about=ABOUT, names=names)
    )

    assert "  - CD013042, Lateral elbow pain: 0 of 1, 0.0%" in text
    assert "- CD015432, Ibuprofen in children, above 80: none" in text
    # What was typed by hand is said, for the reviews of this report only.
    assert COCHRANE["CD013042"].changes[0] in text
    assert COCHRANE["CD012268"].changes[0] not in text
    # The columns that decide are explained.
    for column in ("Average precision", "Left unread at 95% of kept", "Kept above the line"):
        assert f"- **{column}**" in text


def test_the_report_shows_the_numbers_behind_the_rule() -> None:
    rows: list[Reading] = []
    for i in range(6):
        for n, (kept, overall, mean) in enumerate([(True, 50, 90), (False, 60 if i else 10, 20)]):
            sides: Any = {"overall": "unsure", "mean": "unsure"}
            match: Any = {"overall": overall, "mean": mean}
            rows.append(Reading(f"r{i}", f"r{i}:{n}", "deciding", kept, 1.0, match, sides, 1, 0))

    report = scoring.build_report(rows, repeats=[], failed=[], about=ABOUT)

    # Overall puts the kept one second (0.5) in five reviews and first in one; the mean always first.
    assert report["rule"] == "mean"
    text = scoring.report_markdown(report)
    assert "overall rating 0.583, mean of the criteria 1.000, difference +0.417" in text
    assert "The mean did better in 5 of 6 reviews" in text
    assert "at least +0.03 and 5 reviews" in text


def test_a_figure_without_a_record_is_not_called_fine() -> None:
    text = scoring.report_markdown(scoring.build_report([], repeats=[], failed=[], about=ABOUT))

    assert "Fine." not in text
    assert text.count("Not known") == 2


def test_the_report_names_the_records_that_were_not_read_and_how_many_were_kept() -> None:
    rows = _readings("deciding", [(80, True, "include"), (10, False, "exclude")], "r")
    failed = [("r", True), ("r", True), ("r", False), ("t", True)]

    report = scoring.build_report(rows, repeats=[], failed=failed, about=ABOUT)

    assert report["failed"] == 4
    (review,) = report["reviews"]
    assert (review["failed"], review["kept_failed"]) == (3, 2)
    assert (report["deciding"]["failed"], report["deciding"]["kept_failed"]) == (3, 2)
    text = scoring.report_markdown(report)
    assert "Not read (kept)" in text and "| 3 (2) |" in text


# --- the runner, with a stub in place of the model ----------------------------------------

CRITERIA = [
    MatchCriterion(id="c1", kind="inclusion", text="Adults"),
    MatchCriterion(id="c2", kind="exclusion", text="Animal study"),
]


def _review(name: str, role: Role, kept: int, others: int) -> EvalReview:
    records = [
        EvalRecord(
            id=f"{name}-{i}",
            kept=i < kept,
            sent=MatchRecord(title=f"{name} {i}", abstract=f"We studied adults, group {i}."),
        )
        for i in range(kept + others)
    ]
    return EvalReview(
        id=name,
        title=f"Review {name}",
        role=role,
        question="Q?",
        criteria=CRITERIA,
        kept_total=kept * 2,
        others_total=others * 30,
        without_abstract=1,
        short_abstract=0,
        same_trial=0,
        merged=0,
        records=records,
    )


def _set(size: int = 20) -> EvalSet:
    """``size`` records: a trial review, two that decide and one that is only reported."""
    each = size // 4
    roles: list[tuple[str, Role]] = [
        ("trial", "trial"),
        ("one", "deciding"),
        ("two", "deciding"),
        ("syn", "reported"),
    ]
    return EvalSet(notes=[], reviews=[_review(n, r, 2, each - 2) for n, r in roles])


class Stub:
    """Counts what would have been sent, and answers like a model."""

    def __init__(self, tokens: int = 100) -> None:
        self.sent: list[str] = []
        self.built: list[tuple[str, str, str]] = []
        self.tokens = tokens
        self.fail: BaseException | None = None
        self.options: CallOptions | None = None

    def build(self, provider: str, model: str, *, api_key: str, allow_global_key: bool) -> str:
        assert allow_global_key is False
        self.built.append((provider, model, api_key))
        return "model"

    async def call(
        self, *, output_model: type[Any], user_prompt: str, options: CallOptions, **_: Any
    ) -> Any:
        assert output_model is MatchOutput
        self.options = options
        self.sent.append(user_prompt)
        if self.fail is not None:
            raise self.fail
        reply = MatchOutput(
            findings=[
                MatchFinding(n=1, quotes=["studied adults"], verdict="met"),
                MatchFinding(n=2, quotes=[], verdict="not_mentioned"),
            ],
            rating=80,
            side="include",
            sentence="Adults.",
        )
        return reply, LlmUsage(self.tokens, 0, ["r"])


KEY = {runner.ENV_KEY: "a-test-key"}


@pytest.fixture
def folders(tmp_path: Path) -> tuple[Path, Path]:
    save_set(tmp_path / "data", _set())
    return tmp_path / "data", tmp_path / "report"


def _start(
    folders: tuple[Path, Path],
    stub: Stub,
    *extra: str,
    environ: dict[str, str] | None = None,
    say: Callable[[str], str] = lambda _: "yes",
    budget: int = 1_000_000,
) -> int:
    data, out = folders
    argv = ["--data", str(data), "--provider", "openai", "--model", "gpt-5.6-luna"]
    argv += ["--out", str(out), "--budget-tokens", str(budget), *extra]
    return runner.main(
        argv, environ=KEY if environ is None else environ, ask=say, call=stub.call, build=stub.build
    )


SONNET = ("--provider", "anthropic", "--model", "claude-sonnet-5-6")


def test_another_effort_is_another_run_and_low_keeps_its_keys(folders: tuple[Path, Path]) -> None:
    data, out = folders
    low, medium = Stub(), Stub()

    assert _start(folders, low, *SONNET) == 0
    before = (out / "replies.jsonl").read_text(encoding="utf-8")
    assert _start((data, out.with_name("medium")), medium, *SONNET, "--effort", "medium") == 0

    assert low.options is not None and low.options.effort == "low"
    assert medium.options is not None
    assert medium.options == dataclasses.replace(low.options, effort="medium")
    assert len(medium.sent) == len(low.sent) > 0
    assert (out / "replies.jsonl").read_text(encoding="utf-8") == before
    report = (out.with_name("medium") / "report.md").read_text(encoding="utf-8")
    assert "- effort: medium" in report
    tasks = [
        runner._tasks(load_set(data), "anthropic", "claude-sonnet-5-6", effort)
        for effort in ("low", "medium")
    ]
    assert not {t.key for t in tasks[0]} & {t.key for t in tasks[1]}
    asked = ["anthropic", "claude-sonnet-5-6", prompt.VERSION]
    first = tasks[0][0]
    asked += [first.record.id, first.copy, first.user_prompt]  # type: ignore[list-item]
    assert first.key == hashlib.sha256(json.dumps(asked).encode()).hexdigest()


def test_each_effort_has_a_report_folder_of_its_own() -> None:
    args = [*SONNET, "--dry-run"]
    assert runner._parse(args).out == f"{runner.HOME}/report"
    assert runner._parse([*args, "--effort", "low"]).out == f"{runner.HOME}/report"
    assert runner._parse([*args, "--effort", "medium"]).out == f"{runner.HOME}/report-medium"
    assert runner._parse([*args, "--effort", "medium", "--out", "x"]).out == "x"


def test_an_effort_is_refused_for_a_model_that_takes_none(folders: tuple[Path, Path]) -> None:
    stub = Stub()
    with pytest.raises(SystemExit, match="takes no effort"):
        _start(folders, stub, "--effort", "medium")
    assert stub.sent == []


@pytest.mark.parametrize("environ", [{}, {runner.ENV_KEY: "  "}, {"OPENAI_API_KEY": "other"}])
def test_no_key_calls_nothing(folders: tuple[Path, Path], environ: dict[str, str]) -> None:
    stub, asked = Stub(), []

    with pytest.raises(SystemExit, match=runner.ENV_KEY):
        _start(folders, stub, environ=environ, say=lambda q: asked.append(q) or "yes")  # type: ignore[func-returns-value]

    assert (stub.sent, stub.built, asked) == ([], [], [])
    assert not folders[1].exists()


@pytest.mark.parametrize("typed", ["", "no", "y", "sure", "yes please", EOFError()])
def test_no_key_or_no_confirmation_calls_nothing(
    folders: tuple[Path, Path], typed: str | EOFError, capsys: pytest.CaptureFixture[str]
) -> None:
    stub = Stub()

    def say(_: str) -> str:
        shown = capsys.readouterr().out
        assert "tokens" in shown and "US$" in shown  # the cost stands there before the question
        if isinstance(typed, EOFError):
            raise typed
        return typed

    assert _start(folders, stub, say=say) != 0
    assert (stub.sent, stub.built) == ([], [])


def test_ci_never_calls_a_model(folders: tuple[Path, Path]) -> None:
    stub = Stub()

    with pytest.raises(SystemExit, match="CI"):
        _start(folders, stub, environ={**KEY, "CI": "true"})

    assert (stub.sent, stub.built) == ([], [])


def test_a_dry_run_needs_no_key_asks_nothing_and_writes_nothing(
    folders: tuple[Path, Path], capsys: pytest.CaptureFixture[str]
) -> None:
    stub = Stub()

    def never(_: str) -> str:
        raise AssertionError("a dry run asks nothing")

    assert _start(folders, stub, "--dry-run", environ={"CI": "true"}, say=never) == 0

    assert (stub.sent, stub.built) == ([], [])
    shown = capsys.readouterr().out
    # 20 records, and the 10 of the deciding reviews a second time
    assert "30 calls" in shown and "Nothing was sent" in shown
    assert not folders[1].exists()


def test_a_whole_run_reads_each_record_once_and_writes_the_report(
    folders: tuple[Path, Path], capsys: pytest.CaptureFixture[str]
) -> None:
    stub = Stub()

    assert _start(folders, stub) == 0

    assert len(stub.sent) == 30 and len(set(stub.sent)) == 20
    assert stub.built == [("openai", "gpt-5.6-luna", "a-test-key")]
    report = json.loads((folders[1] / "report.json").read_text(encoding="utf-8"))
    assert {r["read"] for r in report["reviews"]} == {5} and report["failed"] == 0
    assert report["about"]["prompt_version"] == prompt.VERSION
    assert report["rule"] is None  # two deciding reviews cannot decide
    text = (folders[1] / "report.md").read_text(encoding="utf-8")
    assert "cannot decide" in text
    everything = capsys.readouterr().out + "".join(
        p.read_text(encoding="utf-8") for p in folders[1].iterdir()
    )
    assert "a-test-key" not in everything
    assert "We studied" not in text  # no text of a record in what may be committed
    assert not re.search(r"(one|two) \d", text)  # no title either

    again = Stub()
    assert _start(folders, again) == 0
    assert again.sent == []  # everything is stored: nothing is paid twice


def test_the_titles_to_judge_stand_in_a_file_of_their_own(folders: tuple[Path, Path]) -> None:
    class OneHigh(Stub):
        async def call(self, **given: Any) -> Any:
            reply, usage = await super().call(**given)
            high = "one 4" in given["user_prompt"]  # an other record of a deciding review
            return reply.model_copy(update={"rating": 95 if high else 80}), usage

    assert _start(folders, OneHigh()) == 0

    titles = (folders[1] / "others-to-judge.md").read_text(encoding="utf-8")
    assert "one-4: one 4" in titles and "one 3" not in titles and "We studied" not in titles
    for name in ("report.md", "report.json"):
        text = (folders[1] / name).read_text(encoding="utf-8")
        assert "one-4" in text and "one 4" not in text


def test_reviews_of_an_earlier_version_are_refused_in_words(folders: tuple[Path, Path]) -> None:
    held = folders[0] / "reviews.json"
    old = json.loads(held.read_text(encoding="utf-8"))
    del old["reviews"][0]["merged"]
    held.write_text(json.dumps(old), encoding="utf-8")

    with pytest.raises(SystemExit, match="prepare command again"):
        _start(folders, Stub(), "--dry-run")


def test_no_text_of_a_call_goes_to_a_trace(folders: tuple[Path, Path]) -> None:
    stub = Stub()
    _start(folders, stub)
    assert stub.options is not None and stub.options.private
    assert stub.options.effort == product.OPTIONS.effort == "low"


def test_a_record_that_failed_is_reported_and_the_others_stand_for_it(
    folders: tuple[Path, Path],
) -> None:
    class OneFails(Stub):
        async def call(self, **given: Any) -> Any:
            answer = await super().call(**given)
            if "one 0" in given["user_prompt"]:  # a kept record of a deciding review, both times
                raise RuntimeError("x")
            return answer

    assert _start(folders, OneFails()) == 0

    report = json.loads((folders[1] / "report.json").read_text(encoding="utf-8"))
    one = next(r for r in report["reviews"] if r["review"] == "one")
    assert report["failed"] == 1
    assert (one["read"], one["kept_read"], one["failed"], one["kept_failed"]) == (4, 1, 1, 1)
    # All match 80: 4 kept against 90 others, whatever part of them was read.
    assert one["overall"]["average_precision"] == pytest.approx(4 / 94)


def test_each_yes_is_asked_before_what_it_pays_for(folders: tuple[Path, Path]) -> None:
    stub, at = Stub(), []

    _start(folders, stub, say=lambda _: at.append(len(stub.sent)) or "yes")  # type: ignore[func-returns-value]

    # before anything; after the trial review (5), when the prompt freezes; after the first 20
    assert at == [0, 5, 20]


def test_a_no_after_the_trial_leaves_the_prompt_free(folders: tuple[Path, Path]) -> None:
    stub = Stub()
    answers = iter(["yes", "no"])

    assert _start(folders, stub, say=lambda _: next(answers)) != 0

    assert len(stub.sent) == 5
    assert not (folders[0] / "frozen.json").exists()


def test_the_budget_stops_the_run_and_a_second_start_goes_on(
    folders: tuple[Path, Path], monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr(runner, "_most_tokens", lambda _: 100)
    first = Stub(tokens=100)

    assert _start(folders, first, budget=1_250) != 0

    assert len(first.sent) == 12
    assert "same command" in capsys.readouterr().out
    assert not (folders[1] / "report.md").exists()

    second = Stub(tokens=100)
    assert _start(folders, second, budget=5_000) == 0
    assert len(second.sent) == 18
    assert sorted(first.sent + second.sent) == sorted(
        [*set(first.sent + second.sent)]
        + [s for s in set(first.sent + second.sent) if "one " in s or "two " in s]
    )


def test_a_half_written_line_is_read_again(folders: tuple[Path, Path]) -> None:
    _start(folders, Stub())
    replies = folders[1] / "replies.jsonl"
    whole = replies.read_text(encoding="utf-8")
    replies.write_text(whole[:-40], encoding="utf-8")

    stub = Stub()
    assert _start(folders, stub) == 0

    assert len(stub.sent) == 1
    third = Stub()
    assert _start(folders, third) == 0
    assert third.sent == []


def test_a_changed_prompt_refuses_the_deciding_reviews(
    folders: tuple[Path, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    _start(folders, Stub())
    monkeypatch.setattr(prompt, "VERSION", "another")
    stub = Stub()

    for extra in ([], ["--dry-run"]):
        with pytest.raises(SystemExit, match="prompt"):
            _start(folders, stub, *extra)

    other_report = (folders[0], folders[1].with_name("report-2"))
    with pytest.raises(SystemExit, match="prompt"):
        _start(other_report, stub)
    assert stub.sent == []


def test_changed_reviews_are_refused_after_the_first_deciding_run(
    folders: tuple[Path, Path],
) -> None:
    _start(folders, Stub())
    changed = load_set(folders[0])
    changed.reviews[1].criteria[0] = MatchCriterion(id="c1", kind="inclusion", text="Children")
    save_set(folders[0], changed)
    stub = Stub()

    with pytest.raises(SystemExit, match="changed"):
        _start(folders, stub)
    assert stub.sent == []


@pytest.mark.parametrize("status", [401, 402, 403, 404])
def test_a_refused_key_stops_at_once_and_is_not_stored_as_read(
    folders: tuple[Path, Path], status: int, capsys: pytest.CaptureFixture[str]
) -> None:
    stub = Stub()
    stub.fail = ModelHTTPError(status, "gpt", body={"message": "secret words"})

    assert _start(folders, stub) != 0

    assert len(stub.sent) == 1
    assert str(status) in (shown := capsys.readouterr().out) and "secret words" not in shown
    whole = Stub()
    assert _start(folders, whole) == 0
    assert len(whole.sent) == 30


def test_too_fast_waits_twice_then_stops(
    folders: tuple[Path, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    waited: list[float] = []
    monkeypatch.setattr(runner.time, "sleep", waited.append)
    stub = Stub()
    stub.fail = ModelHTTPError(429, "gpt")

    assert _start(folders, stub) != 0

    assert len(stub.sent) == 3 and waited == list(runner.PAUSES)


def test_five_failures_in_a_row_stop_the_run(folders: tuple[Path, Path]) -> None:
    stub = Stub()
    stub.fail = RuntimeError("x")

    assert _start(folders, stub) != 0
    assert len(stub.sent) == 5


# --- the limit on money --------------------------------------------------------------------


def _one_task() -> runner.Task:
    return runner._tasks(_set(), "openai", "gpt-5.6-luna")[0]


def _provider(answer: Callable[[], httpx.Response], seen: list[dict[str, Any]]) -> OpenAIChatModel:
    """The real client and model of the app, on a transport that never leaves the process."""

    def handle(request: httpx.Request) -> httpx.Response:
        seen.append(json.loads(request.content))
        return answer()

    http = httpx.AsyncClient(transport=httpx.MockTransport(handle))
    client = AsyncOpenAI(api_key="a-test-key", http_client=http)
    profile = build_model("openai", "gpt-5.6-luna", api_key="a", allow_global_key=False).profile
    return OpenAIChatModel(
        "gpt-5.6-luna", provider=OpenAIProvider(openai_client=client), profile=profile
    )


def _answer(tokens_in: int, tokens_out: int, finish: str = "stop") -> httpx.Response:
    message = {"role": "assistant", "content": "{}"}
    return httpx.Response(
        200,
        json={
            "id": "r",
            "object": "chat.completion",
            "created": 1,
            "model": "m",
            "choices": [{"index": 0, "finish_reason": finish, "message": message}],
            "usage": {
                "prompt_tokens": tokens_in,
                "completion_tokens": tokens_out,
                "total_tokens": tokens_in + tokens_out,
            },
        },
    )


def _read(answer: Callable[[], httpx.Response]) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    seen: list[dict[str, Any]] = []
    model = _provider(answer, seen)
    with override_allow_model_requests(True):  # the transport above answers, nothing leaves
        row = asyncio.run(runner._read(_one_task(), call=extract_structured, model=model))
    return row, seen


def test_a_failed_request_is_never_sent_again_unseen() -> None:
    row, seen = _read(lambda: httpx.Response(500, json={"error": {"message": "x"}}))

    assert (len(seen), row["error"]) == (1, "HTTP 500")


def test_every_request_has_a_ceiling_and_one_record_stays_under_its_most() -> None:
    most = runner._most_tokens(_one_task())
    # An answer that never fits the shape, as long as it may be: every correction is paid.
    row, seen = _read(lambda: _answer(5_000, runner.MOST_TOKENS_OUT))

    assert len(seen) == runner.REQUESTS_PER_RECORD
    assert {body["max_completion_tokens"] for body in seen} == {runner.MOST_TOKENS_OUT}
    assert row["tokens_out"] == len(seen) * runner.MOST_TOKENS_OUT
    assert row["tokens_in"] + row["tokens_out"] <= most


def test_a_cut_answer_is_not_asked_again() -> None:
    row, seen = _read(lambda: _answer(5_000, runner.MOST_TOKENS_OUT, finish="length"))

    assert (len(seen), row["error"]) == (1, "UnfinishedReplyError")
    assert row["tokens_out"] == runner.MOST_TOKENS_OUT  # it was paid, and counts


@pytest.mark.parametrize("over", [0, 1])
def test_the_limit_holds_when_every_record_costs_the_most(
    folders: tuple[Path, Path], over: int
) -> None:
    most = runner._most_tokens(_one_task())
    stub = Stub(tokens=most)

    assert _start(folders, stub, budget=3 * most + over) != 0

    assert len(stub.sent) == 3


def test_a_limit_too_small_for_one_record_sends_nothing_and_names_the_least(
    folders: tuple[Path, Path], capsys: pytest.CaptureFixture[str]
) -> None:
    stub = Stub()

    assert _start(folders, stub, budget=1_000) != 0

    assert (stub.sent, stub.built) == ([], [])
    assert f"{runner._most_tokens(_one_task()):,}" in capsys.readouterr().out


def test_a_call_whose_cost_is_unknown_counts_as_the_most(folders: tuple[Path, Path]) -> None:
    most = runner._most_tokens(_one_task())
    stub = Stub()
    stub.fail = TimeoutError()  # it may have been paid; nobody says how much

    assert _start(folders, stub, budget=2 * most + 10) != 0

    assert len(stub.sent) == 2


def test_tokens_of_a_refused_call_are_kept(folders: tuple[Path, Path]) -> None:
    stub = Stub()
    stub.fail = ModelHTTPError(402, "gpt")
    attach_failed_usage(stub.fail, LlmUsage(700, 30))

    assert _start(folders, stub) != 0

    (line,) = (folders[1] / "replies.jsonl").read_text(encoding="utf-8").splitlines()
    assert (json.loads(line)["tokens_in"], json.loads(line)["tokens_out"]) == (700, 30)


def test_the_first_question_shows_the_most_this_start_can_cost(
    folders: tuple[Path, Path], capsys: pytest.CaptureFixture[str]
) -> None:
    _start(folders, Stub(), say=lambda _: "no", budget=8_000_000)
    # all of them output, at US$ 1.20 a million
    assert "never more than US$ 9.60" in capsys.readouterr().out

    _start(folders, Stub(), "--model", "gpt-5.6-sol", say=lambda _: "no")
    shown = capsys.readouterr().out
    assert "no price" in shown and "US$ 0" not in shown


def test_failed_calls_do_not_make_the_rest_look_cheap() -> None:
    cost = runner.Cost((1.0, 1.0))
    for _ in range(20):
        cost.add(1_000, 500)
        cost.add(0, 0)

    assert cost.expected([_one_task()]) == (1_000, 500)


def test_what_earlier_starts_used_is_shown_with_failed_calls_in_it(
    folders: tuple[Path, Path], capsys: pytest.CaptureFixture[str]
) -> None:
    broken = Stub()
    broken.fail = ModelHTTPError(402, "gpt")
    attach_failed_usage(broken.fail, LlmUsage(700, 0))
    _start(folders, broken)
    _start(folders, broken)
    capsys.readouterr()

    _start(folders, Stub(), say=lambda _: "no")

    assert "Used so far: 1,400 tokens in" in capsys.readouterr().out


def test_two_windows_never_pay_for_the_same_records(folders: tuple[Path, Path]) -> None:
    stub = Stub()
    with runner._alone(folders[1]), pytest.raises(SystemExit, match="Another window"):
        _start(folders, stub)
    assert (stub.sent, stub.built) == ([], [])

    assert _start(folders, stub) == 0


# --- stop and go on ------------------------------------------------------------------------


@pytest.mark.parametrize("at_question", [0, 1])
def test_control_c_at_a_question_stops_at_once_and_says_so(
    folders: tuple[Path, Path], at_question: int, capsys: pytest.CaptureFixture[str]
) -> None:
    """A real signal: inside the event loop it would wait for the next call."""
    asked: list[str] = []

    def say(question: str) -> str:
        asked.append(question)
        if len(asked) > at_question:
            os.kill(os.getpid(), signal.SIGINT)
            time.sleep(0.05)
        return "yes"

    stub = Stub()
    assert _start(folders, stub, say=say) == 2

    assert len(stub.sent) == 5 * at_question
    assert len(asked) == at_question + 1
    assert not (folders[0] / "frozen.json").exists()
    assert "You stopped it." in capsys.readouterr().out


def test_control_c_during_a_call_keeps_what_was_read(folders: tuple[Path, Path]) -> None:
    class Slow(Stub):
        async def call(self, **given: Any) -> Any:
            if len(self.sent) == 3:
                os.kill(os.getpid(), signal.SIGINT)
                await asyncio.sleep(5)
            return await super().call(**given)

    assert _start(folders, Slow()) == 2
    whole = Stub()
    assert _start(folders, whole) == 0
    assert len(whole.sent) == 27


def test_the_trial_figures_show_before_the_prompt_freezes_also_on_a_later_start(
    folders: tuple[Path, Path], capsys: pytest.CaptureFixture[str]
) -> None:
    answers = iter(["yes", "no"])
    _start(folders, Stub(), say=lambda _: next(answers))
    capsys.readouterr()

    shown: list[str] = []
    answers = iter(["yes", "no"])

    def say(_: str) -> str:
        shown.append(capsys.readouterr().out)
        return next(answers)

    _start(folders, Stub(), say=say)

    assert "The trial review is read" in shown[1]
    assert "Average precision" in shown[1]
    assert "cannot decide" not in shown[1] and "Fine." not in shown[1]


def test_an_unknown_model_is_refused(folders: tuple[Path, Path]) -> None:
    stub = Stub()
    with pytest.raises(SystemExit, match="gpt-5.6-luna"):
        _start(folders, stub, "--model", "gpt-none")
    assert stub.built == []


def test_the_folders_must_stand_outside_the_code(tmp_path: Path) -> None:
    with pytest.raises(SystemExit, match="outside"):
        _start((tmp_path / "data", BACKEND / "report"), Stub())
    with pytest.raises(SystemExit, match="outside"):
        prepare.main(["--cochrane", "a", "--synergy", "b", "--out", str(BACKEND / "data")])


def test_the_command_reads_no_env_file_and_no_other_key(folders: tuple[Path, Path]) -> None:
    """The real command in its own process, with every file it opens watched."""
    watch = (
        "import runpy, sys\n"
        "seen = []\n"
        "sys.addaudithook(lambda e, a: seen.append(str(a[0])) if e == 'open' else None)\n"
        "module = sys.argv.pop(1)\n"
        "try:\n    runpy.run_module(module, run_name='__main__', alter_sys=True)\n"
        "except SystemExit as end:\n    assert not end.code, end.code\n"
        "from app.core.config import settings\n"
        "assert not settings.OPENAI_API_KEY, 'a key of the shell was read'\n"
        "from app.llm.provider import build_model\n"
        "for one, model in (('openai', 'gpt-5.6-luna'), ('anthropic', 'claude-haiku-4-5')):\n"
        "    url = str(build_model(one, model, api_key='k', allow_global_key=False).client.base_url)\n"
        "    assert f'api.{one}.com' in url, url\n"
        "assert not [p for p in seen if p.endswith('.env')], 'an .env file was opened'\n"
        "print('CLEAN')\n"
    )
    data, out = folders
    argv = ["screening_match_eval.runner", "--data", str(data), "--provider", "openai"]
    argv += ["--model", "gpt-5.6-luna", "--out", str(out), "--dry-run"]
    done = subprocess.run(
        [sys.executable, "-c", watch, *argv],
        cwd=BACKEND,
        env={
            **os.environ,
            "PYTHONPATH": "scripts:.",
            "OPENAI_API_KEY": "from-the-shell",
            "OPENAI_BASE_URL": "http://elsewhere.invalid/v1",
            "ANTHROPIC_BASE_URL": "http://elsewhere.invalid",
        },
        capture_output=True,
        text=True,
        check=False,
    )
    assert "CLEAN" in done.stdout, done.stderr[-2000:]


# --- prepare, with made-up downloads -------------------------------------------------------


def _csv(rows: list[dict[str, Any]]) -> str:
    held = io.StringIO()
    writer = csv.DictWriter(held, fieldnames=list(rows[0]))
    writer.writeheader()
    writer.writerows(rows)
    return held.getvalue()


#: Long enough to be read.
FILL = "and what was seen in the people who took part" + " in as many words as it takes" * 2


class _AnyReview(dict[str, CochraneReview]):
    def __missing__(self, name: str) -> CochraneReview:
        return CochraneReview(
            criteria=(("inclusion", f"Trials for {name}"), ("exclusion", "Children"))
        )


@pytest.fixture(autouse=True)
def typed(monkeypatch: pytest.MonkeyPatch) -> dict[str, CochraneReview]:
    """The made-up reviews have typed criteria too."""
    made = _AnyReview()
    monkeypatch.setattr(prepare, "COCHRANE", made)
    return made


def _studies(review: str, kept: int, others: int) -> list[dict[str, Any]]:
    labels = ["included", "excluded after full-text screening"] * kept
    labels = labels[:kept] + ["excluded during title and abstract screening"] * others
    return [
        {
            "review_id": review,
            "title": f"{review} study {i}",
            "abstract": f"Text {i} {FILL}",
            "label": label,
        }
        for i, label in enumerate(labels)
    ]


CRITERIA_TEXT = (
    "We included randomised trials of adults. Trials that included children but excluded "
    "infants were eligible. We excluded cross-over trials."
)


def _cochrane(folder: Path, reviews: int = 9) -> Path:
    folder.mkdir(parents=True)
    names = [f"CD{i:03}" for i in range(reviews)]
    meta = [
        {
            "review_id": n,
            "title": f"Review {n}",
            "objectives": "To assess.",
            "selection_criteria": CRITERIA_TEXT,
        }
        for n in names
    ]
    (folder / "manual_reviews.csv").write_text(_csv(meta), encoding="utf-8")
    rows = [row for n in names for row in _studies(n, 60, 200)]
    rows.append({"review_id": "CD000", "title": "No text", "abstract": " ", "label": "included"})
    (folder / "manual_studies.csv").write_text(_csv(rows), encoding="utf-8")
    return folder


def _synergy(folder: Path, version: str = "synergy-dataset-v1.0") -> Path:
    for source in SYNERGY:
        home = folder / version / source.name
        home.mkdir(parents=True)
        ids = [f"https://openalex.org/W{i}" for i in range(80)]
        labels = [{"openalex_id": i, "label_included": int(n < 12)} for n, i in enumerate(ids)]
        (home / "labels.csv").write_text(_csv(labels), encoding="utf-8")
        stated = {"data": {"n_records": 80, "n_records_included": 12}}
        (home / "metadata.json").write_text(json.dumps(stated), encoding="utf-8")
        works = [
            {
                "id": i,
                "title": f"Work {n}",
                "abstract_inverted_index": {"trial": [1], "A": [0], f"{n} {FILL}": [2]},
                "publication_year": 2001,
                "type": "article",
            }
            for n, i in enumerate(ids)
        ]
        with zipfile.ZipFile(home / "works_1.zip", "w") as held:
            held.writestr("works_0.json", json.dumps(works[:70]))
            held.writestr("works_1.json", json.dumps(works[70:]))
    return folder


def _prepare(cochrane: Path, synergy: Path, out: Path) -> int:
    return prepare.main(["--cochrane", str(cochrane), "--synergy", str(synergy), "--out", str(out)])


def test_prepare_makes_nine_reviews_with_their_roles_and_real_totals(tmp_path: Path) -> None:
    argv = (_cochrane(tmp_path / "c"), _synergy(tmp_path / "s"))

    assert _prepare(*argv, tmp_path / "data") == 0
    made = load_set(tmp_path / "data")

    roles = [r.role for r in made.reviews]
    assert (roles.count("trial"), roles.count("deciding"), roles.count("reported")) == (1, 6, 2)
    for review in made.reviews:
        kept = sum(r.kept for r in review.records)
        if review.role != "reported":
            assert (kept, len(review.records) - kept) == (50, 150)
            assert (review.kept_total, review.others_total) == (60, 200)
            assert [(c.id, c.kind, c.text) for c in review.criteria] == [
                ("c1", "inclusion", f"Trials for {review.id}"),
                ("c2", "exclusion", "Children"),
            ]
        else:
            assert (kept, len(review.records) - kept) == (12, 68)
            assert review.records[0].sent.publication_year == 2001
            assert (review.records[0].sent.abstract or "").startswith("A trial ")
    assert sum(len(r.records) for r in made.reviews) <= 1_800

    assert _prepare(*argv, tmp_path / "again") == 0  # fixed seed
    assert load_set(tmp_path / "again") == made


def test_prepare_reads_one_json_file_for_each_review(tmp_path: Path) -> None:
    folder = tmp_path / "c" / "manual"
    folder.mkdir(parents=True)
    for i in range(7):
        rows = _studies(f"x{i}", 20, 60)
        plain = [{"title": r["title"], "abstract": r["abstract"]} for r in rows]
        review = {
            "title": f"Review {i}",
            "selection_criteria": CRITERIA_TEXT,
            "included_studies": plain[:10],
            "excluded_studies": plain[10:20],
            "additional_studies": plain[20:],
        }
        (folder / f"CD{i}.json").write_text(json.dumps(review), encoding="utf-8")

    assert _prepare(tmp_path / "c", _synergy(tmp_path / "s"), tmp_path / "data") == 0

    first = load_set(tmp_path / "data").reviews[0]
    assert (first.kept_total, first.others_total) == (20, 60)


def test_prepare_says_so_when_the_simulated_searches_are_missing(tmp_path: Path) -> None:
    folder = _cochrane(tmp_path / "c")
    for path in list(folder.iterdir()):
        path.rename(folder / path.name.replace("manual_", "main_"))

    assert _prepare(folder, _synergy(tmp_path / "s"), tmp_path / "data") == 0

    assert "main set" in " ".join(load_set(tmp_path / "data").notes)


def test_prepare_never_guesses_at_which_step_a_record_was_excluded(tmp_path: Path) -> None:
    folder = _cochrane(tmp_path / "c")
    studies = folder / "manual_studies.csv"
    text = studies.read_text(encoding="utf-8")
    for long in (
        "excluded after full-text screening",
        "excluded during title and abstract screening",
    ):
        text = text.replace(long, "excluded")
    studies.write_text(text, encoding="utf-8")

    with pytest.raises(SystemExit, match="which step"):
        _prepare(folder, _synergy(tmp_path / "s"), tmp_path / "data")
    assert not (tmp_path / "data").exists()


def test_prepare_names_the_columns_it_could_not_read_and_no_content(tmp_path: Path) -> None:
    folder = tmp_path / "c"
    folder.mkdir()
    (folder / "strange.csv").write_text(
        _csv([{"foo": "private words", "bar": 1}]), encoding="utf-8"
    )

    with pytest.raises(SystemExit) as stopped:
        _prepare(folder, _synergy(tmp_path / "s"), tmp_path / "data")

    said = str(stopped.value.code)
    assert "strange.csv: foo, bar" in said and "private words" not in said


def test_prepare_shows_how_each_label_was_read(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """The page does not say what a label means, so the person can see what was made of it."""
    argv = (_cochrane(tmp_path / "c"), _synergy(tmp_path / "s"))

    assert _prepare(*argv, tmp_path / "data") == 0

    shown = capsys.readouterr().out
    assert "included = kept" in shown
    assert "excluded after full-text screening = kept" in shown
    assert "excluded during title and abstract screening = not kept" in shown


def test_prepare_refuses_another_synergy_version_and_a_folder_already_used(tmp_path: Path) -> None:
    cochrane = _cochrane(tmp_path / "c")
    with pytest.raises(SystemExit, match="1.0"):
        _prepare(cochrane, _synergy(tmp_path / "new", "synergy-dataset-v2.0"), tmp_path / "data")

    good = _synergy(tmp_path / "s")
    assert _prepare(cochrane, good, tmp_path / "data") == 0
    (tmp_path / "data" / "frozen.json").write_text("{}", encoding="utf-8")
    with pytest.raises(SystemExit, match="Go on with step 5") as stopped:
        _prepare(cochrane, good, tmp_path / "data")
    # A new folder would hold the same reviews, free for a changed prompt.
    assert "new folder" not in str(stopped.value.code)


def test_a_label_is_read_only_when_it_is_clear() -> None:
    label = prepare.step_of
    assert {label(v) for v in ("included", "1", 1, 1.0, True, "Included studies")} == {"included"}
    assert {label(v) for v in ("0.5", 0.5, "excluded_full_text")} == {"full_text"}
    assert {label(v) for v in ("0", 0, False, "additional studies")} == {"title_abstract"}
    assert label("excluded") == "excluded"
    assert {label(v) for v in ("", None, "2", "not included", "maybe")} == {None}


def test_prepare_refuses_labels_that_only_say_included_or_not(tmp_path: Path) -> None:
    folder = _cochrane(tmp_path / "c")
    studies = folder / "manual_studies.csv"
    text = studies.read_text(encoding="utf-8")
    for long, short in (
        ("excluded after full-text screening", "0"),
        ("excluded during title and abstract screening", "0"),
        ("included", "1"),
    ):
        text = text.replace(long, short)
    studies.write_text(text, encoding="utf-8")

    with pytest.raises(SystemExit, match="which step"):
        _prepare(folder, _synergy(tmp_path / "s"), tmp_path / "data")


def _simulated(folder: Path, reviews: int = 8, kept: int = 12, others: int = 60) -> Path:
    """As the simulated searches of the Cochrane set look inside."""
    folder.mkdir(parents=True)
    for i in range(reviews):
        about = (
            f"[RTI] Review {i} [BG] Why it matters. [OBJ] To assess. [SEL] We included randomised "
            "trials [RCTs]. We excluded children."
        )
        rows = [
            {
                "": n,
                "Publication Year": "2021",
                "Author": "Doe, J",
                "Review_data": about,
                "Title_Abstract": f"[TIT] R{i} study {n} [ABS] Text {n} {FILL} with [ABS] in it",
                "included": n < kept,
            }
            for n in range(kept + others)
        ]
        rows.append({**rows[0], "Title_Abstract": f"[TIT] R{i} no text [ABS] ", "included": True})
        (folder / f"CD01{i:04}_data_cleaned.csv").write_text(_csv(rows), encoding="utf-8")
    return folder


def test_prepare_reads_the_simulated_searches_and_says_what_kept_means(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    folder = _simulated(tmp_path / "c")
    assert _prepare(folder, _synergy(tmp_path / "s"), tmp_path / "data") == 0

    data = load_set(tmp_path / "data")
    assert data.kept_means == "included in the review"
    assert data.notes == []
    review = next(r for r in data.reviews if r.role == "deciding")
    assert re.fullmatch(r"CD01000\d", review.id)
    assert review.title == f"Review {review.id[-1]}" and review.question == "To assess."
    # Never the published paragraph cut into sentences: what was typed.
    assert [c.text for c in review.criteria] == [f"Trials for {review.id}", "Children"]
    assert (review.kept_total, review.others_total, review.without_abstract) == (12, 60, 1)
    sent = review.records[0].sent
    assert sent.title.startswith(f"R{review.id[-1]} study") and sent.publication_year == 2021
    assert sent.abstract is not None and sent.abstract.endswith("with [ABS] in it")
    shown = capsys.readouterr().out
    assert "Kept means included in the review." in shown
    assert "True = kept (" in shown and "False = not kept (not in the review" in shown


def test_prepare_stops_when_a_cell_of_a_simulated_search_looks_different(tmp_path: Path) -> None:
    folder = _simulated(tmp_path / "c")
    one = folder / "CD010000_data_cleaned.csv"
    one.write_text(one.read_text(encoding="utf-8").replace("[TIT] R0 study 3", "R0 study 3"))

    with pytest.raises(SystemExit, match=r"does not begin with \[TIT\]"):
        _prepare(folder, _synergy(tmp_path / "s"), tmp_path / "data")
    assert not (tmp_path / "data").exists()


@pytest.mark.parametrize(
    ("means", "said", "not_said"),
    [
        ("kept at title and abstract", "another question", "fell at full text"),
        ("included in the review", "fell at full text", "another question"),
    ],
)
def test_the_report_says_what_kept_means(means: str, said: str, not_said: str) -> None:
    rows = _readings("deciding", [(80, True, "include"), (10, False, "exclude")], "A")
    text = scoring.report_markdown(
        scoring.build_report(rows, repeats=[], failed=[], about={"kept_means": means})
    )
    assert f"Kept means {means}." in text
    assert said in text and not_said not in text


# --- which reviews, and which records ------------------------------------------------------


def _seven(tmp_path: Path) -> list[EvalReview]:
    assert _prepare(tmp_path / "c", tmp_path / "s", tmp_path / "data") == 0
    return [r for r in load_set(tmp_path / "data").reviews if r.role != "reported"]


@pytest.mark.parametrize("usable", [7, 18, 22])
def test_the_order_begins_with_the_seven_that_were_drawn_before(usable: int) -> None:
    names = [f"CD{i}" for i in range(usable)]

    order = prepare.seeded_order(names)

    assert order[:COCHRANE_REVIEWS] == random.Random(SEED).sample(names, COCHRANE_REVIEWS)
    assert sorted(order) == sorted(names)


def test_a_review_that_was_left_out_gives_its_place_to_the_next(
    tmp_path: Path, typed: dict[str, CochraneReview]
) -> None:
    _cochrane(tmp_path / "c")
    _synergy(tmp_path / "s")
    order = prepare.seeded_order([f"CD{i:03}" for i in range(9)])
    out = order[6]
    typed[out] = CochraneReview((), excluded_words="study [0-9]", left_out="it says two things")

    reviews = _seven(tmp_path)

    assert [r.id for r in reviews] == [*order[:6], order[7]]
    assert [r.role for r in reviews] == ["trial"] + ["deciding"] * 6
    (note,) = load_set(tmp_path / "data").notes
    assert out in note and "it says two things" in note and "50 of 50" in note


def test_a_chosen_review_without_typed_criteria_stops_prepare(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    names = prepare.seeded_order([f"CD{i:03}" for i in range(9)])
    monkeypatch.setattr(
        prepare, "COCHRANE", {n: CochraneReview((("inclusion", "Adults"),)) for n in names[:6]}
    )
    with pytest.raises(SystemExit, match=f"{names[6]} has no typed criteria"):
        _prepare(_cochrane(tmp_path / "c"), _synergy(tmp_path / "s"), tmp_path / "data")
    assert not (tmp_path / "data").exists()


@pytest.mark.parametrize(("words", "left_out"), [("study [0-9]", ""), ("no such words", "x")])
def test_the_check_and_what_was_typed_must_agree(
    tmp_path: Path, typed: dict[str, CochraneReview], words: str, left_out: str
) -> None:
    first = prepare.seeded_order([f"CD{i:03}" for i in range(9)])[0]
    typed[first] = CochraneReview((("inclusion", "Adults"),), (), words, left_out)

    with pytest.raises(SystemExit, match=f"{first}.*do not agree"):
        _prepare(_cochrane(tmp_path / "c"), _synergy(tmp_path / "s"), tmp_path / "data")
    assert not (tmp_path / "data").exists()


def test_every_typed_review_can_be_asked_about() -> None:
    for name, review in COCHRANE.items():
        assert bool(review.criteria) is not bool(review.left_out), name
        texts = " ".join(text for _, text in review.criteria)
        assert "Primary outcomes" not in texts and "\u2010" not in texts


def test_every_short_name_is_written_out_where_it_is_used() -> None:
    for name, review in COCHRANE.items():
        text = " ".join(text for _, text in review.criteria)
        for short in set(re.findall(r"\b[A-Z]{2,}(?=s?\b)", text)):
            assert re.search(rf"\({short}s?\)", text), f"{name}: {short}"


def test_no_typed_line_speaks_against_a_comparison_its_review_allows() -> None:
    ibuprofen = COCHRANE["CD015432"].criteria[1][1]
    # "Any other drug is given to both arms" says no to ibuprofen against paracetamol.
    assert "Any other drug" not in ibuprofen
    assert "besides those compared" in ibuprofen
    # The review holds trials of exercise and an injection against the injection alone.
    elbow = COCHRANE["CD013042"].criteria[3][1]
    assert "A glucocorticoid injection may be given to both arms" in elbow


def _some(records: list[tuple[str, str, int | None, bool]]) -> EvalReview:
    """A review of these records and enough plain ones."""
    plain = [(f"Plain {i}", f"Text {i} {FILL}", 2000, i < 12) for i in range(72)]
    return prepare._sampled(
        "R",
        "T",
        "deciding",
        None,
        [MatchCriterion(id="c1", kind="inclusion", text="Adults")],
        [
            (
                MatchRecord(title=title, abstract=abstract, publication_year=year),
                kept,
                prepare.trial_numbers(title, abstract),
            )
            for title, abstract, year, kept in [*plain, *records]
        ],
    )


def test_an_other_with_the_registration_number_of_a_kept_record_is_left_out() -> None:
    review = _some(
        [
            ("Main paper", f"{FILL} Registered: NCT01234567.", 2010, True),
            ("Its registration, NCT 01234567", FILL + " more words here", 2009, False),
            ("No text ISRCTN12345678", "", 2011, True),
            ("Design", f"{FILL} (ISRCTN 12345678)", 2008, False),
            ("Another trial", f"{FILL} NCT07654321", 2010, False),
            ("A second kept paper", f"{FILL} NCT01234567 again", 2012, True),
        ]
    )
    assert review.same_trial == 2
    assert (review.kept_total, review.others_total) == (14, 61)
    assert not {"Design", "Its registration, NCT 01234567"} & {r.sent.title for r in review.records}


@pytest.mark.parametrize(
    ("one", "same"),
    [
        ("ACTRN12605000123456", "ACTRN 12605000123456"),
        ("EudraCT 2005-001234-12", "2005\u2010001234\u201012"),
        ("ChiCTR-TRC-10001234", "ChiCTR-TRC-10001234"),
        ("UMIN000012345", "UMIN 000012345"),
    ],
)
def test_a_registration_number_is_known_however_it_is_written(one: str, same: str) -> None:
    def numbers(text: str) -> set[str]:
        return prepare.trial_numbers(text)

    assert numbers(f"see {one}.") == numbers(f"({same})") != set()


def test_a_registration_number_in_the_author_cell_counts_and_is_not_stored(tmp_path: Path) -> None:
    """A registry's own record stands in the simulated searches with its number as the author."""
    folder = _simulated(tmp_path / "c", reviews=7)
    for path in folder.iterdir():
        lines = path.read_text(encoding="utf-8").splitlines(keepends=True)
        for at in (1, 20, 21):  # one kept, two others
            lines[at] = lines[at].replace('"Doe, J"', "NCT01234567")
        path.write_text("".join(lines), encoding="utf-8")
    _synergy(tmp_path / "s")

    reviews = _seven(tmp_path)

    assert {(r.kept_total, r.others_total, r.same_trial) for r in reviews} == {(12, 58, 2)}
    assert "NCT01234567" not in (tmp_path / "data" / "reviews.json").read_text(encoding="utf-8")


def test_an_abstract_under_100_characters_is_left_out_and_counted() -> None:
    review = _some([("Stub", "x" * 99, 2010, True), ("Whole", "x" * 100, 2010, True)])
    assert (review.short_abstract, review.without_abstract, review.kept_total) == (1, 0, 13)


def test_one_title_in_one_year_is_one_record_kept_if_a_copy_with_an_abstract_is() -> None:
    review = _some(
        [
            ("Calcium and weight.", f"{FILL} long, and longer", 2010, False),
            ("CALCIUM  and Weight", f"{FILL} short", 2010, True),
            ("Calcium and weight", f"{FILL} short", 2011, False),  # another year
            ("Only a kept title", "", 2010, True),
            ("Only a kept title", f"{FILL} full", 2010, False),  # so it stays an other
        ]
    )
    assert review.merged == 1
    assert (review.kept_total, review.others_total, review.without_abstract) == (13, 62, 1)
    (kept,) = [r for r in review.records if r.sent.title == "CALCIUM  and Weight"]
    assert kept.kept
