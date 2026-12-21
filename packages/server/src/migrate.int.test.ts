import { migrate } from "@finance/core";
import { readdirSync } from "node:fs";
import { expect, test } from "bun:test";
import { feeKey } from "./fee-key";
import { freshDb, integration } from "./int-support";

const DIR = new URL("../../core/src/db/migrations/", import.meta.url);
const files = readdirSync(DIR).filter((f) => f.endsWith(".sql")).sort();

// Synthetic data only.
integration(
  "migrations",
  (db) => {
    test("001 to 006 apply cleanly on an empty database, and a second run applies nothing", async () => {
      const { sql } = db();
      expect(files.slice(0, 6)).toEqual(["001_init.sql", "002_investments.sql", "003_categories.sql", "004_ingest_tokens.sql", "005_parser_version_hash.sql", "006_fees.sql"]);
      const names = async () => (await sql`select name from schema_migrations order by name`).map((r) => r.name);
      expect(await names()).toEqual(files);
      const before = await sql`select name, applied_at from schema_migrations order by name`;
      await migrate(sql);
      await migrate(sql);
      expect(await sql`select name, applied_at from schema_migrations order by name`).toEqual(before);
      const tables = (await sql`select table_name from information_schema.tables where table_schema = 'public'`).map((r) => r.table_name);
      for (const t of ["files", "parses", "accounts", "statements", "transactions", "trades", "holdings", "categories", "rules", "settings", "reimbursements", "ingest_tokens", "fees", "jobs"]) expect(tables).toContain(t);
    });

    test("two runners starting together apply each migration once (advisory lock)", async () => {
      const fresh = await freshDb({ migrate: false });
      try {
        await Promise.all([migrate(fresh.sql), migrate(fresh.sql), migrate(fresh.sql)]);
        const [{ n }] = await fresh.sql`select count(*)::int as n from schema_migrations`;
        expect(n).toBe(files.length);
      } finally {
        await fresh.drop();
      }
    });

    test("011 renames parses.parser to the parser id, as the owner bound by forced row-level security", async () => {
      const fresh = await freshDb();
      const { sql, owner } = fresh;
      try {
        const [h] = await sql`insert into households (name) values ('muster') returning id`;
        const kinds = ["rep", "kk", "kk_interest", "dep", "tax", "cre", "lohnausweis", "camt053", "csv:Example Bank", "receipt"];
        for (const [i, kind] of kinds.entries()) {
          const [f] = await sql`insert into files (household_id, owner, sha256, name, mime, size, kind) values (${h!.id}, 'muster', ${"m" + i}, 'x.pdf', 'application/pdf', 1, 'unknown') returning id`;
          await sql`insert into parses (household_id, file_id, parser, parser_version, status) values (${h!.id}, ${f!.id}, ${kind}, 'v', 'ok')`;
        }
        await sql`delete from schema_migrations where name = '011_parser_ids.sql'`;
        await migrate(owner);
        const got = (await sql`select p.parser from parses p join files f on f.id = p.file_id order by f.sha256`).map((r) => r.parser);
        expect(got).toEqual(["postfinance.rep", "postfinance.kk", "postfinance.kk_interest", "postfinance.dep", "postfinance.tax", "postfinance.cre", "ch.lohnausweis", "camt053", "csv:Example Bank", "receipt"]);
        const [rls] = await sql`select relrowsecurity, relforcerowsecurity from pg_class where oid = 'parses'::regclass`;
        expect(rls).toMatchObject({ relrowsecurity: true, relforcerowsecurity: true });
      } finally {
        await fresh.drop();
      }
    });

    test("006 backfills the fee ledger from reconciled trades only, with the keys the parse job uses", async () => {
      const fresh = await freshDb({ migrate: false });
      const { sql } = fresh;
      try {
        // A database as it was before 006: apply 001 to 005 by hand and record them.
        await sql`create table schema_migrations (name text primary key, applied_at timestamptz not null default now())`;
        for (const f of files.filter((f) => f < "006")) {
          await sql.unsafe(await Bun.file(new URL(f, DIR)).text());
          await sql`insert into schema_migrations (name) values (${f})`;
        }
        const file = async (sha: string, owner = "owner-a") => (await sql`insert into files (owner, sha256, name, mime, size, kind) values (${owner}, ${sha}, ${sha + ".pdf"}, 'application/pdf', 1, 'dep') returning id`)[0]!.id as string;
        const parse = (id: string, status: string, current = true) => sql`insert into parses (file_id, parser, parser_version, status, current) values (${id}, 'dep', '1', ${status}, ${current})`;
        const trade = (id: string, kind: string, key: string, gross: number, commission: number, owner = "owner-a") =>
          sql`insert into trades (owner, file_id, kind, trade_date, isin, gross, commission, total, dedupe_key) values (${owner}, ${id}, ${kind}, '2025-03-14', ${kind === "fee" ? null : "CH0000000001"}, ${gross}, ${commission}, ${-gross}, ${key})`;
        const good = await file("a1");
        await parse(good, "ok");
        await trade(good, "buy", "buy|2025-03-14|CH0000000001|10|-100150", 100000, 150);
        await trade(good, "reinvest", "reinvest|2025-03-15|CH0000000001|1|-5000", 5000, 0); // no commission: no fee
        await trade(good, "fee", "fee|2025-03-31|||-2000", 2000, 0);
        const review = await file("a2");
        await parse(review, "review");
        await trade(review, "buy", "buy|2025-04-14|CH0000000001|10|-100150", 100000, 150);
        const stale = await file("a3");
        await parse(stale, "ok", false);
        await trade(stale, "buy", "buy|2025-05-14|CH0000000001|10|-100150", 100000, 150);
        const other = await file("b1", "owner-b");
        await parse(other, "ok");
        await trade(other, "buy", "buy|2025-03-14|CH0000000001|10|-100150", 100000, 150, "owner-b");

        await migrate(sql);
        await migrate(sql); // the backfill is idempotent

        const rows = await sql`select owner, kind, fee_date::text as date, isin, account, amount::text as amount, dedupe_key from fees order by owner, kind`;
        expect([...rows]).toEqual([
          { owner: "owner-a", kind: "commission", date: "2025-03-14", isin: "CH0000000001", account: null, amount: "150", dedupe_key: feeKey("buy|2025-03-14|CH0000000001|10|-100150", undefined, "commission", 0) },
          { owner: "owner-a", kind: "custody", date: "2025-03-14", isin: null, account: null, amount: "2000", dedupe_key: feeKey("fee|2025-03-31|||-2000", undefined, "custody", 0) },
          { owner: "owner-b", kind: "commission", date: "2025-03-14", isin: "CH0000000001", account: null, amount: "150", dedupe_key: feeKey("buy|2025-03-14|CH0000000001|10|-100150", undefined, "commission", 0) },
        ]);
      } finally {
        await fresh.drop();
      }
    });
  },
  { migrate: true },
);
