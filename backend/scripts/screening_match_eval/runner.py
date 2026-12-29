"""Reads the prepared records with a real model, on the owner's key, and writes the report.

It uses the app's own prompt, checks and match functions. It opens no database and reads no
``.env``. Nothing is sent before the key is there and the word ``yes`` was typed; each reply
is stored at once, so a stopped run goes on where it was. A record is only sent when the most
it can cost still fits in the limit. README.md has the steps.
"""

from __future__ import annotations

if __name__ == "__main__":
    from screening_match_eval import without_env

    without_env()

import argparse
import asyncio
import fcntl
import hashlib
import json
import os
import random
import sys
import time
from collections import Counter
from collections.abc import Callable, Iterator, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any, get_args

from pydantic_ai import UsageLimits
from pydantic_ai.exceptions import ModelHTTPError, UnexpectedModelBehavior, UsageLimitExceeded

from app.core.config import ClaudeEffort
from app.llm.adapters import effort_for
from app.llm.catalog import find_entry, selectable_catalog
from app.llm.extractor import (
    CallOptions,
    StructuredCall,
    extract_structured,
    failed_usage,
)
from app.llm.prompts import screening_match as prompt
from app.llm.provider import build_model
from app.schemas.screening_match import MatchOutput
from app.services.screening_ai_checks import (
    InvalidFindingsError,
    checked_findings,
    mean_of_criteria,
)
from screening_match_eval.manifest import (
    FIRST_LOOK,
    HOME,
    PRICES,
    READ_TWICE,
    SEED,
    SOURCES,
    EvalRecord,
    EvalReview,
    EvalSet,
    left_out_words,
    load_set,
    outside_the_code,
    reviews_hash,
)
from screening_match_eval.scoring import Reading, build_report, report_markdown, trial_text
from screening_match_eval.side import shown_side

ENV_KEY = "SCREENING_MATCH_EVAL_API_KEY"
TOKENS_OUT = 600  # what one reply is expected to take, until real ones are there
FAILURES_IN_A_ROW = 5
#: The provider refused the key, the account, the model or the pace: every next call would fail.
STOP_STATUS = frozenset({401, 402, 403, 404, 429})
PAUSES = (20, 60)  # seconds to wait when the provider says "too many requests", then it stops
#: What makes the most a record can cost known before it is sent: a ceiling on each answer, its
#: thinking included, one correction, no request sent again unseen by the provider's client.
MOST_TOKENS_OUT = 16_000
REQUESTS_PER_RECORD = 2
USAGE_LIMITS = UsageLimits(request_limit=REQUESTS_PER_RECORD)
OPTIONS = CallOptions(
    private=True,
    sdk_retries=False,
    complete_only=True,
    max_output_tokens=MOST_TOKENS_OUT,
    effort=prompt.EFFORT,
)


@dataclass(frozen=True)
class Task:
    """One call: a record, and whether it is its first or its second reading."""

    review: EvalReview
    record: EvalRecord
    copy: int
    user_prompt: str
    key: str


class Stopped(Exception):
    """The run ends here, with what to tell the person."""


# --- what to read ---------------------------------------------------------------------


def _tasks(
    data: EvalSet, provider: str, model: str, effort: ClaudeEffort = prompt.EFFORT
) -> list[Task]:
    """The trial review, the deciding ones, 100 of their records again, the reported ones."""
    # The effort of the app is part of prompt.VERSION; only another one needs a word here.
    other = [] if effort == prompt.EFFORT else [f"effort: {effort}"]

    def task(review: EvalReview, record: EvalRecord, copy: int = 0) -> Task:
        text = prompt.render_user_prompt(
            question=review.question, criteria=review.criteria, record=record.sent
        )
        asked = json.dumps([provider, model, prompt.VERSION, record.id, copy, text, *other])
        return Task(review, record, copy, text, hashlib.sha256(asked.encode()).hexdigest())

    def of(role: str) -> list[tuple[EvalReview, EvalRecord]]:
        return [(r, record) for r in data.reviews if r.role == role for record in r.records]

    deciding = of("deciding")
    twice = random.Random(SEED).sample(deciding, min(READ_TWICE, len(deciding)))
    return [
        *(task(*pair) for pair in of("trial")),
        *(task(*pair) for pair in deciding),
        *(task(*pair, copy=1) for pair in twice),
        *(task(*pair) for pair in of("reported")),
    ]


