/**
 * SVG serialization and PNG rasterization for report figures. No dependency:
 * the PNG is the exported SVG drawn through an `Image` onto a 2x canvas, so both
 * formats come from one source. The figure carries attributes only (fixed
 * colors, a system font stack), so the file needs no stylesheet and fetches nothing.
 */

const XMLNS = 'http://www.w3.org/2000/svg';

export function serializeSvg(svg: SVGSVGElement): string {
  const clone = svg.cloneNode(true) as SVGSVGElement;
  clone.setAttribute('xmlns', XMLNS);
  // Page classes mean nothing outside the page, and nothing here depends on them.
  clone.removeAttribute('class');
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
