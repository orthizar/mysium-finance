// Development only: receives what a Shortcuts automation sends and appends it to a local file.
// Not part of the app. The log holds private data: it is git-ignored, never share it unredacted.
// Usage: LOGGER_TOKEN=<random> bun scripts/notification-logger.ts   (see docs/notification-capture.md)
import { appendFileSync } from "node:fs";

const token = process.env.LOGGER_TOKEN ?? "";
if (token.length < 16) throw new Error("set LOGGER_TOKEN to at least 16 random characters");
const file = process.env.LOGGER_FILE ?? "notification-log.jsonl";

const server = Bun.serve({
  port: Number(process.env.PORT ?? 8787),
  maxRequestBodySize: 16 * 1024,
  async fetch(req) {
    if (req.method !== "POST" || req.headers.get("authorization") !== `Bearer ${token}`) return new Response("not found", { status: 404 });
    const line = { receivedAt: new Date().toISOString(), contentType: req.headers.get("content-type"), body: await req.text() };
    appendFileSync(file, `${JSON.stringify(line)}\n`, { mode: 0o600 });
    console.log(`logged ${line.body.length} characters to ${file}`);
    return new Response("ok");
  },
});
console.log(`listening on port ${server.port}`);
