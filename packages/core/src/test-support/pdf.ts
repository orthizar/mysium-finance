/** One piece of text on a page; `y` is the baseline measured from the top, like the words parsers see. */
export interface PdfItem {
  x: number;
  y: number;
  text: string;
  size?: number;
}

/** A filled black rectangle; `y` is its top edge, from the top of the page. */
export interface PdfRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PdfPage {
  items?: PdfItem[];
  rects?: PdfRect[];
  width?: number;
  height?: number;
}

/**
 * A minimal PDF (Helvetica, A4) for tests, so a synthetic document goes through the same pdf.js
 * extraction and poppler rendering as a real one. Text is ASCII; attachment bytes are latin1. Test use only: no
 * escaping beyond ( ) \.
 */
export function pdfDoc(pages: PdfPage[], attachments: { name: string; content: string; filter?: string }[] = []): Uint8Array {
  const esc = (s: string) => s.replace(/[\\()]/g, (c) => `\\${c}`);
  const stream = (body: string, dict = "") => `<< /Length ${body.length} ${dict}>>\nstream\n${body}\nendstream`;
  const objs = ["", "", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  const add = (body: string) => objs.push(body);
  const kids = pages.map(({ items = [], rects = [], width = 595, height = 842 }) => {
    const content = [
      ...items.map((i) => `BT /F1 ${i.size ?? 10} Tf ${i.x} ${height - i.y} Td (${esc(i.text)}) Tj ET`),
      ...rects.map((r) => `${r.x} ${height - r.y - r.h} ${r.w} ${r.h} re f`),
    ].join("\n");
    const c = add(stream(content));
    return add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Contents ${c} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`);
  });
  const files = attachments.map((a) => {
    const data = add(stream(a.content, `/Type /EmbeddedFile ${a.filter ? `/Filter /${a.filter} ` : ""}`));
    return `(${esc(a.name)}) ${add(`<< /Type /Filespec /F (${esc(a.name)}) /EF << /F ${data} 0 R >> >>`)} 0 R`;
  });
  objs[0] = `<< /Type /Catalog /Pages 2 0 R ${files.length ? `/Names << /EmbeddedFiles << /Names [${files.join(" ")}] >> >> ` : ""}>>`;
  objs[1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${kids.length} >>`;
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
  return Uint8Array.from(Buffer.from(out, "latin1"));
}

/** A one-page text-layer PDF. */
export const textPdf = (items: PdfItem[], width = 595, height = 842) => pdfDoc([{ items, width, height }]);

/** Helvetica digits are 0.556 em wide: the x that right-aligns `text` at `right`. */
export const rightAt = (right: number, text: string, size = 10) => right - text.length * 0.556 * size;
