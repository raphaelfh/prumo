"""Unit tests for the shared value-emptiness predicate.

``is_value_filled`` powers the finalize completeness gate (run_lifecycle_service)
and ``is_value_empty`` powers the AI-suggestion dedup "no information" rule
(extraction_suggestion_read_service). They are exact inverses of ONE rule,
mirrored 1:1 by ``frontend/lib/extraction/valueSemantics.ts``
(``isValueEmpty`` / ``isValueFilled``); the shared cross-checked test vector
(this file ⇔ ``valueSemantics.test.ts``) keeps the two in lock-step.
The gate must never become stricter than the form the user just saw: ``None``,
the empty string, a multi-select with nothing chosen and "Other" with nothing
typed are empty; whitespace, 0 and False are filled. A resolved
``absent_reason`` marker also counts as filled.
"""

import pytest

from app.services.value_semantics import (
    AbsentReason,
    disposition_to_marker,
    is_value_empty,
    is_value_filled,
    unwrap_value_envelope,
    value_absent_reason,
)


@pytest.mark.parametrize(
    ("raw", "empty"),
    [
        (None, True),
        ("", True),
        ({"value": None}, True),
        ({"value": ""}, True),
        ("x", False),
        (0, False),
        (False, False),
        # a multi-select with nothing chosen, and "Other" with nothing typed
        ([], True),
        ({"value": []}, True),
        (["", None], True),
        (["a"], False),
        ({"selected": "other", "other_text": ""}, True),
        ({"value": {"selected": "other", "other_text": ""}}, True),
        ({"value": {"selected": "other", "other_text": "x"}}, False),
        ({"value": {"selected": [], "other_texts": [""]}}, True),
        ({"value": {"selected": [], "other_texts": ["x"]}}, False),
        ({"value": {"selected": ["a"], "other_texts": []}}, False),
        ("  ", False),  # whitespace is filled — gate must not be stricter than the form
        ({"value": "x"}, False),
        ({"value": 0}, False),
        ({"value": {"value": "x", "unit": "mg"}}, False),  # double-wrapped unit value
    ],
    ids=[
        "none",
        "empty-string",
        "envelope-none",
        "envelope-empty-string",
        "scalar-string",
        "zero",
        "false",
        "empty-list",
        "envelope-empty-list",
        "list-of-blanks",
        "list",
        "other-empty-box",
        "envelope-other-empty-box",
        "other-typed",
        "others-nothing-chosen",
        "others-only-typed",
        "others-only-chosen",
        "whitespace",
        "envelope-value",
        "envelope-zero",
        "double-wrapped-unit",
    ],
)
def test_is_value_empty_and_filled_are_inverses(raw, empty):
    assert is_value_empty(raw) is empty
    assert is_value_filled(raw) is (not empty)


def test_unwrap_peels_one_value_level_only():
    assert unwrap_value_envelope({"value": "x"}) == "x"
    # A bare scalar or a dict WITHOUT a "value" key is returned untouched.
    assert unwrap_value_envelope("x") == "x"
    assert unwrap_value_envelope({"unit": "mg"}) == {"unit": "mg"}
    # Only one level is peeled.
    assert unwrap_value_envelope({"value": {"value": "x"}}) == {"value": "x"}


def test_dict_without_value_key_counts_as_filled():
    # A dict that is NOT a value envelope (no "value" key) is content, not empty —
    # this keeps the gate from blocking on structured data. (Proposals never carry
    # this shape, so the suggestion-dedup caller is unaffected in practice.)
    assert is_value_empty({"unit": "mg"}) is False
    assert is_value_filled({"unit": "mg"}) is True


# --- absent_reason marker (ADR-0016 / spec Phase 0) ------------------------
#
# A coordinate can now carry a coded disposition sibling
# ``{"value": None, "absent_reason": <code>}`` meaning the answer is *resolved*
# (the source is silent / not applicable / not evaluated) even though the typed
# value stays ``None``. A resolved marker counts as FILLED; a bare ``{value:null}``
# (no marker) stays empty. The reason is validated against the closed enum, so an
# out-of-vocabulary string can never sneak a required field past the finalize gate.


