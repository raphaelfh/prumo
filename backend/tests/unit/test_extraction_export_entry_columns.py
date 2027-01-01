"""Sub-column enumeration and instance resolution over the entry tree.

Replaces two role branches that could not express the tree:
``matrix._article_fanout_count`` (column count = ``len(model_instances)``)
and ``matrix._resolve_instance_id`` (positional index into that tuple).

A column is "which entry is selected at each repeating section", so a
section's instance is found by walking its ancestor chain — not by index.
"""

from __future__ import annotations

from dataclasses import replace
from uuid import uuid4

from app.models.extraction import ExtractionCardinality, ExtractionFieldType
from app.services.exports.descriptors import (
    EntryColumn,
    all_instances_of,
    build_columns,
    entry_names,
    instance_for,
    instance_in_record,
    iter_records,
    level_of,
    record_labels,
    root_instance,
    walk_sections,
)
from app.services.extraction_export_service import (
    ArticleDescriptor,
    FieldDescriptor,
    SectionDescriptor,
)


def _sec(eid, *, parent=None, many=False, order=0):
    return SectionDescriptor(
        entity_type_id=eid,
        label=str(eid)[:8],
        parent_entity_type_id=parent,
        fields=(),
        cardinality=ExtractionCardinality.MANY if many else ExtractionCardinality.ONE,
        sort_order=order,
    )


def _article(entries):
    return ArticleDescriptor(
        article_id=uuid4(),
        article_label="Gaca, 2011",
        run_id=uuid4(),
        version_id=None,
        entries=entries,
    )


def test_a_template_with_no_repeating_section_has_one_column() -> None:
    s = _sec(uuid4())
    assert len(build_columns((s,), _article({(s.entity_type_id, None): (uuid4(),)}))) == 1


def test_one_column_per_entry_of_the_root_group() -> None:
    g = uuid4()
    e1, e2, e3 = uuid4(), uuid4(), uuid4()
    cols = build_columns((_sec(g, many=True),), _article({(g, None): (e1, e2, e3)}))

    assert [c.selection[g] for c in cols] == [e1, e2, e3]


def test_a_singleton_child_resolves_through_its_own_entry() -> None:
    """The defect in one assertion.

    Two entries, one singleton child section each. Indexing a flat tuple gave
    column 2 the FIRST entry's child; walking the parent edge gives it the
    second entry's.
    """
    g, child = uuid4(), uuid4()
    e1, e2 = uuid4(), uuid4()
    c1, c2 = uuid4(), uuid4()
    group_sec, child_sec = _sec(g, many=True), _sec(child, parent=g)
    sections = (group_sec, child_sec)
    article = _article({(g, None): (e1, e2), (child, e1): (c1,), (child, e2): (c2,)})

    cols = build_columns(sections, article)

    assert len(cols) == 2
    assert [instance_for(child_sec, article, c, sections) for c in cols] == [c1, c2]


def test_a_root_singleton_repeats_across_every_column() -> None:
    """Repeat-not-merge (§5.4): a study section shows the same value in each."""
    g, study = uuid4(), uuid4()
    e1, e2 = uuid4(), uuid4()
    s_inst = uuid4()
    study_sec = _sec(study)
    sections = (_sec(g, many=True), study_sec)
    article = _article({(g, None): (e1, e2), (study, None): (s_inst,)})

    cols = build_columns(sections, article)

    assert [instance_for(study_sec, article, c, sections) for c in cols] == [s_inst, s_inst]


def test_a_root_many_study_section_still_widens_the_axis() -> None:
    """Preserved from today: a repeating section outside any group fans out.

    `extraction-multi-instance.e2e.ts` creates exactly this — a root section
    with cardinality='many' and no group above it. Today's
    `_article_fanout_count` widens for it via the `MANY` branch; dropping that
    would silently collapse those columns to one.
    """
    tests = uuid4()
    i1, i2 = uuid4(), uuid4()
    sec = _sec(tests, many=True)
    article = _article({(tests, None): (i1, i2)})

    cols = build_columns((sec,), article)

    assert [instance_for(sec, article, c, (sec,)) for c in cols] == [i1, i2]


