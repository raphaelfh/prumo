"""What the comparison is made of: sizes, prices, the two reported reviews, the data file."""

from __future__ import annotations

import hashlib
from pathlib import Path
from typing import Literal, NamedTuple

from pydantic import BaseModel, ConfigDict

from app.schemas.screening_match import CriterionKind, MatchCriterion, MatchRecord

HOME = "~/prumo-comparison"  # where the README puts everything, unless a command says other
SEED = 20261227
KEPT_PER_REVIEW = 50
OTHERS_PER_REVIEW = 150
COCHRANE_REVIEWS = 7  # one to try the prompt, six that decide
DECIDING_REVIEWS = COCHRANE_REVIEWS - 1
READ_TWICE = 100
FIRST_LOOK = 20  # after so many records the real cost is known, and shown

#: US$ per million tokens in and out, from the plan and the notes in
#: ``app/llm/models/anthropic.yaml``. Prices move: the README sends the owner to the
#: provider's page.
PRICES: dict[tuple[str, str], tuple[float, float]] = {
    ("openai", "gpt-5.6-luna"): (0.20, 1.20),
    ("openai", "gpt-5.6-terra"): (2.0, 12.0),
    ("anthropic", "claude-haiku-4-5"): (1.0, 5.0),
    ("anthropic", "claude-sonnet-5-6"): (2.0, 10.0),
}

#: Named in the report, which is kept in the repository. Licences as their pages said on
#: 2026-12-27; the owner checks them before downloading.
SOURCES = (
    "Cochrane set, Mendeley Data doi.org/10.17632/7sgmg89zb6.1 (CC BY 4.0); "
    "SYNERGY 1.0, doi.org/10.34894/HE6NAQ (CC0)"
)

Role = Literal["trial", "deciding", "reported"]


class _Shape(BaseModel):
    model_config = ConfigDict(extra="forbid")


class EvalRecord(_Shape):
    id: str
    kept: bool
    sent: MatchRecord


class EvalReview(_Shape):
    id: str
    title: str
    role: Role
    question: str | None
    criteria: list[MatchCriterion]
    kept_total: int  # with an abstract, before the sample
    others_total: int
    without_abstract: int
    records: list[EvalRecord]


#: What the labels of the Cochrane reviews can say. Most sets give the step at which a record
#: fell; the simulated searches only say whether the review included it.
KeptMeans = Literal["kept at title and abstract", "included in the review"]


class EvalSet(_Shape):
    notes: list[str]
    kept_means: KeptMeans = "kept at title and abstract"
    reviews: list[EvalReview]


class SynergyReview(NamedTuple):
    name: str  # its folder in SYNERGY 1.0
    paper: str
    question: str
    criteria: tuple[tuple[CriterionKind, str], ...]


#: SYNERGY holds no criteria. These were typed on 2026-12-27 from what the published abstracts
#: (PubMed) say about eligibility, before any run. The owner compares them with the method
#: section of each paper before the first run; after it they may not change.
SYNERGY: tuple[SynergyReview, ...] = (
    SynergyReview(
        name="Appenzeller-Herzog_2019",
        paper="https://doi.org/10.1111/liv.14179",
        question="How effective and safe are the common treatments of Wilson disease, compared "
        "with each other, with placebo or with no treatment?",
        criteria=(
            ("inclusion", "People with Wilson disease, of any age and at any stage"),
            (
                "inclusion",
                "Treatment with D-penicillamine, zinc salts, trientine or tetrathiomolybdate",
            ),
            ("inclusion", "A control group: placebo, no treatment or any other treatment"),
            (
                "inclusion",
                "A study in patients, prospective or retrospective, randomised or not",
            ),
        ),
    ),
    SynergyReview(
        name="van_Dis_2020",
        paper="https://doi.org/10.1001/jamapsychiatry.2019.3986",
        question="What are the long-term outcomes of cognitive behavioural therapy for anxiety "
        "disorders, PTSD and OCD, compared with control conditions?",
        criteria=(
            ("inclusion", "Randomised clinical trial"),
            (
                "inclusion",
                "Adults with generalised anxiety disorder, panic disorder with or without "
                "agoraphobia, social anxiety disorder, specific phobia, PTSD or OCD",
            ),
            ("inclusion", "Cognitive behavioural therapy"),
            (
                "inclusion",
                "A control condition: care as usual, relaxation, psychoeducation, pill placebo, "
                "supportive therapy or waiting list",
            ),
            ("inclusion", "Follow-up of at least 1 month after the end of treatment"),
            ("inclusion", "Published in English, from 1980 on"),
        ),
    ),
)


def _file(folder: Path) -> Path:
    return folder / "reviews.json"


def save_set(folder: Path, data: EvalSet) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    _file(folder).write_text(data.model_dump_json(indent=1), encoding="utf-8")


def load_set(folder: Path) -> EvalSet:
    if not _file(folder).is_file():
        raise SystemExit(f"There is no reviews.json in {folder}. Run the prepare command first.")
    return EvalSet.model_validate_json(_file(folder).read_text(encoding="utf-8"))


def reviews_hash(data: EvalSet) -> str:
    """Of the reviews that count: those that decide and those that are reported."""
    counted = "\n".join(r.model_dump_json() for r in data.reviews if r.role != "trial")
    return hashlib.sha256(counted.encode("utf-8")).hexdigest()


def outside_the_code(folder: str) -> Path:
    """The folder, refused inside this repository: nothing of the sets is ever committed."""
    path = Path(folder).expanduser().resolve()
    if path.is_relative_to(Path(__file__).resolve().parents[3]):
        raise SystemExit(f"Choose a folder outside the code: {path} stands inside it.")
    return path
