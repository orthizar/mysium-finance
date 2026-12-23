/**
 * A minimal text-layer PDF drawn from positioned words, for the generator, `anonymise --pdf` and
 * tests. Courier, so a word's width is exactly its length x 0.6 x size and columns right-align.
 * No metadata, no compression, no timestamps: the same words give the same bytes.
 */
import type { PdfText } from "./pdf";

export const CHAR_WIDTH = 0.6;

/** WinAnsi (the font's encoding) as PDF string escapes; anything it cannot hold becomes "?". */
const PUNCT: Record<string, number> = { "’": 0x92, "‘": 0x91, "–": 0x96, "—": 0x97, "€": 0x80, "“": 0x93, "”": 0x94 };
const escape = (s: string) =>
  [...s]
    .map((c) => {
      const n = PUNCT[c] ?? c.codePointAt(0)!;
      if (c === "\\" || c === "(" || c === ")") return `\\${c}`;
      if (n >= 32 && n < 127) return c;
      return n > 127 && n < 256 ? `\\${n.toString(8).padStart(3, "0")}` : "?";
    })
    .join("");

export function drawPdf({ pages, words }: PdfText): Uint8Array {
  const kids = pages.map((_, i) => `${4 + i * 2} 0 R`).join(" ");
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>",
  ];
  pages.forEach((p, i) => {
    const content = words
      .filter((w) => w.page === i + 1)
      .map((w) => `BT /F1 ${+(w.y1 - w.y0).toFixed(2)} Tf ${+w.x0.toFixed(2)} ${+(p.height - w.y1).toFixed(2)} Td (${escape(w.text)}) Tj ET`)
      .join("\n");
    objs.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${p.width} ${p.height}] /Contents ${5 + i * 2} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`,
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    );
  });
  // Every character is ASCII after escaping, so string offsets are byte offsets.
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
