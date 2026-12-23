/**
 * Mock localStorage for test environment
 * Must be imported BEFORE any module that uses localStorage (e.g. MSW)
 */

const localStorageMock = (() => {
  let store: Record<string, string> = {};

  return {
    getItem: (key: string) => {
      return store[key] || null;
    },
    setItem: (key: string, value: string) => {
      store[key] = value.toString();
    },
    removeItem: (key: string) => {
      delete store[key];
    },
    clear: () => {
      store = {};
    },
  };
})();

// Defined, not assigned: `localStorage` is a getter-only property of the jsdom
// window, and an assignment to the global reaches that window. `window` is the
// global object here, so one definition covers both names.
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  writable: true,
  value: localStorageMock,
});

export {};
