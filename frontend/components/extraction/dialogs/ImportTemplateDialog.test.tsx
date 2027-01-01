// frontend/components/extraction/dialogs/ImportTemplateDialog.test.tsx
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {ReactNode} from 'react';
import {beforeEach, describe, expect, it, vi} from 'vitest';

// One stable array: a fresh [] per render is a latent loop shape even now
// that the render-phase selection sync is gone.
const CATALOGUE = [
  {id: 'g1', name: 'CHARMS', description: 'd', framework: 'CHARMS', version: '1.0', kind: 'extraction', entity_types_count: 14},
];
// Only the catalogue read is stubbed: the dialog's list refresh must stay the
// real `useInvalidateProjectTemplates`, which the invalidate-count contract
// below counts.
vi.mock('@/hooks/hitl/useProjectTemplates', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/hitl/useProjectTemplates')>()),
  useGlobalTemplateCatalogue: () => ({data: CATALOGUE, isPending: false}),
}));
// Both panes stay stubbed: un-stubbing ProjectTemplatesList would add its own
// query and quietly break the invalidate-count contract below.
vi.mock('./ProjectTemplatesList', () => ({
  ProjectTemplatesList: ({onSwitched}: {onSwitched: (id: string) => void}) => (
    <button data-testid="stub-switch" onClick={() => onSwitched('switched-id')} />
  ),
}));
vi.mock('./ImportTemplateFilePane', () => ({
  ImportTemplateFilePane: ({onImported, onProblem}: {
    onImported: (id: string) => void;
    onProblem: (problem: {lines: string[]; hidden: number}) => void;
  }) => (
    <>
      <button data-testid="stub-import" onClick={() => onImported('imported-id')} />
      <button data-testid="stub-refuse" onClick={() => onProblem({lines: ['sections[0]: bad'], hidden: 0})} />
    </>
  ),
}));
const importGlobalTemplate = vi.fn();
vi.mock('@/services/templateImportService', () => ({
  importGlobalTemplate: (...a: unknown[]) => importGlobalTemplate(...a),
}));
const toast = vi.hoisted(() => ({success: vi.fn(), error: vi.fn()}));
vi.mock('sonner', () => ({toast}));
// The dialog reaches the project-template hooks (to refresh the shared list
// query), whose import graph loads the supabase client — that throws at
// module load in the env-less Frontend Tests CI job.
vi.mock('@/integrations/supabase/client', () => ({supabase: {}}));

import {projectTemplatesKeys} from '@/lib/query-keys/extraction';

import {ImportTemplateDialog} from './ImportTemplateDialog';

/** The two IMPORT panes refresh the shared project-template query before
 * reporting the new id, so the dialog needs a real client. `invalidateSpy`
 * counts that refresh — Switch must not add one of its own. */
function renderDialog(ui: ReactNode) {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  const invalidateSpy = vi.spyOn(client, 'invalidateQueries');
  return {...render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>), invalidateSpy};
}

/** Radix TabsTrigger composes mousedown/keydown/focus and NO onClick, so
 * fireEvent.click is a silent no-op — every switch goes through user-event. */
const openTab = (user: ReturnType<typeof userEvent.setup>, name: 'file' | 'project') =>
  user.click(screen.getByTestId(`import-template-tab-${name}`));

