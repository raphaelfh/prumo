"""What the comparison is made of: sizes, prices, the typed criteria, the data file."""

from __future__ import annotations

import hashlib
from collections.abc import Sequence
from pathlib import Path
from typing import Literal, NamedTuple

from pydantic import BaseModel, ConfigDict, ValidationError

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
    without_abstract: int  # left out before the sample, as are the next three
    short_abstract: int
    same_trial: int  # others with the registration number of a kept record
    merged: int  # copies: the same title and year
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


class CochraneReview(NamedTuple):
    """A Cochrane review as it is asked about, with the reason for each change.

    The download holds the published paragraph on selection. Cut into sentences it makes false
    criteria, so each line is typed here. The rules, the same for every review, fixed on
    2026-12-28 before any reading:

    - a line that only names outcomes, or only comments on the method, is no criterion and goes;
    - comparisons that are alternatives become one line, joined with "or";
    - two sentences that allow alternatives become one line;
    - a short name that its line leaves unexplained is written out;
    - nothing else changes, unless the methods section of the review says it. Those of CD012268,
      CD013042, CD013880 and CD015432 were read on 2026-12-28 on their open pages. One line of
      CD013042 rests on the results in its abstract instead; its reason says so.

    A line without a reason below stands as published.
    """

    criteria: tuple[tuple[CriterionKind, str], ...]
    changes: tuple[str, ...] = ()
    #: Words for what the published text excludes, typed from that text alone. The check, stated
    #: before the replacement was looked at: when MORE THAN HALF of the kept records name one of
    #: them in title or abstract, the text openly contradicts its own included studies, and the
    #: review leaves. None: the text excludes nothing.
    excluded_words: str | None = None
    left_out: str = ""  # the reason, for a review that fails the check


MOST_NAMING_EXCLUDED = 0.5

#: ``prepare`` takes the reviews in a seeded order and stops at one that does not stand here.
COCHRANE: dict[str, CochraneReview] = {
    "CD013059": CochraneReview(
        criteria=(
            (
                "inclusion",
                "We included randomized controlled trials (RCTs) and cluster-RCTs of any type of "
                "psychological therapy for the treatment of depression in adults aged 65 years "
                "and over residing in a long-term care (LTC) facility.",
            ),
        ),
        changes=("The short name LTC is written out.",),
    ),
    "CD013042": CochraneReview(
        criteria=(
            ("inclusion", "We included randomised or quasi-randomised trials."),
            ("inclusion", "Participants were adults with lateral elbow pain."),
            ("inclusion", "Interventions were manual therapy, prescribed exercises or both."),
            (
                "inclusion",
                "The comparator was any one of: placebo, minimal or no intervention, or, for "
                "manual therapy and prescribed exercises together, either intervention alone. "
                "A glucocorticoid injection may be given to both arms.",
            ),
            (
                "exclusion",
                "Trials that only test a single application of an intervention, or only compare "
                "different types of manual therapy or prescribed exercises.",
            ),
        ),
        changes=(
            "Line 4 joins two published sentences, 'Primary comparators were' and 'We also "
            "included comparisons': they are alternatives.",
            "The end of line 4 was 'with or without glucocorticoid injection', which can be read "
            "as an injection in one arm only. The results in the published abstract count four "
            "trials that added manual therapy or exercises to an injection.",
            "Line 5 says 'only' twice: by the methods section a trial with more groups counts "
            "through its relevant ones.",
        ),
        excluded_words=r"single (application|session|treatment|dose)",
    ),
    "CD013591": CochraneReview(
        criteria=(
            (
                "inclusion",
                "Participants were adolescents and adults with overweight or obesity.",
            ),
            (
                "inclusion",
                "Eligible interventions were integrated smartphone apps using at least two "
                "behaviour change techniques.",
            ),
            (
                "inclusion",
                "The intervention could target physical activity, cardiorespiratory fitness, "
                "weight loss, healthy diet, or self-efficacy.",
            ),
            (
                "inclusion",
                "Comparators included no or minimal intervention (NMI), a different smartphone "
                "app, personal coaching, or usual care.",
            ),
            (
                "inclusion",
                "Eligible studies were randomised controlled trials of any duration with a "
                "follow-up of at least three months.",
            ),
        ),
    ),
    "CD012268": CochraneReview(
        criteria=(
            (
                "inclusion",
                "We included randomised controlled trials evaluating the effect of calcium in "
                "participants with overweight or obesity of any age or gender.",
            ),
            ("exclusion", "We excluded studies in participants with absorption problems."),
            (
                "inclusion",
                "We included studies of any dose with a minimum duration of two months.",
            ),
            (
                "inclusion",
                "At least one pair of arms makes any one of these comparisons: calcium "
                "supplementation versus placebo, calcium-fortified food or beverage versus "
                "placebo, or calcium-fortified food or beverage versus non-calcium-fortified food "
                "or beverage. Any other treatment is the same in both arms.",
            ),
            (
                "exclusion",
                "Calcium is given only together with vitamin D or mixed minerals, with no pair of "
                "arms that isolates calcium.",
            ),
        ),
        changes=(
            "Line 4 says that one comparison is enough, and that another treatment must be the "
            "same in both arms: so the methods section.",
            "Line 5 was 'We excluded studies that evaluated the effect of calcium and vitamin D "
            "or mixed minerals compared to placebo'. The review used the calcium arm of trials "
            "that also had a combined arm. Its methods section shows this by what it did with "
            "such trials, not by a stated rule.",
        ),
        excluded_words=r"malabsorption|absorption problem|vitamin.?d\b|multi.?vitamin|(mixed|multi).?mineral",
    ),
    "CD013880": CochraneReview(
        criteria=(
            (
                "inclusion",
                "We included individual and cluster-randomised trials, and "
                "cost/cost-effectiveness data collected alongside eligible effectiveness studies.",
            ),
            (
                "inclusion",
                "Eligible study participants included older people who reside in an aged care "
                "facility (ACF) as their place of permanent abode and healthcare professionals "
                "delivering or co-ordinating the delivery of healthcare at ACFs.",
            ),
            (
                "inclusion",
                "Eligible interventions focused on either ways of delivering primary or secondary "
                "health care (or both) or ways of co-ordinating the delivery of this care.",
            ),
            (
                "inclusion",
                "Eligible comparators included usual care or another model of care.",
            ),
        ),
        changes=(
            "The published lines 5 and 6, 'Primary outcomes were' and 'Secondary outcomes "
            "included', are gone: they only name what the review measured.",
            "The short name ACF is written out.",
        ),
    ),
    "CD015432": CochraneReview(
        criteria=(
            (
                "inclusion",
                "We included randomised controlled trials (RCTs) in children aged 17 years and "
                "younger, treated for acute postoperative or postprocedural pain.",
            ),
            (
                "inclusion",
                "The trial compared ibuprofen with any one of: placebo, any active comparator, "
                "another dose of ibuprofen, another administration route, or another schedule. A "
                "drug besides those compared is given to both arms.",
            ),
        ),
        changes=(
            "Line 2 joins the comparisons of the two published sentences, 'that compared "
            "ibuprofen to placebo or any active comparator' and 'We included RCTs that compared "
            "different administration routes, doses of ibuprofen and schedules': they are "
            "alternatives. What the first sentence asks of every trial stands in line 1.",
            "The last words of line 2, on other drugs, are from the methods section.",
        ),
    ),
    "CD013071": CochraneReview(
        criteria=(),
        excluded_words=r"hypogonad",
        left_out="its published text excludes men with primary or secondary hypogonadism, and "
        "most of its own included studies name hypogonadism",
    ),
    "CD013199": CochraneReview(
        criteria=(
            (
                "inclusion",
                "We included all participants with clinically suspected giant cell arteritis "
                "(GCA), a prior diagnosis of polymyalgia rheumatica being allowed, who were "
                "investigated for the presence of the halo sign on temporal artery ultrasound "
                "(US), alone or in comparison with temporal artery biopsy (TAB), using the "
                "American College of Rheumatology (ACR) 1990 criteria as a reference standard.",
            ),
            (
                "exclusion",
                "We excluded studies if participants had had two or more weeks of steroid "
                "treatment prior to the investigations.",
            ),
            (
                "exclusion",
                "We excluded case-control studies, as well as case series in which all "
                "participants had a prior diagnosis of GCA.",
            ),
        ),
        changes=(
            "Line 1 joins three published sentences: the second allows polymyalgia rheumatica, "
            "the fourth allows a comparison with biopsy. The short names are written out.",
            "The sentences 'Although we have chosen to use this classification' and 'This "
            "increases the specificity of TAB', and the reasons given in the last one, are gone: "
            "they comment on the method.",
        ),
        excluded_words=r"case.control|case series|weeks? of [\w-]*\s?\w*steroid",
    ),
}


