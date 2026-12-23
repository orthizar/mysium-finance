/** Run by attachments.ts: prints the tax statement attached to the PDF in argv, or null, as JSON. */
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { fromAttachments } from "./parsers/ch/ech0196/source";

/** Attachments of a PDF that are looked at. */
const MAX_ATTACHMENTS = 20;

const task = getDocument({ data: new Uint8Array(await Bun.file(process.argv[2]!).arrayBuffer()), useSystemFonts: false, verbosity: 0 });
const doc = await task.promise;
const files: Uint8Array[] = [];
for (const [id, meta] of [...((await doc.getAttachments()) ?? [])].slice(0, MAX_ATTACHMENTS)) {
  const content = meta.content ?? (await doc.getAttachmentContent(id));
  if (content) files.push(content);
}
await Bun.write(Bun.stdout, JSON.stringify(fromAttachments(files) ?? null));
await task.destroy();