@pytest.mark.parametrize(
    ("raw", "empty"),
    [
        # every valid disposition code resolves the coordinate → filled
        ({"value": None, "absent_reason": "no_information"}, False),
        ({"value": None, "absent_reason": "not_applicable"}, False),
        ({"value": None, "absent_reason": "not_evaluated"}, False),
        # a real value alongside a marker still counts as filled
        ({"value": "x", "absent_reason": "no_information"}, False),
        # an empty / missing reason is NOT a resolution → still empty
        ({"value": None, "absent_reason": ""}, True),
        ({"value": None, "absent_reason": None}, True),
        ({"value": None}, True),  # bare null, no marker
        # an out-of-vocabulary code is not a resolution → still empty (gate-safe)
        ({"value": None, "absent_reason": "garbage"}, True),
        # a disposition string carried in-band is just a non-empty scalar → filled
        # (stored data was migrated by 0039; the emptiness rule never interprets
        # strings — only the domain-scoped write normalizer converts a picked
        # legacy option)
        ({"value": "No information"}, False),
        ("No information", False),
    ],
    ids=[
        "marker-no-information",
        "marker-not-applicable",
        "marker-not-evaluated",
        "marker-with-real-value",
        "marker-empty-reason",
        "marker-none-reason",
        "bare-null-no-marker",
        "marker-unknown-code",
        "legacy-string-envelope",
        "legacy-string-scalar",
    ],
)
def test_marker_emptiness(raw, empty):
    assert is_value_empty(raw) is empty
    assert is_value_filled(raw) is (not empty)


@pytest.mark.parametrize(
    ("raw", "code"),
    [
        ({"value": None, "absent_reason": "no_information"}, "no_information"),
        ({"value": None, "absent_reason": "not_applicable"}, "not_applicable"),
        ({"value": None, "absent_reason": "not_evaluated"}, "not_evaluated"),
        ({"value": None, "absent_reason": ""}, None),  # empty reason
        ({"value": None, "absent_reason": None}, None),
        ({"value": None, "absent_reason": "garbage"}, None),  # out of vocabulary
        ({"value": None}, None),  # no marker
        ({"value": "x"}, None),  # a real value carries no reason
        (None, None),
        ("x", None),
    ],
)
def test_value_absent_reason_returns_only_valid_codes(raw, code):
    assert value_absent_reason(raw) == code


def test_absent_reason_enum_is_the_closed_three_code_vocabulary():
    assert {r.value for r in AbsentReason} == {
        "no_information",
        "not_applicable",
        "not_evaluated",
    }


def test_absent_reason_labels_are_the_single_source_covering_every_code():
    # ADR-0016 Phase 4: the coded-disposition → human-label map is the single
    # source of truth for the export cell (display_value), the export legend, and
    # the FE consensus display. Colocated with the enum so a new code can't ship a
    # label-less disposition. Every enum member has a label; no orphan labels.
    from app.services.value_semantics import ABSENT_REASON_LABELS

    assert set(ABSENT_REASON_LABELS) == {r.value for r in AbsentReason}
    assert ABSENT_REASON_LABELS[AbsentReason.NO_INFORMATION.value] == "Not reported"
    assert ABSENT_REASON_LABELS[AbsentReason.NOT_APPLICABLE.value] == "Not applicable"
    assert ABSENT_REASON_LABELS[AbsentReason.NOT_EVALUATED.value] == "Not evaluated"


# --- disposition_to_marker: the single write-time normalizer (ADR-0016 P2) ---

_YN_NI = ["Yes", "No", "No information"]
_PROBAST = ["Y", "PY", "PN", "N", "NI", "NA"]
_YN_UNCLEAR = ["Yes", "No", "Unclear"]