#: SYNERGY holds no criteria. These were typed on 2026-12-27 from the published abstracts and
#: corrected on 2026-12-28, before any run. van Dis: from the inclusion criteria in the methods
#: section; "English, from 1980 on" went, as it limits the search and not what is eligible.
#: Appenzeller-Herzog: from the abstract only, its methods section could not be opened. The owner
#: compares that one with the paper before the first run; after it they may not change.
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
                "A study, prospective or retrospective, randomised or not",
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
                "Adults (some adolescents aged 16 or older are allowed) diagnosed, by structured "
                "interview, with generalised anxiety disorder, panic disorder with or without "
                "agoraphobia, social anxiety disorder, specific phobia, PTSD or OCD",
            ),
            (
                "inclusion",
                "Cognitive behavioural therapy in at least one arm: any therapy with cognitive "
                "restructuring or a behavioural technique such as exposure at its core, including "
                "acceptance and commitment therapy and metacognitive therapy; individual, group "
                "or internet-based. Applied relaxation, EMDR and interpersonal therapy do not "
                "count as this therapy",
            ),
            (
                "inclusion",
                "A control condition: care as usual, relaxation, psychoeducation, pill placebo, "
                "supportive therapy or waiting list",
            ),
            ("inclusion", "Follow-up of at least 1 month after the end of treatment"),
            (
                "exclusion",
                "Cognitive behavioural therapy given only in combination with medication or pill "
                "placebo",
            ),
            ("exclusion", "Inpatients"),
            ("exclusion", "Self-help without any guidance from a therapist"),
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
    try:
        return EvalSet.model_validate_json(_file(folder).read_text(encoding="utf-8"))
    except ValidationError:
        raise SystemExit(
            f"The reviews.json in {folder} was made by an earlier version of this tool. Run the "
            "prepare command again. Nothing was sent."
        ) from None


def left_out_words(reviews: Sequence[EvalReview]) -> str:
    return (
        f"{sum(r.without_abstract for r in reviews)} without an abstract, "
        f"{sum(r.short_abstract for r in reviews)} with an abstract under 100 characters, "
        f"{sum(r.same_trial for r in reviews)} others with the trial registration number of a "
        f"kept record; {sum(r.merged for r in reviews)} copies (same title and year) read as one "
        "with another"
    )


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
