/** What a person reads when the API refuses or fails. The code, the status and the details stay as the server gave them. */
import {t} from '@/lib/copy';

interface Failure {
  status: number;
  code: string;
  message?: string;
  details?: Record<string, unknown>;
}

/** Codes of a 5xx whose text is about the code, not for a person. */
const INTERNAL = new Set(['INTERNAL_ERROR', 'HTTP_ERROR', 'UNKNOWN_ERROR']);

/** What a person can put right in a field. The other faults are the page's own. */
const FIXABLE = new Set([
  'value_error',
  'string_too_long',
  'string_too_short',
  'too_long',
  'too_short',
  'greater_than',
  'greater_than_equal',
  'less_than',
  'less_than_equal',
]);

interface FieldFault {
  type: string;
  loc: unknown[];
  msg: string;
}

const isFieldFault = (entry: unknown): entry is FieldFault => {
  const {type, loc, msg} = (entry ?? {}) as Partial<FieldFault>;
  return typeof type === 'string' && Array.isArray(loc) && typeof msg === 'string';
};

/** The first fault of a request the framework refused, for example `body.title: String should have at most 200 characters`. */
function fieldMessage({type, loc, msg}: FieldFault): string {
  if (!FIXABLE.has(type)) return t('common', 'errors_invalidRequest');
  const words = msg
    .replace(/^Value error, /, '')
    .replace(/^\w+ should /, 'It should ')
    .replace(' after validation', '');
  const reason = /[.!?]$/.test(words) ? words : `${words}.`;
  const field = loc.slice(1).filter((part) => typeof part === 'string').at(-1);
  if (field === undefined) return reason;
  const name = field.replaceAll('_', ' ');
  return t('common', 'errors_invalidField')
    .replace('{{field}}', () => name.charAt(0).toUpperCase() + name.slice(1))
    .replace('{{reason}}', () => reason);
}

export function failureMessage({status, code, message, details}: Failure): string {
  if (status >= 500 && (!message || INTERNAL.has(code))) return t('common', 'errors_serverError');
  if (status === 429 && !message) return t('common', 'errors_tooManyRequests');
  const first: unknown = code === 'VALIDATION_ERROR' && Array.isArray(details?.errors) ? details.errors[0] : undefined;
  if (isFieldFault(first)) return fieldMessage(first);
  return message || t('common', 'errors_unknownError');
}
