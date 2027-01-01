// frontend/components/extraction/dialogs/ImportTemplateFilePane.test.tsx
import {fireEvent, render, screen, waitFor} from '@testing-library/react';
import {useState} from 'react';
import {beforeEach, describe, expect, it, vi} from 'vitest';

const importTemplateFromFile = vi.fn();
// The real module exports the refusal class the pane branches on; only the
// api client it loads is stubbed.
vi.mock('@/integrations/api/client', () => ({apiClient: vi.fn(), ApiError: class ApiError extends Error {}}));
vi.mock('@/services/templateImportService', async (orig) => ({
  ...(await orig<typeof import('@/services/templateImportService')>()),
  importTemplateFromFile: (...a: unknown[]) => importTemplateFromFile(...a),
}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));

import {TemplatePortableRefusal} from '@/services/templateImportService';

import {ImportTemplateFilePane} from './ImportTemplateFilePane';
import {ImportTemplateProblem, type TemplateProblem} from './ImportTemplateProblem';

/** The dialog holds the problem and shows it beside its footer. */
function Host({onImported = vi.fn()}: {onImported?: (id: string) => void}) {
  const [problem, setProblem] = useState<TemplateProblem | null>(null);
  return (
    <>
      <ImportTemplateFilePane projectId="p" onImported={onImported} onProblem={setProblem} />
      {problem && (
        <div data-testid="problem">
          <ImportTemplateProblem problem={problem} />
        </div>
      )}
    </>
  );
}

function pickFile() {
  const input = screen.getByTestId('import-template-file-input') as HTMLInputElement;
  const file = new File(['{}'], 'x.prumo-template.json', {type: 'application/json'});
  fireEvent.change(input, {target: {files: [file]}});
  return file;
}

describe('ImportTemplateFilePane', () => {
  beforeEach(() => {
    importTemplateFromFile.mockReset();
  });

  it('submit is disabled until a file is chosen', () => {
    render(<Host />);
    expect(screen.getByTestId('import-template-file-submit')).toBeDisabled();
    pickFile();
    expect(screen.getByTestId('import-template-file-submit')).toBeEnabled();
  });

  it('posts the file and reports the new template id', async () => {
    importTemplateFromFile.mockResolvedValueOnce({
      ok: true, data: {templateId: 'new', entityTypesAdded: 2, fieldsAdded: 5},
    });
    const onImported = vi.fn();
    render(<Host onImported={onImported} />);
    const file = pickFile();
    fireEvent.click(screen.getByTestId('import-template-file-submit'));
    await waitFor(() => expect(importTemplateFromFile).toHaveBeenCalledWith('p', file));
    await waitFor(() => expect(onImported).toHaveBeenCalledWith('new'));
  });

  it('renders the typed rejection list, one line per issue', async () => {
    importTemplateFromFile.mockResolvedValueOnce({
      ok: false,
      error: new TemplatePortableRefusal(
        'This is not a valid form file. Problems: 1.\nsections[0].fields[1].name: String should match pattern',
        'TEMPLATE_IMPORT_INVALID',
        [{path: 'sections[0].fields[1].name', message: 'String should match pattern'}],
      ),
    });
    render(<Host />);
    pickFile();
    fireEvent.click(screen.getByTestId('import-template-file-submit'));
    const errors = await screen.findByTestId('problem');
    expect(errors).toHaveTextContent('The file was rejected:');
    expect(errors.querySelectorAll('li')).toHaveLength(1);
    expect(errors).toHaveTextContent('sections[0].fields[1].name: String should match pattern');
  });

  it('falls back to the message when there are no typed details', async () => {
    importTemplateFromFile.mockResolvedValueOnce({
      ok: false,
      error: new TemplatePortableRefusal(
        'Only extraction templates can be imported here.',
        'TEMPLATE_IMPORT_WRONG_KIND',
      ),
    });
    render(<Host />);
    pickFile();
    fireEvent.click(screen.getByTestId('import-template-file-submit'));
    expect(await screen.findByTestId('problem')).toHaveTextContent(
      'Only extraction templates can be imported here.',
    );
  });

  it('tells the user when the server capped the issue list', async () => {
    importTemplateFromFile.mockResolvedValueOnce({
      ok: false,
      error: new TemplatePortableRefusal(
        'This is not a valid form file. Problems: 57.',
        'TEMPLATE_IMPORT_INVALID',
        Array.from({length: 20}, (_, i) => ({path: `sections[${i}].name`, message: 'bad'})),
        57,
      ),
    });
    render(<Host />);
    pickFile();
    fireEvent.click(screen.getByTestId('import-template-file-submit'));
    const errors = await screen.findByTestId('problem');
    expect(errors.querySelectorAll('li')).toHaveLength(20);
    expect(errors).toHaveTextContent('+37 more');
  });

  it('refuses a file over the size cap without calling the service', async () => {
    render(<Host />);
    const input = screen.getByTestId('import-template-file-input') as HTMLInputElement;
    const big = new File([new Uint8Array(2 * 1024 * 1024 + 1)], 'big.prumo-template.json', {
      type: 'application/json',
    });
    fireEvent.change(input, {target: {files: [big]}});
    expect(screen.getByTestId('import-template-file-submit')).toBeDisabled();
    expect(await screen.findByTestId('problem')).toHaveTextContent('larger than 2 MB');
    expect(importTemplateFromFile).not.toHaveBeenCalled();
  });

  it('a new pick clears what was said of the file before', async () => {
    importTemplateFromFile.mockResolvedValueOnce({ok: false, error: new Error('refused')});
    render(<Host />);
    pickFile();
    fireEvent.click(screen.getByTestId('import-template-file-submit'));
    expect(await screen.findByTestId('problem')).toHaveTextContent('refused');
    pickFile();
    expect(screen.queryByTestId('problem')).not.toBeInTheDocument();
  });

  it('shows the trust notice', () => {
    render(<Host />);
    expect(screen.getByText(/Only use files you trust/)).toBeInTheDocument();
  });
});
