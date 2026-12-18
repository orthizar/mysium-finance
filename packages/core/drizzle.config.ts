import { defineConfig } from "drizzle-kit";

// Used by scripts/db-generate.ts, which points DRIZZLE_OUT at a temp dir. `dbCredentials` is
// only read by commands that connect to a database (pull, push, studio).
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema.ts",
  out: process.env.DRIZZLE_OUT ?? "./.drizzle",
  dbCredentials: { url: process.env.DATABASE_URL ?? "" },
});
