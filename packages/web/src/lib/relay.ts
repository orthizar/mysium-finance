/**
 * The headers of a backend answer passed on by the generic proxy. Only JSON is a document this
 * origin may render; anything else (a stored upload, say) is a sandboxed download.
 */
export function relayHeaders(from: Headers): Record<string, string> {
  const type = from.get("content-type") ?? "application/json";
  const headers: Record<string, string> = { "content-type": type, "x-content-type-options": "nosniff" };
  if (type.split(";")[0]!.trim().toLowerCase() !== "application/json") {
    headers["content-disposition"] = from.get("content-disposition") ?? "attachment";
    headers["content-security-policy"] = "sandbox";
  }
  return headers;
}
