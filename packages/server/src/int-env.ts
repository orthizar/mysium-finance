// Imported by the integration test support: files go to a temporary directory, never /data/files.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.FINANCE_FILES_DIR ||= mkdtempSync(join(tmpdir(), "finance-int-"));