def test_a_nested_group_widens_only_its_own_entry_columns() -> None:
    """§10: the fan-out width under an entry is its largest nested entry count.

    Not a future shape — seeded CHARMS already ships one. ``final_predictors``
    (``seed.py``) names ``prediction_models`` as its parent with
    ``cardinality="many"``, so every CHARMS project has a repeating group
    inside a repeating group today. Its MANY-ness is simply masked, because
    ``matrix._resolve_instance_id`` tests ``role`` before cardinality and
    sends it to the flat tuple with the singletons.
    """
    g, nested = uuid4(), uuid4()
    e1, e2 = uuid4(), uuid4()
    n1a, n1b, n1c = uuid4(), uuid4(), uuid4()
    n2a = uuid4()
    group_sec, nested_sec = _sec(g, many=True), _sec(nested, parent=g, many=True)
    sections = (group_sec, nested_sec)
    article = _article({(g, None): (e1, e2), (nested, e1): (n1a, n1b, n1c), (nested, e2): (n2a,)})

    cols = build_columns(sections, article)

    # e1 brings three columns, e2 brings one — NOT max(3,1) x 2 columns.
    assert [c.selection[g] for c in cols] == [e1, e1, e1, e2]
    assert [instance_for(nested_sec, article, c, sections) for c in cols] == [
        n1a,
        n1b,
        n1c,
        n2a,
    ]


def test_a_child_of_an_entry_with_no_instance_resolves_to_nothing() -> None:
    g, child = uuid4(), uuid4()
    e1 = uuid4()
    child_sec = _sec(child, parent=g)
    sections = (_sec(g, many=True), child_sec)
    article = _article({(g, None): (e1,)})  # no child instance under e1

    (col,) = build_columns(sections, article)

    assert instance_for(child_sec, article, col, sections) is None


def test_expansion_descends_past_two_levels() -> None:
    """Depth three, REPEATING at every level — group -> group -> group.

    The first version of this test put a SINGLETON at level three and was
    vacuous: a singleton is resolved by `instance_for`'s parent walk, never
    by `_expand`, so deleting the recursive call kept it green (verified by
    mutation). Only a repeating section at level three reaches the recursion.

    `n1` holds two deep entries and `n2` holds one, so the widths must
    compose per branch — three columns, not `max(2,1) * 2`.
    """
    g, nested, deep = uuid4(), uuid4(), uuid4()
    e1 = uuid4()
    n1, n2 = uuid4(), uuid4()
    d1a, d1b, d2a = uuid4(), uuid4(), uuid4()
    deep_sec = _sec(deep, parent=nested, many=True)
    sections = (_sec(g, many=True), _sec(nested, parent=g, many=True), deep_sec)
    article = _article(
        {
            (g, None): (e1,),
            (nested, e1): (n1, n2),
            (deep, n1): (d1a, d1b),
            (deep, n2): (d2a,),
        }
    )

    cols = build_columns(sections, article)

    assert [instance_for(deep_sec, article, c, sections) for c in cols] == [d1a, d1b, d2a]
    assert [c.selection[nested] for c in cols] == [n1, n1, n2]


def test_a_parent_cycle_terminates_instead_of_hanging() -> None:
    """0069 makes `parent_entity_type_id` a self-referential FK with no CHECK.

    Nothing then forbids A -> B -> A, and an export worker that recursed on
    one would hang rather than fail. Unreachable today (0016's trigger), so
    this pins the guard, not a behaviour anyone can trigger yet.
    """
    a, b = uuid4(), uuid4()
    ea, eb = uuid4(), uuid4()
    sections = (_sec(a, parent=b, many=True), _sec(b, parent=a, many=True))
    article = _article({(a, None): (ea,), (b, ea): (eb,), (a, eb): (ea,)})

    # No root (both sections name a parent) -> single empty column, no hang.
    assert build_columns(sections, article) == (EntryColumn(selection={}),)


