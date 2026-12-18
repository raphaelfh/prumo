import {vi} from 'vitest';

// jsdom has no layout. Stub vertical measurements only so fit-width zoom stays inactive.
export function mockViewport(height: number) {
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(height);
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(height);
}
