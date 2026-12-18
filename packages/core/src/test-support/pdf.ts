/** One piece of text on a page; `y` is the baseline measured from the top, like the words parsers see. */
export interface PdfItem {
  x: number;
  y: number;
  text: string;
  size?: number;
}

/**
 * A minimal one-page text-layer PDF (Helvetica, A4) for tests, so a synthetic document goes
 * through the same pdf.js extraction as a real one. Test use only: no escaping beyond ( ) \.
 */
export function textPdf(items: PdfItem[], width = 595, height = 842): Uint8Array {
  const esc = (s: string) => s.replace(/[\\()]/g, (c) => `\\${c}`);
  const content = items
    .map((i) => `BT /F1 ${i.size ?? 10} Tf ${i.x} ${height - i.y} Td (${esc(i.text)}) Tj ET`)
    .join("\n");
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>`,
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, n) => {
    offsets.push(out.length);
    out += `${n + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

/** Helvetica digits are 0.556 em wide: the x that right-aligns `text` at `right`. */
export const rightAt = (right: number, text: string, size = 10) => right - text.length * 0.556 * size;
