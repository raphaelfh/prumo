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

const allFields = (sections: GridSection[]): GridField[] =>
  sections.flatMap((section) => [...section.fields, ...allFields(section.children)]);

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
  const fields = allFields(
    buildTemplateTree(
      entityTypes,
      withFieldSaves(entityTypes.flatMap((et) => et.fields), saves),
    ),
  );
  const refused = new Set(
    saves.filter((save) => save.status === 'failed').map((save) => save.fieldId),
  );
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
    ...fields.flatMap((field): PublishBlocker[] => [
      ...(refused.has(field.id)
        ? [
            {
              key: `${field.id}:save`,
              text: t('templateConfig', 'blockerNotSaved').replace('{{field}}', field.label),
              target: {kind: 'field', fieldId: field.id} as const,
            },
          ]
        : []),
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
  ];
}
