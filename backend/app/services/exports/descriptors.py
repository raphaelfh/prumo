"""Tree-derived export descriptors (trees B4, spec §10).

Lives directly under ``exports/`` rather than in ``exports/extraction/``
for the reason ``extraction_scope_marking`` gives: that package's
``__init__`` imports ``workbook``, which imports this service at module
level, so a module-level import of anything inside it from the service
closes a cycle. Verified rather than assumed — the import fails with
``cannot import name 'AIProposalRow' from partially initialized module``.

The export used to partition an article's instances by ``role``: every
child-section instance into one flat ``model_instances`` tuple, everything
else into ``section_instances`` keyed by entity type. Neither key records
WHICH entry an instance belongs to, so a consumer that wanted "the third
model's column" could only index the flat tuple positionally — and with one
instance per (entry, singleton child), that tuple is
``entries x child sections`` long. One CHARMS model rendered as six
sub-columns with its values on a diagonal.

``parent_instance_id`` already carries the missing edge. Grouping on it
needs no role, no enum and no second query.
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from typing import TYPE_CHECKING
from uuid import UUID

from app.models.extraction import ExtractionCardinality
from app.models.extraction_instance import ExtractionInstance

if TYPE_CHECKING:  # descriptors live in the service; importing them at
    # runtime would close an import cycle.
    from app.services.extraction_export_service import (
        ArticleDescriptor,
        ExportMode,
        SectionDescriptor,
    )

# (entity_type_id, parent_instance_id) — ``None`` parent for a root section.
EntryKey = tuple[UUID, UUID | None]

# (run_id, instance_id, field_id, rater): rater ``None`` is the consensus slot
# only; every reviewer slot, single_user included, is keyed by reviewer_id (R1).
ValueKey = tuple[UUID, UUID, UUID, UUID | None]


def value_key(
    run_id: UUID, instance_id: UUID, field_id: UUID, rater: UUID | None = None
) -> ValueKey:
    return (run_id, instance_id, field_id, rater)


def primary_rater(mode: ExportMode, reviewer_id: UUID | None) -> UUID | None:
    """The slot a single-slot reader reads: the reviewer in single_user, else
    consensus (``None``). Compared by value: ``ExportMode`` is TYPE_CHECKING-only."""
    return reviewer_id if mode == "single_user" else None


def build_entries(
    instances: Iterable[ExtractionInstance],
) -> dict[EntryKey, tuple[UUID, ...]]:
    """Group instance ids by ``(entity_type_id, parent_instance_id)``.

    Ordered by ``(sort_order, id)``. The id tiebreak is load-bearing: the
    loader orders by ``(entity_type_id, sort_order)`` with nothing after it,
    so two siblings sharing a ``sort_order`` came back in whatever order
    Postgres chose and an article's entry columns could swap between two
    exports of unchanged data.
    """
    grouped: dict[EntryKey, list[ExtractionInstance]] = {}
    for inst in instances:
        grouped.setdefault((inst.entity_type_id, inst.parent_instance_id), []).append(inst)
    return {
        key: tuple(i.id for i in sorted(rows, key=lambda i: (i.sort_order or 0, str(i.id))))
        for key, rows in grouped.items()
    }


@dataclass(frozen=True)
class EntryColumn:
    """One sub-column of one article: the entry chosen at each repeating section.

    Replaces the integer ``model_index`` the matrix and summary builders
    passed around. An index only works against a single flat axis; once a
    group owns a group, a column is a CHOICE PER LEVEL, and that is what a
    section walks up to find its own instance.
    """

    selection: Mapping[UUID, UUID]


def _children_of(
    sections: Sequence[SectionDescriptor], parent_id: UUID | None
) -> list[SectionDescriptor]:
    return sorted(
        (s for s in sections if s.parent_entity_type_id == parent_id),
        key=lambda s: (s.sort_order, str(s.entity_type_id)),
    )


def _repeats(section: SectionDescriptor) -> bool:
    """Spec §10 calls this ``repeats``; ``cardinality`` already says it.

    Carrying a second field would be derivable state that can disagree with
    the one it is derived from.
    """
    return section.cardinality is ExtractionCardinality.MANY


def build_columns(
    sections: Sequence[SectionDescriptor],
    article: ArticleDescriptor,
) -> tuple[EntryColumn, ...]:
    """Enumerate an article's sub-columns.

    Root repeating sections share ONE axis rather than being crossed with
    each other (spec §5.4: one instance axis per article, a shorter one
    repeating its last entry). Below a root entry the axis widens by that
    entry's own nested count — ``e1`` with three nested entries and ``e2``
    with one give four columns, not eight (spec §10).
    """
    roots = _children_of(sections, None)
    repeating_roots = [s for s in roots if _repeats(s)]
    root_positions = max(
        (len(article.entries.get((s.entity_type_id, None), ())) for s in repeating_roots),
        default=0,
    )
    if root_positions == 0:
        return (EntryColumn(selection={}),)

    columns: list[EntryColumn] = []
    for position in range(root_positions):
        selection: dict[UUID, UUID] = {}
        for root in repeating_roots:
            ids = article.entries.get((root.entity_type_id, None), ())
            if ids:
                # A shorter axis repeats its last entry rather than blanking.
                selection[root.entity_type_id] = ids[min(position, len(ids) - 1)]
        roots_added = list(selection)
        columns.extend(_expand(sections, article, selection, roots_added, frozenset(roots_added)))
    return tuple(columns)


def _expand(
    sections: Sequence[SectionDescriptor],
    article: ArticleDescriptor,
    selection: dict[UUID, UUID],
    frontier: Sequence[UUID],
    seen: frozenset[UUID],
) -> list[EntryColumn]:
    """Widen one root position by the nested groups under its chosen entries.

    ``frontier`` is the levels added by the previous round, so each round
    descends exactly one level; walking the whole selection again would keep
    rediscovering the level above and never terminate. ``seen`` is the cycle
    guard: after 0069 (B5) ``parent_entity_type_id`` is a self-referential FK
    with nothing forbidding a cycle, and an export worker that recurses on
    one hangs rather than fails.
    """
    nested: list[tuple[SectionDescriptor, tuple[UUID, ...]]] = []
    for entity_type_id in frontier:
        instance_id = selection[entity_type_id]
        for child in _children_of(sections, entity_type_id):
            if not _repeats(child) or child.entity_type_id in seen:
                continue
            ids = article.entries.get((child.entity_type_id, instance_id), ())
            if ids:
                nested.append((child, ids))
    if not nested:
        return [EntryColumn(selection=dict(selection))]

    # Sibling nested groups share the entry's columns rather than crossing —
    # the same one-axis rule the roots follow, one level down.
    width = max(len(ids) for _, ids in nested)
    out: list[EntryColumn] = []
    for j in range(width):
        deeper = dict(selection)
        for child, ids in nested:
            deeper[child.entity_type_id] = ids[min(j, len(ids) - 1)]
        added = [child.entity_type_id for child, _ in nested]
        out.extend(_expand(sections, article, deeper, added, seen | frozenset(added)))
    return out


def instance_for(
    section: SectionDescriptor,
    article: ArticleDescriptor,
    column: EntryColumn,
    sections: Sequence[SectionDescriptor],
) -> UUID | None:
    """The instance whose values feed this section in this column.

    Walks ``parent_entity_type_id`` up to a root, so a singleton child is
    resolved UNDER the entry the column selected — the whole fix. A
    repeating section reads the column's own choice; a singleton reads the
    one instance under its resolved parent.
    """
    parent_instance_id: UUID | None = None
    if section.parent_entity_type_id is not None:
        parent = next(
            (s for s in sections if s.entity_type_id == section.parent_entity_type_id),
            None,
        )
        if parent is None:
            # A dangling parent — unreachable while the FK holds, and NOT
            # reachable through the output-shape filter, which keys on sheet
            # BUILDER identity and never narrows `layout.sections`. Answering
            # "no instance" renders a blank cell, which is what every other
            # unresolvable coordinate here does.
            return None
        parent_instance_id = instance_for(parent, article, column, sections)
        if parent_instance_id is None:
            return None

    if _repeats(section):
        return column.selection.get(section.entity_type_id)
    ids = article.entries.get((section.entity_type_id, parent_instance_id), ())
    return ids[0] if ids else None


def root_instance(article: ArticleDescriptor, entity_type_id: UUID) -> UUID | None:
    """The one instance of a ROOT section — its first, or nothing.

    Replaces ``article.section_instances.get(et, ())[0]`` in the appraisal
    roll-up and the scope projection. It deliberately keeps an accident of
    that expression: a section nested under an entry has no
    ``parent_instance_id IS NULL`` row, so it resolves to ``None`` and a
    scope rule still cannot key on one. Walking the chain here instead would
    quietly start feeding per-entry values into the out-of-scope pass.
    """
    ids = article.entries.get((entity_type_id, None), ())
    return ids[0] if ids else None


def all_instances_of(article: ArticleDescriptor, entity_type_id: UUID) -> tuple[UUID, ...]:
    """Every instance of one section, across all of its parents.

    The scope pass marks every record, so it wants the whole set rather
    than one column's pick — ordered by parent, then within a parent by the
    order ``build_entries`` fixed.
    """
    return tuple(
        instance_id
        for (et, _parent), ids in article.entries.items()
        if et == entity_type_id
        for instance_id in ids
    )


def _stem(section: SectionDescriptor) -> str:
    """The noun one record of this section is called.

    The entry noun is authored lowercase ("model", "arm"), so it is
    Title-Cased; a section LABEL is authored for display and is used
    verbatim, which is what the old cardinality-MANY branch did.
    """
    return section.entry_label.title() if section.entry_label else section.label


def ancestry(
    section: SectionDescriptor, sections: Sequence[SectionDescriptor]
) -> list[SectionDescriptor]:
    """``section`` and its ancestors, root first."""
    chain: list[SectionDescriptor] = []
    seen: set[UUID] = set()
    current: SectionDescriptor | None = section
    while current is not None and current.entity_type_id not in seen:
        chain.append(current)
        seen.add(current.entity_type_id)
        parent_id = current.parent_entity_type_id
        current = (
            next((s for s in sections if s.entity_type_id == parent_id), None)
            if parent_id
            else None
        )
    chain.reverse()
    return chain


def walk_sections(sections: Sequence[SectionDescriptor]) -> tuple[SectionDescriptor, ...]:
    """Rule 2: the sections in depth-first preorder from the roots.

    Siblings follow ``_children_of``. A section is dropped only when neither
    it nor any descendant has fields, so a fieldless group that owns fielded
    children stays. ``seen`` is the cycle guard (see ``_expand``): a section
    on a parent cycle is never reached from a root, so it is never walked.
    """
    seen: set[UUID] = set()

    def visit(section: SectionDescriptor) -> list[SectionDescriptor]:
        if section.entity_type_id in seen:
            return []
        seen.add(section.entity_type_id)
        below = [
            s for child in _children_of(sections, section.entity_type_id) for s in visit(child)
        ]
        if not section.fields and not below:
            return []
        return [section, *below]

    return tuple(s for root in _children_of(sections, None) for s in visit(root))


def level_of(section: SectionDescriptor, sections: Sequence[SectionDescriptor]) -> UUID | None:
    """Rule 1: the nearest repeating section at or above ``section``.

    ``None`` is the root level, Articles: a ``one`` section with no repeating
    ancestor joins it.
    """
    return next(
        (s.entity_type_id for s in reversed(ancestry(section, sections)) if _repeats(s)),
        None,
    )


def instance_in_record(
    section: SectionDescriptor,
    article: ArticleDescriptor,
    record_id: UUID | None,
    sections: Sequence[SectionDescriptor],
) -> UUID | None:
    """The instance of ``section`` inside one record of its level.

    ``record_id`` is the level instance (``None`` at the root level). Every
    step below the level is a ``one`` section by rule 1, so each step takes
    the first instance under the previous one.
    """
    chain = ancestry(section, sections)
    level = level_of(section, sections)
    start = 0
    instance_id = record_id
    if level is not None:
        if record_id is None:
            return None
        start = next(i for i, s in enumerate(chain) if s.entity_type_id == level) + 1
    for step in chain[start:]:
        ids = article.entries.get((step.entity_type_id, instance_id), ())
        if not ids:
            return None
        instance_id = ids[0]
    return instance_id


def record_labels(
    section: SectionDescriptor, article: ArticleDescriptor, ids: Sequence[UUID]
) -> tuple[str, ...]:
    """Rule 6: what each sibling entry is called, in order.

    Its name in the form, or "{stem} {position}" when it has none. Siblings that
    share a name get their position after it, so a name points at one record.
    """
    names = [
        article.entry_labels.get(instance_id) or f"{_stem(section)} {position}"
        for position, instance_id in enumerate(ids, start=1)
    ]
    shared = Counter(name.casefold() for name in names)
    return tuple(
        f"{name} ({position})" if shared[name.casefold()] > 1 else name
        for position, name in enumerate(names, start=1)
    )


def entry_heading(section: SectionDescriptor) -> str | None:
    """What a row of this section's entry names is headed; ``None`` when it does not repeat."""
    return _stem(section) if _repeats(section) else None