describe('ImportTemplateDialog (add a template)', () => {
  beforeEach(() => {
    importGlobalTemplate.mockReset();
    toast.success.mockClear();
    toast.error.mockClear();
  });

  it('catalogue import closes with the new id on success and stays open on failure', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    const onActiveTemplateChanged = vi.fn();
    importGlobalTemplate.mockResolvedValueOnce({
      ok: true,
      data: {templateId: 'cloned', entityTypesAdded: 14, fieldsAdded: 82},
    });
    renderDialog(
      <ImportTemplateDialog
        projectId="p"
        open
        onOpenChange={onOpenChange}
        onActiveTemplateChanged={onActiveTemplateChanged}
      />,
    );

    // Nothing is pre-selected any more, so the submit starts disabled and the
    // user must pick a card first.
    expect(screen.getByTestId('import-template-submit')).toBeDisabled();
    await user.click(screen.getByRole('radio', {name: 'CHARMS'}));

    await user.click(screen.getByTestId('import-template-submit'));
    await waitFor(() => expect(importGlobalTemplate).toHaveBeenCalledWith('p', 'g1'));
    await waitFor(() => expect(onActiveTemplateChanged).toHaveBeenCalledWith('cloned'));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(toast.success).toHaveBeenCalled();

    onOpenChange.mockClear();
    onActiveTemplateChanged.mockClear();
    importGlobalTemplate.mockResolvedValueOnce({ok: false, error: new Error('boom')});
    await user.click(screen.getByTestId('import-template-submit'));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('The form was not added');
    expect(alert).toHaveTextContent('boom');
    // Outside the part that scrolls, next to the buttons.
    expect(alert.parentElement).toBe(screen.getByTestId('import-template-dialog'));
    expect(onActiveTemplateChanged).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  it('shows what was refused in a file beside the buttons, until another tab is opened', async () => {
    const user = userEvent.setup();
    renderDialog(
      <ImportTemplateDialog projectId="p" open onOpenChange={vi.fn()} onActiveTemplateChanged={vi.fn()} />,
    );
    await openTab(user, 'file');
    await user.click(screen.getByTestId('stub-refuse'));
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('sections[0]: bad');
    expect(alert.parentElement).toBe(screen.getByTestId('import-template-dialog'));
    await openTab(user, 'project');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows one pane at a time under the new title, with only Close in the footer', async () => {
    const user = userEvent.setup();
    renderDialog(
      <ImportTemplateDialog
        projectId="p"
        open
        onOpenChange={vi.fn()}
        onActiveTemplateChanged={vi.fn()}
      />,
    );
    expect(screen.getByTestId('import-template-dialog')).toHaveTextContent('Choose a form');

    // Catalogue is the default pane; the other two are not merely hidden,
    // Radix drops them from the DOM.
    expect(screen.getByTestId('import-template-submit')).toBeInTheDocument();
    expect(screen.queryByTestId('stub-import')).not.toBeInTheDocument();
    expect(screen.queryByTestId('stub-switch')).not.toBeInTheDocument();

    // The old layout showed the catalogue submit and the file pane's own
    // button at once; exactly one primary action may be reachable now.
    await openTab(user, 'file');
    expect(screen.getByTestId('stub-import')).toBeInTheDocument();
    expect(screen.queryByTestId('import-template-submit')).not.toBeInTheDocument();

    await openTab(user, 'project');
    expect(screen.getByTestId('stub-switch')).toBeInTheDocument();

    // Scoped by testid: shadcn's DialogContent renders its own sr-only
    // "Close" X, so the accessible name alone is ambiguous.
    expect(screen.getByTestId('import-template-close')).toHaveTextContent('Close');
  });

  it('forwards switch and file import through the one active-template callback', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    const onActiveTemplateChanged = vi.fn();
    renderDialog(
      <ImportTemplateDialog
        projectId="p"
        open
        onOpenChange={onOpenChange}
        onActiveTemplateChanged={onActiveTemplateChanged}
      />,
    );

    await openTab(user, 'project');
    await user.click(screen.getByTestId('stub-switch'));
    // closeWith closes BEFORE awaiting anything; closeAfterImport closes then
    // awaits the invalidation.
    expect(onOpenChange).toHaveBeenCalledWith(false);
    await waitFor(() => expect(onActiveTemplateChanged).toHaveBeenCalledWith('switched-id'));

    await openTab(user, 'file');
    await user.click(screen.getByTestId('stub-import'));
    await waitFor(() => expect(onActiveTemplateChanged).toHaveBeenCalledWith('imported-id'));
  });

  it('selects a template from the card overlay (not just the name label) and enables submit', async () => {
    // The card lost its own onClick (task-10 fix round 1, R13): a bare
    // clickable div with no role/label fell through the base-layer arrow-
    // cursor rule to the text I-beam. It is now an absolutely-positioned,
    // aria-hidden `<label htmlFor={template.id}>` stacked over the whole
    // card, which is the CSS-guaranteed top hit target for a click anywhere
    // in that area (a positioned element always paints over static
    // in-flow content in the same stacking context) — so a click on the
    // card's description or framework badge reaches this overlay in a real
    // browser. jsdom has no layout engine and cannot replicate that
    // pixel-level hit-testing, so this exercises the overlay control
    // directly rather than the description text it visually sits above.
    const user = userEvent.setup();
    renderDialog(
      <ImportTemplateDialog
        projectId="p"
        open
        onOpenChange={vi.fn()}
        onActiveTemplateChanged={vi.fn()}
      />,
    );
    expect(screen.getByTestId('import-template-submit')).toBeDisabled();
    expect(screen.getByRole('radio', {name: 'CHARMS'})).not.toBeChecked();

    const overlay = document.querySelector('label[aria-hidden="true"]');
    expect(overlay).not.toBeNull();
    await user.click(overlay as HTMLElement);

    expect(screen.getByRole('radio', {name: 'CHARMS'})).toBeChecked();
    expect(screen.getByTestId('import-template-submit')).toBeEnabled();
  });

  it('stacks the visible name label above the card overlay so a real browser click reaches it', async () => {
    // The e2e flow (template-import.ui.e2e.ts) clicks the visible
    // `<label>CHARMS</label>` when the submit is already enabled; without a
    // higher stacking order than the absolutely-positioned card overlay,
    // Playwright's actionability check finds the overlay intercepting the
    // click. jsdom does no hit-testing, so assert the class directly.
    const user = userEvent.setup();
    renderDialog(
      <ImportTemplateDialog
        projectId="p"
        open
        onOpenChange={vi.fn()}
        onActiveTemplateChanged={vi.fn()}
      />,
    );
    const nameLabel = screen.getByText('CHARMS', {selector: 'label'});
    expect(nameLabel.className.split(/\s+/)).toEqual(expect.arrayContaining(['relative', 'z-10']));

    expect(screen.getByRole('radio', {name: 'CHARMS'})).not.toBeChecked();
    await user.click(nameLabel);
    expect(screen.getByRole('radio', {name: 'CHARMS'})).toBeChecked();
  });

  it('refreshes the list for an import but NOT for a Switch', async () => {
    const user = userEvent.setup();
    const {invalidateSpy} = renderDialog(
      <ImportTemplateDialog
        projectId="p"
        open
        onOpenChange={vi.fn()}
        onActiveTemplateChanged={vi.fn()}
      />,
    );

    // Switch went through the set-active mutation, which already awaited its
    // own invalidation — a second one here is a wasted round trip.
    await openTab(user, 'project');
    await user.click(screen.getByTestId('stub-switch'));
    await waitFor(() => expect(invalidateSpy).not.toHaveBeenCalled());

    // A file import spoke straight to the service, so nothing refreshed yet.
    await openTab(user, 'file');
    await user.click(screen.getByTestId('stub-import'));
    await waitFor(() =>
      expect(invalidateSpy).toHaveBeenCalledWith({queryKey: projectTemplatesKeys.all}),
    );
    expect(invalidateSpy).toHaveBeenCalledTimes(1);
  });
});
