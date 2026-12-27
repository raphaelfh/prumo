/**
 * The PDF engine with three pages, for a suite and its helper to share:
 * `vi.mock('@/pdf-viewer/engines/pdfjs', async () => (await import('@/test/helpers/pdfEngineMock')).pdfEngineMock())`
 */
import {createMockEngine} from '@/pdf-viewer/engines/mock';

/** What the viewer was asked to load, and whether it fails. */
export const pdf = {loads: [] as unknown[], error: null as Error | null};

export function pdfEngineMock() {
  const engine = createMockEngine({numPages: 3});
  return {
    pdfJsEngine: {
      load: async (source: unknown) => {
        pdf.loads.push(source);
        if (pdf.error) throw pdf.error;
        return engine.load(source as never);
      },
    },
  };
}
