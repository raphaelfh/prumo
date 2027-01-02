import type {TemplateEntityTypeWithFields} from '@/hooks/extraction/useTemplateEntityTypes';
import {t} from '@/lib/copy';
import {withFieldSaves, type FieldSave} from '@/stores/templateSaves';

import {buildTemplateTree, hasNoOptions, type GridField, type GridSection} from './templateTree';
import type {TemplateFocusTarget} from './useTemplateFocus';

/** Something to settle before the form can be published, and where it is. */
export interface PublishBlocker {
  key: string;
  text: string;
  target: TemplateFocusTarget;
}

const allSections = (sections: GridSection[]): GridSection[] =>
  sections.flatMap((section) => [section, ...allSections(section.children)]);

/**
 * What keeps the form from being published, in the order a person meets it.
 * The server refuses a choice without options as well; it cannot know of an
 * edit it never got.
 */
export function publishBlockersOf({
  entityTypes,
  saves,
  instructionUnsaved,
}: {
  entityTypes: TemplateEntityTypeWithFields[];
  saves: readonly FieldSave[];
  instructionUnsaved: boolean;
}): PublishBlocker[] {
  const sections = allSections(
    buildTemplateTree(
      withFieldSaves(entityTypes, saves),
      withFieldSaves(entityTypes.flatMap((et) => et.fields), saves),
    ),
  );
  const refused = new Set(
    saves.filter((save) => save.status === 'failed').map((save) => save.rowId),
  );
  const notSaved = ({id, label}: GridSection | GridField, target: TemplateFocusTarget): PublishBlocker[] =>
    refused.has(id)
      ? [{key: `${id}:save`, text: t('templateConfig', 'blockerNotSaved').replace('{{field}}', label), target}]
      : [];
  return [
    ...(instructionUnsaved
      ? [
          {
            key: 'instruction',
            text: t('templateConfig', 'blockerInstruction'),
            target: {kind: 'template'} as const,
          },
        ]
      : []),
    ...sections.flatMap((section) => [
      ...notSaved(section, {kind: 'section', sectionId: section.id}),
      ...section.fields.flatMap((field): PublishBlocker[] => [
        ...notSaved(field, {kind: 'field', fieldId: field.id}),
        ...(hasNoOptions(field)
          ? [
              {
                key: `${field.id}:options`,
                text: t('templateConfig', 'blockerNoOptions').replace('{{field}}', field.label),
                target: {kind: 'field', fieldId: field.id, group: 'options'} as const,
              },
            ]
          : []),
      ]),
    ]),
  ];
}
