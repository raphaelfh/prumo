import { ApiError } from '@/integrations/api/client';

/** Somebody who can only read opened an article nobody has started: there is no run to show, and no error. */
export const isNotStarted = (error: unknown): boolean =>
  error instanceof ApiError && error.code === 'RUN_NOT_STARTED';

/** Why an article did not open. */
export interface OpenFailure {
  message: string;
  notStarted: boolean;
}