def test_root_instance_ignores_an_instance_that_lives_under_an_entry() -> None:
    """The accident `section_instances` had, kept on purpose.

    A section nested under an entry never had a `section_instances` row, so
    the scope rules and the appraisal roll-up could not key on one. Resolving
    it through the chain here would silently start feeding per-entry values
    into the out-of-scope pass, which decides what a whole domain reports.
    """
    g, child, study = uuid4(), uuid4(), uuid4()
    e1, c1, s1 = uuid4(), uuid4(), uuid4()
    article = _article({(g, None): (e1,), (child, e1): (c1,), (study, None): (s1,)})

    assert root_instance(article, study) == s1
    assert root_instance(article, child) is None


def test_all_instances_of_spans_every_parent() -> None:
    g, child = uuid4(), uuid4()
    e1, e2 = uuid4(), uuid4()
    c1, c2 = uuid4(), uuid4()
    article = _article({(g, None): (e1, e2), (child, e1): (c1,), (child, e2): (c2,)})

    assert set(all_instances_of(article, child)) == {c1, c2}
    assert all_instances_of(article, uuid4()) == ()


def _labelled(eid, *, parent=None, many=False, noun=None, label=None):
    s = _sec(eid, parent=parent, many=many)
    return SectionDescriptor(
        entity_type_id=s.entity_type_id,
        label=label or s.label,
        parent_entity_type_id=s.parent_entity_type_id,
        fields=(),
        cardinality=s.cardinality,
        sort_order=s.sort_order,
        entry_label=noun,
    )


def test_records_for_a_root_singleton_is_one_unlabelled_row() -> None:
    s = _labelled(uuid4())
    i1 = uuid4()
    article = _article({(s.entity_type_id, None): (i1,)})

    assert iter_records(s, article, (s,)) == ((i1, ()),)


def test_records_for_a_root_group_number_its_entries_by_noun() -> None:
    g = _labelled(uuid4(), many=True, noun="model")
    e1, e2 = uuid4(), uuid4()
    article = _article({(g.entity_type_id, None): (e1, e2)})

    assert iter_records(g, article, (g,)) == (
        (e1, ((e1, "Model 1"),)),
        (e2, ((e2, "Model 2"),)),
    )


def test_records_for_a_singleton_child_carry_their_entry_in_the_label() -> None:
    """§10: a nested row reads `{article} - {root entry} - {nested entry}`.

    Today every child row is labelled with the CONTAINER's noun and a running
    index over the flat tuple, so an article with two models produced twelve
    "Model 1..12" rows on each child sheet — six of them empty.
    """
    g = _labelled(uuid4(), many=True, noun="model")
    child = _labelled(uuid4(), parent=g.entity_type_id, label="Model Development")
    e1, e2 = uuid4(), uuid4()
    c1, c2 = uuid4(), uuid4()
    sections = (g, child)
    article = _article(
        {
            (g.entity_type_id, None): (e1, e2),
            (child.entity_type_id, e1): (c1,),
            (child.entity_type_id, e2): (c2,),
        }
    )

    assert iter_records(child, article, sections) == (
        (c1, ((e1, "Model 1"),)),
        (c2, ((e2, "Model 2"),)),
    )


def test_records_for_a_nested_group_name_both_levels() -> None:
    g = _labelled(uuid4(), many=True, noun="model")
    nested = _labelled(uuid4(), parent=g.entity_type_id, many=True, noun="predictor")
    e1, e2 = uuid4(), uuid4()
    p1, p2, p3 = uuid4(), uuid4(), uuid4()
    sections = (g, nested)
    article = _article(
        {
            (g.entity_type_id, None): (e1, e2),
            (nested.entity_type_id, e1): (p1, p2),
            (nested.entity_type_id, e2): (p3,),
        }
    )

    assert iter_records(nested, article, sections) == (
        (p1, ((e1, "Model 1"), (p1, "Predictor 1"))),
        (p2, ((e1, "Model 1"), (p2, "Predictor 2"))),
        (p3, ((e2, "Model 2"), (p3, "Predictor 1"))),
    )


def _named(*names: str):
    g = _labelled(uuid4(), many=True, noun="arm")
    ids = tuple(uuid4() for _ in names)
    art = replace(
        _article({(g.entity_type_id, None): ids}), entry_labels=dict(zip(ids, names, strict=True))
    )
    return g, art, ids