def _sent_text(task: Task) -> str:
    return prompt.SYSTEM_PROMPT + json.dumps(MatchOutput.model_json_schema()) + task.user_prompt


def _tokens_in(task: Task) -> int:
    return len(_sent_text(task)) // 4


def _most_tokens(task: Task) -> int:
    """More than this no record can cost. A token is at least one byte; 1,000 are left for what
    the provider adds; a correction sends the answer before it again, with what was wrong."""
    first = len(_sent_text(task).encode("utf-8")) + 1_000
    return sum(first + (2 * n + 1) * MOST_TOKENS_OUT for n in range(REQUESTS_PER_RECORD))


# --- what was read ----------------------------------------------------------------------


class Replies:
    """``replies.jsonl``: one line for each call, written before the next call starts."""

    def __init__(self, folder: Path) -> None:
        self.path = folder / "replies.jsonl"
        self.by_key: dict[str, dict[str, Any]] = {}
        self.used = [0, 0]  # tokens in and out of every call, failed ones too
        text = self.path.read_text(encoding="utf-8") if self.path.is_file() else ""
        self._broken_end = bool(text) and not text.endswith("\n")
        for line in text.splitlines():
            try:
                row = json.loads(line)
            except json.JSONDecodeError:
                continue  # the machine stopped while it wrote this line: it is read again
            self._hold(row)

    def _hold(self, row: dict[str, Any]) -> None:
        self.by_key[row["key"]] = row
        self.used[0] += row["tokens_in"]
        self.used[1] += row["tokens_out"]

    def add(self, row: dict[str, Any]) -> None:
        with self.path.open("a", encoding="utf-8") as held:
            held.write(("\n" if self._broken_end else "") + json.dumps(row) + "\n")
            held.flush()
            os.fsync(held.fileno())
        self._broken_end = False
        self._hold(row)

    def output(self, task: Task) -> MatchOutput | None:
        row = self.by_key.get(task.key)
        return MatchOutput.model_validate(row["reply"]) if row and row["reply"] else None


@dataclass
class Cost:
    """Tokens in and out per call: expected first, then as measured. A call that gave no count
    is left out, or the rest would look cheaper than it is."""

    rate: tuple[float, float] | None
    calls: int = 0
    tokens_in: int = 0
    tokens_out: int = 0

    def add(self, tokens_in: int, tokens_out: int) -> None:
        if not tokens_in + tokens_out:
            return
        self.calls += 1
        self.tokens_in += tokens_in
        self.tokens_out += tokens_out

    def expected(self, left: Sequence[Task]) -> tuple[int, int]:
        if self.calls >= FIRST_LOOK:
            return (
                self.tokens_in * len(left) // self.calls,
                self.tokens_out * len(left) // self.calls,
            )
        return sum(map(_tokens_in, left)), TOKENS_OUT * len(left)

    def words(self, tokens_in: int, tokens_out: int) -> str:
        tokens = f"{tokens_in:,} tokens in and {tokens_out:,} out"
        if self.rate is None:
            return f"{tokens}. The price in US$ is on your provider's page"
        dollars = (tokens_in * self.rate[0] + tokens_out * self.rate[1]) / 1_000_000
        return f"{tokens}, about US$ {dollars:.2f}"

    def most(self, tokens: int) -> str:
        if self.rate is None:
            return "This tool knows no price for this model: work out what the limit can cost."
        return (
            f"At the prices noted here that is never more than "
            f"US$ {tokens * max(self.rate) / 1_000_000:.2f}."
        )


# --- the run ----------------------------------------------------------------------------


def _confirmed(ask: Callable[[str], str], question: str) -> None:
    try:
        typed = ask(f"{question}\nType yes to go on, anything else to stop: ")
    except EOFError:
        typed = ""
    if typed.strip().lower() != "yes":
        raise Stopped("You did not type yes. Nothing more was sent.")


def _frozen_file(folder: Path) -> Path:
    return folder / "frozen.json"


def _check_frozen(folder: Path, data: EvalSet) -> bool:
    """Whether the deciding reviews were read before; refuses another prompt or other data."""
    if not _frozen_file(folder).is_file():
        return False
    frozen = json.loads(_frozen_file(folder).read_text(encoding="utf-8"))
    if frozen["prompt_version"] != prompt.VERSION:
        raise SystemExit(
            f"These reviews were read with prompt {frozen['prompt_version']}; the prompt is now "
            f"{prompt.VERSION}. A prompt changed after it saw the answers cannot be judged on "
            "the same reviews. Nothing was sent."
        )
    if frozen["reviews"] != reviews_hash(data):
        raise SystemExit("reviews.json changed after the deciding reviews were read. Nothing sent.")
    return True


