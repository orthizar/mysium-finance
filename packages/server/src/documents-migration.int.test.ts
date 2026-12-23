import { migrate } from "@finance/core";
import { expect, test } from "bun:test";
import { DATABASE_URL, freshDb, migrateBefore, SKIP_REASON } from "./int-support";

/** 012 backfills rows that row-level security would hide from the migrating owner. Synthetic data only. */
const run = DATABASE_URL || process.env.REQUIRE_DATABASE ? test : test.skip;

run(`012_documents backfills state and doc_type, and queues images${DATABASE_URL ? "" : `. ${SKIP_REASON}`}`, async () => {
  const db = await freshDb({ migrate: false });
  try {
    await migrateBefore(db.owner, "012");
    const { sql } = db;
    const [h] = await sql`insert into households (name) values ('MUSTER') returning id`;
    const add = async (name: string, mime: string, kind: string, status: string | null) => {
      const [f] = await sql`insert into files (household_id, sha256, name, mime, size, kind) values (${h!.id}, ${name}, ${name}, ${mime}, 1, ${kind}) returning id`;
      if (status) await sql`insert into parses (file_id, household_id, parser, parser_version, status) values (${f!.id}, ${h!.id}, 'p', 'v', ${status})`;
    };
    await add("a.pdf", "application/pdf", "rep", "ok");
    await add("b.pdf", "application/pdf", "unknown", "review");
    await add("c.png", "image/png", "receipt", "review");
    await add("d.png", "image/png", "receipt", null);
    await migrate(db.owner);
    const rows = await sql`select name, state, doc_type, source from files order by name`;
    expect(rows.map((r) => `${r.name} ${r.state} ${r.doc_type} ${r.source}`)).toEqual([
      "a.pdf parsed postfinance.rep web",
      "b.pdf review null web",
      "c.png unrecognised null web",
      "d.png queued null web",
    ]);
    expect((await sql`select count(*)::int as n from jobs where kind = 'parse' and household_id = ${h!.id}`)[0]!.n).toBe(2);
    const forced = await sql`select relname from pg_class where relname in ('files', 'parses') and relforcerowsecurity`;
    expect(forced).toHaveLength(2);
  } finally {
    await db.drop();
  }
}, 60_000);
