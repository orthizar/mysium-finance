/** Types the browser may render inline: the PDF viewer and the receipt image. */
const INLINE = new Set(["application/pdf", "image/jpeg", "image/png", "image/heic", "image/webp"]);

/**
 * Headers for serving a stored upload. Anything that is not a PDF or a raster image (camt.053
 * XML, say) is a download in a sandbox: XML opened inline can run script via XSLT or XHTML.
 */
export function rawHeaders(mime: string, name: string): Record<string, string> {
  const h: Record<string, string> = { "content-type": mime, "x-content-type-options": "nosniff", "cache-control": "private, max-age=31536000, immutable" };
  if (!INLINE.has(mime)) {
    // RFC 5987: percent-encode everything outside attr-char, which excludes ' ( ) *.
    const enc = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
    h["content-disposition"] = `attachment; filename*=UTF-8''${enc}`;
    h["content-security-policy"] = "sandbox";
  }
  return h;
}
