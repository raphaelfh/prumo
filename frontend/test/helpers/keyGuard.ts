/** Moves the clock past the first moments of a record, when `useKeyGuard` ignores keys. */
import {vi} from 'vitest';

const realNow = Date.now.bind(Date);
let ahead = 0;

export function passKeyGuard() {
  ahead += 400;
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + ahead);
}
