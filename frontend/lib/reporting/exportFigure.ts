/**
 * SVG serialization and PNG rasterization for report figures. No dependency:
 * the PNG is the exported SVG drawn through an `Image` onto a 2x canvas, so both
 * formats come from one source. The figure carries attributes only (fixed
 * colors, a system font stack), so the file needs no stylesheet and fetches nothing.
 */

const XMLNS = 'http://www.w3.org/2000/svg';

const NOTE_SIZE = 11;
const NOTE_LINE = 15;
/** Average glyph width in em: wraps without measuring text, which an exported file cannot do. */
const NOTE_GLYPH = 0.56;

function wrapNote(note: string, width: number): string[] {
  const perLine = Math.max(20, Math.floor((width - 16) / (NOTE_SIZE * NOTE_GLYPH)));
  const lines: string[] = [];
  let line = '';
  for (const word of note.split(/\s+/).filter(Boolean)) {
    if (line && line.length + 1 + word.length > perLine) {
      lines.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  return line ? [...lines, line] : lines;
}

/** A footnote strip under the figure: the file must say what the screen says. */
function appendNote(clone: SVGSVGElement, note: string): void {
  const box = (clone.getAttribute('viewBox') ?? '').split(/\s+/).map(Number);
  const width = box[2] || Number(clone.getAttribute('width'));
  const height = box[3] || Number(clone.getAttribute('height'));
  if (!width || !height) return;
  const lines = wrapNote(note, width);
  const strip = lines.length * NOTE_LINE + 12;
  const total = height + strip;
  clone.setAttribute('viewBox', `${box[0] || 0} ${box[1] || 0} ${width} ${total}`);
  clone.setAttribute('height', String(total));
  const rect = clone.ownerDocument.createElementNS(XMLNS, 'rect');
  rect.setAttribute('x', String(box[0] || 0));
  rect.setAttribute('y', String((box[1] || 0) + height));
  rect.setAttribute('width', String(width));
  rect.setAttribute('height', String(strip));
  rect.setAttribute('fill', '#FFFFFF');
  clone.appendChild(rect);
  lines.forEach((text, i) => {
    const el = clone.ownerDocument.createElementNS(XMLNS, 'text');
    el.setAttribute('data-role', 'note');
    el.setAttribute('x', String((box[0] || 0) + 8));
    el.setAttribute('y', String((box[1] || 0) + height + 6 + NOTE_LINE * (i + 1) - 4));
    el.setAttribute('font-size', String(NOTE_SIZE));
    el.setAttribute('fill', '#475569');
    el.textContent = text;
    clone.appendChild(el);
  });
}

export function serializeSvg(svg: SVGSVGElement, note?: string): string {
  const clone = svg.cloneNode(true) as SVGSVGElement;
  clone.setAttribute('xmlns', XMLNS);
  // Page classes mean nothing outside the page, and nothing here depends on them.
  clone.removeAttribute('class');
  if (note) appendNote(clone, note);
  const body = new XMLSerializer().serializeToString(clone);
  return `<?xml version="1.0" encoding="UTF-8"?>\n${body}`;
}

export function svgBlob(text: string): Blob {
  return new Blob([text], {type: 'image/svg+xml;charset=utf-8'});
}

export function rasterizePng(svgText: string, width: number, height: number, scale = 2): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(svgBlob(svgText));
    const image = new Image();
    image.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = width * scale;
      canvas.height = height * scale;
      const ctx = canvas.getContext('2d');
      URL.revokeObjectURL(url);
      if (!ctx) {
        reject(new Error('Canvas is not available'));
        return;
      }
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('PNG encoding failed'))), 'image/png');
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('The figure could not be rendered'));
    };
    image.src = url;
  });
}