def entry_names(section: SectionDescriptor, article: ArticleDescriptor) -> dict[UUID, str]:
    """Every entry of one section, under any parent, by its :func:`record_labels` name."""
    return {
        instance_id: name
        for (entity_type_id, _parent), ids in article.entries.items()
        if entity_type_id == section.entity_type_id
        for instance_id, name in zip(ids, record_labels(section, article, ids), strict=True)
    }


def iter_records(
    section: SectionDescriptor,
    article: ArticleDescriptor,
    sections: Sequence[SectionDescriptor],
) -> tuple[tuple[UUID, tuple[tuple[UUID, str], ...]], ...]:
    """``(instance_id, chain)`` for every record of one section.

    ``chain`` holds one ``(instance_id, record_label)`` per repeating level
    above (and including) the row, root first (spec §10, rule 6).

    Each level of the chain multiplies the records below it, which is what
    the flat ``model_instances`` tuple could not express: every child row was
    labelled with the CONTAINER's noun and a running index over that tuple,
    so an article with two models produced twelve "Model 1..12" rows on each
    child sheet, six of them empty.
    """
    Chain = tuple[tuple[UUID, str], ...]
    records: list[tuple[UUID | None, Chain]] = [(None, ())]
    for level in ancestry(section, sections):
        grown: list[tuple[UUID | None, Chain]] = []
        for parent_instance_id, chain in records:
            ids = article.entries.get((level.entity_type_id, parent_instance_id), ())
            if _repeats(level):
                grown.extend(
                    (instance_id, (*chain, (instance_id, name)))
                    for instance_id, name in zip(
                        ids, record_labels(level, article, ids), strict=True
                    )
                )
            elif ids:
                grown.append((ids[0], chain))
        records = grown
    return tuple((iid, chain) for iid, chain in records if iid is not None)


