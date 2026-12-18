import { describe, expect, test } from "bun:test";
import { sql as dsql } from "drizzle-orm";
import { connect, db, migrate } from "./index";
import { accounts, households } from "./schema";

const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
if (!url) console.warn("SKIPPED client.int.test.ts: DATABASE_URL is not set");

run("db() over the shared pool", () => {
  test("a Drizzle query and a raw query see the same data, and raw result types are unchanged", async () => {
    const admin = connect(url);
    const name = `drizzle_client_${Date.now()}`;
    await admin.unsafe(`create database ${name}`);
    const u = new URL(url!);
    u.pathname = `/${name}`;
    const sql = connect(u.toString());
    try {
      await migrate(sql);
      const d = db(sql);
      const [h] = await d.insert(households).values({ name: "MUSTER ANNA" }).returning({ id: households.id });
      await d.insert(accounts).values({ householdId: h!.id, kind: "account", number: "CH0000000000000000000" });
      const viaDrizzle = await d.select().from(accounts);
      const viaRaw = await sql`select number from accounts`;
      expect(viaDrizzle.map((r) => r.number)).toEqual(viaRaw.map((r) => r.number as string));
      // Wrapping the pool did not change how raw queries parse values.
      const [r] = await sql`select now() as t, 12345678901::bigint as b`;
      expect(r!.t).toBeInstanceOf(Date);
      expect(typeof r!.b).toBe("string");
      // A Drizzle transaction and a raw statement both work on the one pool.
      const rows = await d.transaction(async (tx) => tx.execute(dsql`select 1 as one`));
      expect((rows as unknown as { one: number }[])[0]!.one).toBe(1);
    } finally {
      await sql.end();
      await admin.unsafe(`drop database ${name} with (force)`);
      await admin.end();
    }
  });
});