def test_an_entry_is_called_by_the_name_it_was_given() -> None:
    g, art, ids = _named("Aspirin", "Placebo")

    assert record_labels(g, art, ids) == ("Aspirin", "Placebo")
    assert iter_records(g, art, (g,)) == (
        (ids[0], ((ids[0], "Aspirin"),)),
        (ids[1], ((ids[1], "Placebo"),)),
    )


def test_an_entry_without_a_name_is_called_by_its_position() -> None:
    g, art, ids = _named("", "Placebo")

    assert record_labels(g, art, ids) == ("Arm 1", "Placebo")


def test_entries_that_share_a_name_are_told_apart_by_their_position() -> None:
    g, art, ids = _named("Aspirin", "Placebo", "aspirin")

    assert record_labels(g, art, ids) == ("Aspirin (1)", "Placebo", "aspirin (3)")


def test_the_same_name_under_two_parents_needs_no_number() -> None:
    g = _labelled(uuid4(), many=True, noun="arm")
    nested = _labelled(uuid4(), parent=g.entity_type_id, many=True, noun="time point")
    e1, e2, t1, t2 = (uuid4() for _ in range(4))
    art = replace(
        _article(
            {
                (g.entity_type_id, None): (e1, e2),
                (nested.entity_type_id, e1): (t1,),
                (nested.entity_type_id, e2): (t2,),
            }
        ),
        entry_labels={e1: "Aspirin", e2: "Placebo", t1: "30 days", t2: "30 days"},
    )

    assert entry_names(nested, art) == {t1: "30 days", t2: "30 days"}
    assert [chain[-1][1] for _, chain in iter_records(nested, art, (g, nested))] == [
        "30 days",
        "30 days",
    ]


def _fielded(s):
    return replace(
        s,
        fields=(
            FieldDescriptor(
                field_id=uuid4(), label="x", type=ExtractionFieldType.TEXT, allowed_values=()
            ),
        ),
    )


def test_walk_is_depth_first_and_drops_only_fieldless_subtrees() -> None:
    g = _sec(uuid4(), many=True, order=0)
    items = _fielded(_sec(uuid4(), parent=g.entity_type_id, many=True, order=2))
    empty = _sec(uuid4(), order=1)
    flat = _fielded(_sec(uuid4(), order=3))
    assert [s.entity_type_id for s in walk_sections((flat, empty, items, g))] == [
        g.entity_type_id,
        items.entity_type_id,
        flat.entity_type_id,
    ]


def test_walk_terminates_on_a_parent_cycle() -> None:
    a_id, b_id = uuid4(), uuid4()
    a = _fielded(_sec(a_id, parent=b_id, many=True))
    b = _fielded(_sec(b_id, parent=a_id, many=True))
    assert walk_sections((a, b)) == ()


def test_level_of_is_the_nearest_repeating_self_or_ancestor() -> None:
    g = _sec(uuid4(), many=True)
    child = _sec(uuid4(), parent=g.entity_type_id)
    root = _sec(uuid4())
    secs = (g, child, root)
    assert (level_of(g, secs), level_of(child, secs), level_of(root, secs)) == (
        g.entity_type_id,
        g.entity_type_id,
        None,
    )


def test_instance_in_record_walks_two_singleton_steps() -> None:
    """Review Focus 2: MANY > fieldless ONE > fielded ONE."""
    g = _sec(uuid4(), many=True)
    mid = _sec(uuid4(), parent=g.entity_type_id)
    leaf = _sec(uuid4(), parent=mid.entity_type_id)
    e1, m1, l1 = uuid4(), uuid4(), uuid4()
    art = _article(
        {
            (g.entity_type_id, None): (e1,),
            (mid.entity_type_id, e1): (m1,),
            (leaf.entity_type_id, m1): (l1,),
        }
    )
    assert instance_in_record(leaf, art, e1, (g, mid, leaf)) == l1
    assert instance_in_record(g, art, e1, (g, mid, leaf)) == e1
