/**
 * The PDF engine with three pages, for a suite and its helper to share:
 * `vi.mock('@/pdf-viewer/engines/pdfjs', async () => (await import('@/test/helpers/pdfEngineMock')).pdfEngineMock())`
 */
import {createMockEngine} from '@/pdf-viewer/engines/mock';

/** What the viewer was asked to load, whether it fails, and what it waits for. */
export const pdf = {loads: [] as unknown[], error: null as Error | null, held: null as Promise<void> | null};

export function pdfEngineMock() {
  const engine = createMockEngine({numPages: 3});
  return {
    pdfJsEngine: {
      load: async (source: unknown) => {
        pdf.loads.push(source);
        await pdf.held;
        if (pdf.error) throw pdf.error;
        return engine.load(source as never);
      },
    },
  };
}