@contextmanager
def _alone(folder: Path) -> Iterator[None]:
    """One start at a time for a folder: two would pay for the same records."""
    folder.mkdir(parents=True, exist_ok=True)
    with (folder / "running.lock").open("w", encoding="utf-8") as held:
        try:
            fcntl.flock(held, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise SystemExit(
                f"Another window is already reading into {folder}. This one sent nothing."
            ) from None
        yield


async def _read(
    task: Task, *, call: StructuredCall, model: Any, effort: ClaudeEffort = prompt.EFFORT
) -> dict[str, Any]:
    """One call, as a line of ``replies.jsonl``. A failed one keeps its tokens and its kind.

    ``uncounted`` holds what the limit takes for a request that failed without a count: it may
    have been paid (a timeout, an error on the provider's side), so it counts as the most.
    """
    reply, error, uncounted = None, None, 0
    try:
        output, usage = await call(
            output_model=MatchOutput,
            system_prompt=prompt.SYSTEM_PROMPT,
            user_prompt=task.user_prompt,
            model=model,
            prompt_name=prompt.NAME,
            prompt_version=prompt.VERSION,
            usage_limits=USAGE_LIMITS,
            options=replace(OPTIONS, effort=effort),
        )
    except ModelHTTPError as exc:
        usage, error = failed_usage(exc), f"HTTP {exc.status_code}"
        uncounted = 0 if 400 <= exc.status_code < 500 else _most_tokens(task)
    except (UnexpectedModelBehavior, UsageLimitExceeded) as exc:  # answered, and counted
        usage, error = failed_usage(exc), type(exc).__name__
    except Exception as exc:  # noqa: BLE001 - one record fails, the run goes on
        usage, error, uncounted = failed_usage(exc), type(exc).__name__, _most_tokens(task)
    else:
        try:
            checked_findings(output, criteria=task.review.criteria, record=task.record.sent)
            reply = output.model_dump()
        except InvalidFindingsError:
            error = "INVALID_OUTPUT"
    return {
        "key": task.key,
        "review": task.review.id,
        "record": task.record.id,
        "copy": task.copy,
        "tokens_in": usage.prompt_tokens,
        "tokens_out": usage.completion_tokens,
        "uncounted": uncounted,
        "error": error,
        "reply": reply,
    }


def _run(
    args: argparse.Namespace,
    data: EvalSet,
    tasks: Sequence[Task],
    replies: Replies,
    *,
    frozen: bool,
    ask: Callable[[str], str],
    call: StructuredCall,
    model: Callable[[], Any],
    cost: Cost,
    loop: asyncio.Runner,
) -> None:
    """The questions stand outside the event loop, where Control and C stops them at once."""
    left = [task for task in tasks if replies.output(task) is None]
    built: Any = None
    spent = failures = 0
    looked = cost.calls >= FIRST_LOOK

    def read(task: Task) -> dict[str, Any]:
        """Send one record, wait when the provider asks for it, and store each answer."""
        nonlocal built, spent
        for pause in (*PAUSES, None):
            if spent + _most_tokens(task) > args.budget_tokens:
                raise Stopped(
                    f"The limit of {args.budget_tokens:,} tokens for one start is reached."
                    if spent
                    else f"The limit is too small: one record can take {_most_tokens(task):,} "
                    "tokens. Nothing was sent by this start."
                )
            built = built or model()
            row = loop.run(_read(task, call=call, model=built, effort=args.effort))
            replies.add(row)
            cost.add(row["tokens_in"], row["tokens_out"])
            spent += row["tokens_in"] + row["tokens_out"] + row["uncounted"]
            if row["error"] != "HTTP 429" or pause is None:
                break
            print(f"\nThe provider says: too fast. Waiting {pause} seconds.")
            time.sleep(pause)
        if row["error"] in {f"HTTP {status}" for status in STOP_STATUS}:
            raise Stopped(
                f"The provider refused the call ({row['error']}). Check the key, the credit and "
                "the model on its page, or wait if you were too fast (429)."
            )
        return row

    for at, task in enumerate(left):
        if task.review.role != "trial" and not frozen:
            trial = [t for t in tasks if t.review.role == "trial"]
            print("\nThe trial review is read. It does not count:\n")
            print(trial_text(_report(args, data, trial, replies)))
            _confirmed(
                ask,
                "Now come the reviews that decide. From here the prompt may not change any more. "
                f"Still to read: {len(left) - at}, {cost.words(*cost.expected(left[at:]))}.",
            )
            _frozen_file(Path(args.data)).write_text(
                json.dumps({"prompt_version": prompt.VERSION, "reviews": reviews_hash(data)}),
                encoding="utf-8",
            )
            frozen = True
        if not looked and cost.calls >= FIRST_LOOK:
            looked = True
            _confirmed(
                ask,
                f"\n{cost.calls} calls are done: {cost.words(cost.tokens_in, cost.tokens_out)}. "
                f"At this pace the {len(left) - at} calls left take "
                f"{cost.words(*cost.expected(left[at:]))}.",
            )
        row = read(task)
        failures = failures + 1 if row["error"] else 0
        print(f"\r{at + 1} of {len(left)} calls, {spent:,} tokens", end="", flush=True)
        if failures == FAILURES_IN_A_ROW:
            raise Stopped(f"{failures} calls in a row failed, the last with {row['error']}.")
    print()


# --- the report ---------------------------------------------------------------------------


def _reading(task: Task, output: MatchOutput, read: Mapping[tuple[str, bool], int]) -> Reading:
    review, record = task.review, task.record
    findings = checked_findings(output, criteria=review.criteria, record=record.sent)
    match = {"overall": output.rating, "mean": mean_of_criteria(findings, review.criteria)}
    total = review.kept_total if record.kept else review.others_total
    return Reading(
        review=review.id,
        record=record.id,
        role=review.role,
        kept=record.kept,
        weight=total / read[review.id, record.kept],
        match=match,  # type: ignore[arg-type]
        shown={  # type: ignore[arg-type]
            rule: shown_side(output.side, findings, review.criteria, value)
            for rule, value in match.items()
        },
        findings=len(findings),
        lost=sum(finding.lost for finding in findings),
    )


def _report(
    args: argparse.Namespace, data: EvalSet, tasks: Sequence[Task], replies: Replies
) -> dict[str, Any]:
    outputs = [(task, replies.output(task)) for task in tasks]
    read = Counter((t.review.id, t.record.kept) for t, out in outputs if out and not t.copy)
    first = {
        t.record.id: _reading(t, out, read) for t, out in outputs if out is not None and not t.copy
    }
    return build_report(
        list(first.values()),
        repeats=[
            (first[t.record.id], _reading(t, out, read))
            for t, out in outputs
            if out is not None and t.copy and t.record.id in first
        ],
        failed=[(t.review.id, t.record.kept) for t, out in outputs if out is None and not t.copy],
        about={
            "provider": args.provider,
            "model": args.model,
            "effort": effort_for(args.provider, args.model, args.effort) or "not asked",
            "prompt_version": prompt.VERSION,
            "left out before the sample": f"{left_out_words(data.reviews)}. They are in no figure",
            "sources": SOURCES,
            "kept_means": data.kept_means,
            "note": " ".join(data.notes) or "none",
        },
        names={review.id: review.title for review in data.reviews},
    )


def _titles_to_judge(data: EvalSet, report: Mapping[str, Any]) -> str:
    """For the person alone: the report that is kept in the repository names only the ids."""
    titles = {record.id: record.sent.title for r in data.reviews for record in r.records}
    names = {review.id: review.title for review in data.reviews}
    lines = ["# Others that stand above the median kept record", "", "Do not share this file."]
    for one in report["others_above"]:
        lines += ["", f"## {one['review']}, {names[one['review']]}, above {one['median']:g}", ""]
        lines += [f"- {name}: {titles[name]}" for name in one["records"]] or ["None."]
    return "\n".join(lines) + "\n"


# --- the command --------------------------------------------------------------------------


def _parse(argv: Sequence[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(prog="screening_match_eval.runner")
    parser.add_argument("--data", default=f"{HOME}/data")
    parser.add_argument("--provider", required=True)
    parser.add_argument("--model", required=True)
    parser.add_argument("--effort", choices=get_args(ClaudeEffort))
    parser.add_argument("--out")
    parser.add_argument("--budget-tokens", type=int, default=0)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args(argv)
    entry = find_entry(args.provider, args.model)
    if entry is None or entry.deprecated:
        known = ", ".join(f"{e.provider} {e.model}" for e in selectable_catalog())
        raise SystemExit(f"prumo does not offer {args.provider} {args.model}. It offers: {known}")
    if args.effort and effort_for(args.provider, args.model) is None:
        raise SystemExit(f"{args.model} takes no effort. Leave --effort out. Nothing was sent.")
    args.effort = args.effort or prompt.EFFORT
    if args.out is None:  # each effort keeps its replies and its report apart
        same = args.effort == prompt.EFFORT
        args.out = f"{HOME}/report" if same else f"{HOME}/report-{args.effort}"
    if not args.dry_run and args.budget_tokens <= 0:
        raise SystemExit("Give a limit with --budget-tokens, for example 8000000.")
    return args


def main(
    argv: Sequence[str],
    *,
    environ: Mapping[str, str] | None = None,
    ask: Callable[[str], str] = input,
    call: StructuredCall = extract_structured,
    build: Callable[..., Any] = build_model,
) -> int:
    environ = os.environ if environ is None else environ
    args = _parse(argv)
    folder, out = outside_the_code(args.data), outside_the_code(args.out)
    args.data = str(folder)
    data = load_set(folder)
    frozen = _check_frozen(folder, data)
    key = (environ.get(ENV_KEY) or "").strip()
    if not args.dry_run:
        if environ.get("CI"):
            raise SystemExit("This is CI: the comparison never calls a model here.")
        if not key:
            raise SystemExit(f"There is no key in {ENV_KEY}. Nothing was sent.")

    if args.dry_run:
        return _go(args, data, out, frozen=frozen, ask=ask, call=call, model=None)
    with _alone(out):
        return _go(
            args,
            data,
            out,
            frozen=frozen,
            ask=ask,
            call=call,
            model=lambda: build(args.provider, args.model, api_key=key, allow_global_key=False),
        )


def _go(
    args: argparse.Namespace,
    data: EvalSet,
    out: Path,
    *,
    frozen: bool,
    ask: Callable[[str], str],
    call: StructuredCall,
    model: Callable[[], Any] | None,
) -> int:
    """Show what is to do and what it costs; with a ``model``, ask, read and report."""
    tasks, replies = _tasks(data, args.provider, args.model, args.effort), Replies(out)
    cost = Cost(PRICES.get((args.provider, args.model)))
    for task in tasks:
        if task.key in replies.by_key:
            row = replies.by_key[task.key]
            cost.add(row["tokens_in"], row["tokens_out"])
    left = [task for task in tasks if replies.output(task) is None]
    for review in data.reviews:
        kept = sum(r.kept for r in review.records)
        print(f"{review.role:9} {review.id}: {kept} kept, {len(review.records) - kept} others")
    effort = effort_for(args.provider, args.model, args.effort)
    asked = f", {effort} effort" if effort else ""
    print(f"\n{args.provider} {args.model}{asked}, prompt {prompt.VERSION}")
    if any(replies.used):
        print(f"Used so far: {cost.words(*replies.used)}.")
    print(f"{len(tasks) - len(left)} calls are done. {len(left)} calls to make: ", end="")
    print(
        f"{cost.words(*cost.expected(left))}. A model that thinks first can cost several times more."
    )
    if args.budget_tokens > 0:
        print(f"This start stops before {args.budget_tokens:,} tokens. ", end="")
        print(cost.most(args.budget_tokens))
    if model is None:
        print("Nothing was sent: this was a dry run.")
        return 0

    try:
        if left:
            _confirmed(ask, "The records go to your provider, on your key.")
        with asyncio.Runner() as loop:
            _run(
                args,
                data,
                tasks,
                replies,
                frozen=frozen,
                ask=ask,
                call=call,
                model=model,
                cost=cost,
                loop=loop,
            )
    except (Stopped, KeyboardInterrupt) as stop:
        print(f"\n{str(stop) or 'You stopped it.'} All replies so far are stored in {out}.")
        print("Start the same command again to go on. What was read is not paid twice.")
        return 2

    report = _report(args, data, tasks, replies)
    (out / "report.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    (out / "report.md").write_text(report_markdown(report), encoding="utf-8")
    judge = out / "others-to-judge.md"
    judge.write_text(_titles_to_judge(data, report), encoding="utf-8")
    print(f"Done. The report is {out / 'report.md'}. Titles for you to judge: {judge}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
