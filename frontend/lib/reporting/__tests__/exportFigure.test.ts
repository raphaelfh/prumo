import {afterEach, describe, expect, it, vi} from 'vitest';

import {rasterizePng, serializeSvg, svgBlob} from '@/lib/reporting/exportFigure';

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" class="h-auto max-w-full" viewBox="0 0 100 50" width="100" height="50"><title>t</title><rect width="100" height="50" fill="#FFFFFF"/><text x="1" y="10" font-family="Arial, Helvetica, sans-serif">Records screened</text></svg>`;

function svgElement(): SVGSVGElement {
  const doc = new DOMParser().parseFromString(SVG, 'image/svg+xml');
  return doc.documentElement as unknown as SVGSVGElement;
}

describe('serializeSvg', () => {
  it('round-trips: the output parses back to the same text and shapes', () => {
    const text = serializeSvg(svgElement());
    const back = new DOMParser().parseFromString(text, 'image/svg+xml');
    expect(back.querySelector('parsererror')).toBeNull();
    expect(back.querySelector('text')?.textContent).toBe('Records screened');
    expect(back.querySelectorAll('rect')).toHaveLength(1);
    expect(back.documentElement.getAttribute('xmlns')).toBe('http://www.w3.org/2000/svg');
    expect(back.documentElement.getAttribute('viewBox')).toBe('0 0 100 50');
  });

  it('declares an XML header so editors open the file', () => {
    expect(serializeSvg(svgElement()).startsWith('<?xml')).toBe(true);
  });

  it('is self-contained: no page classes, no external reference, no web font', () => {
    const text = serializeSvg(svgElement());
    expect(text).not.toMatch(/\sclass=/);
    expect(text.split('http://www.w3.org/2000/svg').join('')).not.toContain('http');
    expect(text).not.toMatch(/@import|@font-face|<style|url\(["']?https?:/);
  });

  it('appends a wrapped footnote below the figure and grows the canvas to hold it', () => {
    const note = 'The plot shows only the first reports in scope; export the assessment to get every report.';
    const back = new DOMParser().parseFromString(serializeSvg(svgElement(), note), 'image/svg+xml');
    const lines = [...back.querySelectorAll('text[data-role="note"]')].map((n) => n.textContent);
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.join(' ')).toBe(note);
    const root = back.documentElement;
    const height = Number(root.getAttribute('height'));
    expect(height).toBeGreaterThan(50);
    expect(root.getAttribute('viewBox')).toBe(`0 0 100 ${height}`);
    for (const n of back.querySelectorAll('text[data-role="note"]')) expect(Number(n.getAttribute('y'))).toBeGreaterThan(50);
    expect(back.querySelectorAll('rect')).toHaveLength(2);
  });

  it('without a note the figure is untouched', () => {
    const back = new DOMParser().parseFromString(serializeSvg(svgElement()), 'image/svg+xml');
    expect(back.querySelector('text[data-role="note"]')).toBeNull();
    expect(back.documentElement.getAttribute('height')).toBe('50');
  });

  it('does not touch the live element', () => {
    const el = svgElement();
    serializeSvg(el);
    expect(el.getAttribute('class')).toBe('h-auto max-w-full');
  });
});

describe('svgBlob', () => {
  it('is typed image/svg+xml', () => {
    expect(svgBlob(SVG).type).toContain('image/svg+xml');
  });
});

describe('rasterizePng', () => {
  const realImage = globalThis.Image;
  afterEach(() => {
    globalThis.Image = realImage;
    vi.restoreAllMocks();
  });

  function stubImage(outcome: 'load' | 'error') {
    globalThis.Image = class {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_: string) {
        queueMicrotask(() => (outcome === 'load' ? this.onload?.() : this.onerror?.()));
      }
    } as unknown as typeof Image;
    URL.createObjectURL = vi.fn(() => 'blob:x');
    URL.revokeObjectURL = vi.fn();
  }

  it('draws the svg at 2x on a white canvas and resolves a PNG blob', async () => {
    const drawImage = vi.fn();
    const fillRect = vi.fn();
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => ({drawImage, fillStyle: '', fillRect}),
      toBlob: (cb: (b: Blob | null) => void) => cb(new Blob(['png'], {type: 'image/png'})),
    };
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string) =>
      tag === 'canvas'
        ? (canvas as unknown as HTMLCanvasElement)
        : Document.prototype.createElement.call(document, tag)) as typeof document.createElement);
    stubImage('load');

    const blob = await rasterizePng(serializeSvg(svgElement()), 100, 50);

    expect(blob.type).toBe('image/png');
    expect(canvas.width).toBe(200);
    expect(canvas.height).toBe(100);
    expect(fillRect).toHaveBeenCalledWith(0, 0, 200, 100);
    expect(drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 200, 100);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:x');
  });

  it('rejects when the image fails to load and still releases the object URL', async () => {
    stubImage('error');
    await expect(rasterizePng(SVG, 100, 50)).rejects.toThrow();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:x');
  });

  it('rejects when the canvas cannot encode a PNG', async () => {
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => ({drawImage: vi.fn(), fillStyle: '', fillRect: vi.fn()}),
      toBlob: (cb: (b: Blob | null) => void) => cb(null),
    };
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string) =>
      tag === 'canvas'
        ? (canvas as unknown as HTMLCanvasElement)
        : Document.prototype.createElement.call(document, tag)) as typeof document.createElement);
    stubImage('load');
    await expect(rasterizePng(SVG, 100, 50)).rejects.toThrow();
  });
});
