/** What a draft can start from: the rule of every box that asks for it. */
import {z} from 'zod';

import {DRAFT_LIMIT} from '@/components/protocol/draftCopy';
import {t} from '@/lib/copy';
import {fillCopy} from '@/lib/protocol/fillCopy';

export const overLimit = (key: 'limit' | 'draftLimit', n: number): string =>
  fillCopy(t('protocolStart', key), {n: n.toLocaleString('en-US')});

export const startQuestionSchema = z.object({
  question: z
    .string()
    .trim()
    .min(1, {error: () => t('protocolStart', 'draftEmptyText')})
    .max(DRAFT_LIMIT, {error: (issue) => overLimit('draftLimit', String(issue.input).length)}),
});
export type StartQuestion = z.infer<typeof startQuestionSchema>;