def record_keys(
    article: ArticleDescriptor, instance_id: UUID, sections: Sequence[SectionDescriptor]
) -> tuple[UUID, UUID | None, SectionDescriptor | None]:
    """R18: ``(record_id, parent_record_id, level section)`` of one instance.

    ``record_id`` is the nearest self-or-ancestor instance of a repeating
    section, else the article; ``parent_record_id`` is the next one above it,
    else the article, and ``None`` when the record is the article itself.
    The section is ``None`` when the instance's section is not in ``sections``.
    """
    parent_of = {iid: (et, parent) for (et, parent), ids in article.entries.items() for iid in ids}
    by_id = {s.entity_type_id: s for s in sections}
    section = by_id.get(parent_of[instance_id][0]) if instance_id in parent_of else None
    repeating: list[UUID] = []
    current: UUID | None = instance_id
    seen: set[UUID] = set()
    while current is not None and current in parent_of and current not in seen:
        seen.add(current)
        et, parent = parent_of[current]
        step = by_id.get(et)
        if step is not None and _repeats(step):
            repeating.append(current)
        current = parent
    if not repeating:
        return article.article_id, None, section
    parent_record = repeating[1] if len(repeating) > 1 else article.article_id
    return repeating[0], parent_record, section


def count_level_records(
    sections: Sequence[SectionDescriptor], articles: Sequence[ArticleDescriptor]
) -> int:
    """Rows on the repeating-level sheets, over the articles that have a run."""
    return sum(
        len(iter_records(s, a, sections))
        for s in walk_sections(sections)
        if _repeats(s)
        for a in articles
        if a.run_id is not None
    )


def descendant_instances(article: ArticleDescriptor, instance_id: UUID) -> set[UUID]:
    """``instance_id`` and every instance beneath it.

    The completeness scope of one Summary row: an entry is "80% filled"
    counting its own fields and its children's, and nothing from a sibling
    entry.
    """
    found = {instance_id}
    stack = [instance_id]
    while stack:
        parent = stack.pop()
        for (_et, parent_instance_id), ids in article.entries.items():
            if parent_instance_id != parent:
                continue
            for child in ids:
                if child not in found:
                    found.add(child)
                    stack.append(child)
    return found


def root_groups(sections: Sequence[SectionDescriptor]) -> list[SectionDescriptor]:
    """Root sections that repeat — the axes a template fans out on."""
    return [s for s in _children_of(sections, None) if _repeats(s)]
