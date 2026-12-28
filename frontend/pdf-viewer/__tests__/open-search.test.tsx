/**
 * A find that the screen around the viewer asks for, on the store it shares: the bar opens with the
 * word and goes to the first place, and the focus stays where the person has it.
 */
import {act, fireEvent, render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import * as legacyPdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import {beforeEach, describe, expect, it, vi} from 'vitest';

import {TooltipProvider} from '@/components/ui/tooltip';

import {createViewerStore} from '../core/store';
import {createMockEngine} from '../engines/mock';
import {mockViewport} from './mockViewport';

vi.mock('pdfjs-dist', () => legacyPdfjs);

const {PrumoPdfViewer} = await import('../PrumoPdfViewer');

beforeEach(() => {
  mockViewport(725);
  // The ⌘F listener asks whether the viewer is on screen, which jsdom never says.
  vi.spyOn(HTMLElement.prototype, 'offsetParent', 'get').mockImplementation(function (this: HTMLElement) {
    return this.parentElement;
  });
  return () => vi.restoreAllMocks();
});

const PAGES = ['Usual care or not', 'Home care', 'Usual care, and usual care', 'The end'];
const BLOCKS = PAGES.map((text, at) => ({
  id: `b${at}`,
  pageNumber: at + 1,
  blockIndex: at,
  text,
  blockType: 'paragraph' as const,
}));

async function mount(mode: 'canvas' | 'reader') {
  const store = createViewerStore({mode});
  const {actions} = store.getState();
  if (mode === 'canvas') {
    const engine = createMockEngine({numPages: PAGES.length, text: PAGES});
    actions.setDocument(await engine.load({kind: 'url', url: 'mock.pdf'}));
    actions.setPageSize(1, {width: 612, height: 792});
    actions.setLoadStatus('ready');
  }
  render(
    <TooltipProvider>
      <button type="button">Outside</button>
      <PrumoPdfViewer source={null} store={store} readerBlocks={BLOCKS} />
    </TooltipProvider>,
  );
  const outside = screen.getByRole('button', {name: 'Outside'});
  outside.focus();
  return {store, outside, ask: (query: string) => act(() => store.getState().actions.openSearch(query))};
}

const bar = () => screen.queryByTestId('pdf-search-bar');
const field = () => screen.getByLabelText('Search query');
const says = (text: string) => waitFor(() => expect(bar()).toHaveTextContent(text));
const press = (name: string) => fireEvent.click(screen.getByRole('button', {name}));

describe.each(['canvas', 'reader'] as const)('openSearch, %s', (mode) => {
  it('opens the bar with the word and leaves the focus alone, also after next and previous', async () => {
    const {ask, outside} = await mount(mode);
    expect(bar()).toBeNull();
    ask('usual care');
    expect(field()).toHaveValue('usual care');
    expect(outside).toHaveFocus();
    await says('1 / 3');
    press('Next match');
    await says('2 / 3');
    press('Previous match');
    await says('1 / 3');
    expect(field()).not.toHaveFocus();
  });

  it('goes back to the first place for the same word, and takes another word', async () => {
    const {ask} = await mount(mode);
    ask('usual care');
    await says('1 / 3');
    press('Next match');
    press('Next match');
    await says('3 / 3');
    ask('usual care');
    await says('1 / 3');
    ask('home');
    expect(field()).toHaveValue('home');
    await says('1 / 1');
  });

  it('opens again after it was closed', async () => {
    const {ask} = await mount(mode);
    ask('usual care');
    await says('1 / 3');
    press('Close search');
    expect(bar()).toBeNull();
    ask('usual care');
    await says('1 / 3');
  });

  it('gives the field the caret on ⌘F and on the button of the toolbar, whoever opened the bar', async () => {
    const {ask, outside} = await mount(mode);
    ask('usual care');
    await says('1 / 3');
    fireEvent.keyDown(window, {key: 'f', metaKey: true});
    expect(field()).toHaveFocus();
    // Now the bar is the person's own: next leaves the caret in it.
    press('Next match');
    expect(field()).toHaveFocus();

    outside.focus();
    ask('usual care');
    expect(outside).toHaveFocus();
    press('Search in document');
    expect(field()).toHaveFocus();
    press('Search in document');
    expect(bar()).toBeNull();
    press('Search in document');
    expect(field()).toHaveFocus();
  });
});

describe('openSearch in the PDF', () => {
  it('goes to the page of the first place, which typing a word does not', async () => {
    const {store, ask} = await mount('canvas');
    ask('end');
    await says('1 / 1');
    expect(store.getState().currentPage).toBe(4);

    act(() => store.getState().actions.goToPage(1));
    fireEvent.keyDown(window, {key: 'f', metaKey: true});
    await userEvent.clear(field());
    await userEvent.type(field(), 'home');
    await says('1 / 1');
    expect(store.getState().currentPage).toBe(1);
  });

  it('serves a word asked for before the PDF is there', async () => {
    const store = createViewerStore();
    store.getState().actions.openSearch('home');
    render(
      <TooltipProvider>
        <PrumoPdfViewer source={null} store={store} />
      </TooltipProvider>,
    );
    expect(field()).toHaveValue('home');
    const engine = createMockEngine({numPages: PAGES.length, text: PAGES});
    const document = await engine.load({kind: 'url', url: 'mock.pdf'});
    act(() => store.getState().actions.setDocument(document));
    await says('1 / 1');
    expect(store.getState().currentPage).toBe(2);
  });

  it('is served once: a mode switch does not open a closed bar', async () => {
    const {store, ask} = await mount('canvas');
    ask('home');
    await says('1 / 1');
    press('Close search');
    act(() => store.getState().actions.setMode('reader'));
    expect(bar()).toBeNull();
  });
});