@pytest.mark.parametrize(
    ("raw", "allowed", "expected"),
    [
        # full-word codes, in-domain → marker (unit sibling is dropped)
        ({"value": "No information"}, _YN_NI, {"value": None, "absent_reason": "no_information"}),
        (
            {"value": "No information", "unit": None},
            _YN_NI,
            {"value": None, "absent_reason": "no_information"},
        ),
        (
            {"value": "Not applicable"},
            ["Yes", "No", "Not applicable"],
            {"value": None, "absent_reason": "not_applicable"},
        ),
        (
            {"value": "Not evaluated"},
            ["Yes", "No", "Not evaluated"],
            {"value": None, "absent_reason": "not_evaluated"},
        ),
        # PROBAST abbreviations, in-domain → marker
        ({"value": "NI"}, _PROBAST, {"value": None, "absent_reason": "no_information"}),
        ({"value": "NA"}, _PROBAST, {"value": None, "absent_reason": "not_applicable"}),
        # bare (unenveloped) disposition string, in-domain → marker
        ("No information", _YN_NI, {"value": None, "absent_reason": "no_information"}),
    ],
)
def test_disposition_to_marker_converts_in_domain(raw, allowed, expected):
    assert disposition_to_marker(raw, allowed) == expected


# --- 0062: a field that opts OUT of the no_information marker owns the string
# as a substantive answer (PROBAST+AI 2.1.0's fifth signaling answer). Rewriting
# it would erase the reviewer's answer into a marker the UI then refuses to
# render — a silent data-loss path, not a normalization.
_PAI_SIGNALING = ["Y", "PY", "PN", "N", {"value": "NI", "label": "No information"}]


@pytest.mark.parametrize(
    ("raw", "allowed"),
    [
        # PROBAST+AI 2.1.0's abbreviated code — the shipped case
        ({"value": "NI"}, _PAI_SIGNALING),
        ("NI", _PAI_SIGNALING),
        # the full-word encoding, so the flag is not accidentally code-specific
        ({"value": "No information"}, ["Yes", "No", "No information"]),
    ],
)
def test_no_information_is_a_value_when_the_field_opts_out(raw, allowed):
    # Guards the guard: each case must be IN-domain, or it would return
    # unchanged at the allowed_values check and never reach the flag.
    assert disposition_to_marker(raw, allowed) != raw
    assert disposition_to_marker(raw, allowed, allows_no_information=False) == raw


def test_opting_out_does_not_spare_the_other_dispositions():
    """The flag is scoped to its own disposition: NA on the same field is still
    the retired in-band string and still normalizes."""
    allowed = ["Y", "N", "NA", {"value": "NI", "label": "No information"}]
    assert disposition_to_marker({"value": "NA"}, allowed, allows_no_information=False) == {
        "value": None,
        "absent_reason": "not_applicable",
    }


@pytest.mark.parametrize(
    ("raw", "allowed", "flags"),
    [
        ({"value": "NA"}, ["Y", "N", "NA"], {"allows_not_applicable": False}),
        ({"value": "Not applicable"}, ["Yes", "Not applicable"], {"allows_not_applicable": False}),
        ({"value": "Not evaluated"}, ["Yes", "Not evaluated"], {"allows_not_evaluated": False}),
    ],
    ids=["na", "not-applicable", "not-evaluated"],
)
def test_disposition_is_a_value_when_its_marker_is_off(raw, allowed, flags):
    """Every disposition follows its own flag: a field that offers no marker
    button owns the listed string as a substantive answer."""
    assert disposition_to_marker(raw, allowed) != raw
    assert disposition_to_marker(raw, allowed, **flags) == raw


def test_default_keeps_the_pre_0062_rewrite():
    """Every caller that has not looked the flag up gets today's behaviour, so
    classic PROBAST clones whose frozen domain still carries "NI" keep
    normalizing it to the marker."""
    assert disposition_to_marker({"value": "NI"}, _PROBAST) == {
        "value": None,
        "absent_reason": "no_information",
    }


@pytest.mark.parametrize(
    ("raw", "allowed"),
    [
        # substantive values are never rewritten
        ({"value": "Unclear"}, _YN_UNCLEAR),
        ({"value": "Retrospective cohort"}, None),
        # already-resolved marker is left as-is
        ({"value": None, "absent_reason": "no_information"}, _YN_NI),
        # multiselect list carrying the code → left untouched (dispositions are scalar)
        ({"value": ["No information"]}, _YN_NI),
        # SECURITY: coincidental free-text "NA" (no domain) is NOT corrupted
        ({"value": "NA"}, None),
        # out-of-domain match (a field whose domain lacks the string) is untouched
        ({"value": "NA"}, ["cohort", "rct"]),
    ],
)
def test_disposition_to_marker_leaves_untouched(raw, allowed):
    assert disposition_to_marker(raw, allowed) == raw
