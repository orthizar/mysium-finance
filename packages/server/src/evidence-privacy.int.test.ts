import { type ParsedDoc, type Sql } from "@finance/core";
import { expect, test } from "bun:test";
import { Hono } from "hono";

import type { Env } from "./identity";
import { addFile, asOwner, integration, ownerMiddleware, parseFile } from "./int-support";
import { accountRoutes } from "./routes/accounts";
import { householdRoutes } from "./routes/household";
import { ACCOUNT_REGISTERED } from "./statements";

// Evidence that names a private account is as private as the account. Synthetic data only.
const IBAN = "CH9300762011623852957";
/** A depot number as printed beside that IBAN, which contains it. */
const NUMBER = "1162385";
const words = { pages: [{ width: 595, height: 842 }], words: [{ page: 1, text: "Saldo", x0: 60, y0: 90, x1: 110, y1: 100 }] };
const extract = async () => ({ pdf: words, ocr: false });

const evidence = (account: string, date: string) =>
  ({
    kind: "evidence",
    doc: "sq_portfolio",
    date,
    account,
    fields: {},
    trades: [{ kind: "distribution", date, isin: "CH0000000001", units: 1, gross: 100, commission: 0, tax: 0, total: 100 }],
    holdings: [{ date, isin: "CH0000000001", name: "Muster Fonds", currency: "CHF", units: 1, price: 1, value: 100 }],
    boxes: [],
    checks: [{ name: "totals", ok: true, expected: 1, actual: 1 }],
    reconciled: true,
    txns: [],
  }) as unknown as ParsedDoc;

integration("evidence of a private account", (db) => {
  let n = 0;
  /** A household with an admin and a member, and the account under test. */
  async function home(sql: Sql, privateAccount: boolean) {
    const [ann, bea] = [`ev-ann-${n}`, `ev-bea-${n++}`];
    const app = new Hono<Env>();
    app.use("*", ownerMiddleware(sql));
    app.route("/v1", householdRoutes());
    app.route("/v1", accountRoutes());
    const call = async (method: string, path: string, body: unknown) => (await app.request(`/v1${path}`, { method, headers: { "x-owner": ann, "content-type": "application/json" }, body: JSON.stringify(body) })).status;
    const a = await asOwner(sql, ann);
    await asOwner(sql, bea);
    expect(await call("POST", "/household/members", { username: bea })).toBe(201);
    const b = await asOwner(sql, bea);
    const [account] = await sql`insert into accounts (household_id, kind, number, private_to) values (${a.householdId}, 'account', ${IBAN}, ${privateAccount ? a.userId : null}) returning id`;
    const upload = async (who: string, userId: string, named: string, date: string, sharing: string | null = null) => {
      const id = await addFile(sql, who, "doc.pdf", "sq_portfolio", "application/pdf", `${who}-${named}-${date}`);
      await sql`update files set uploaded_by = ${userId}, sharing = ${sharing} where id = ${id}`;
      await parseFile(sql, id, extract, () => evidence(named, date));
      return id;
    };
    const privacy = async (id: string) => {
      const [f] = await sql`select private_to from files where id = ${id}`;
      const rows = await sql`select private_to from holdings where file_id = ${id} union all select private_to from trades where file_id = ${id}`;
      return [f!.private_to, ...rows.map((r) => r.private_to)];
    };
    return { ann: a.userId, bea: b.userId, names: { ann, bea }, account: account!.id as string, call, upload, privacy };
  }

  test("its owner's document, holdings and dividends are private, by IBAN or by the number inside it", async () => {
    const h = await home(db().sql, true);
    const byIban = await h.upload(h.names.ann, h.ann, IBAN, "2025-01-31");
    const byNumber = await h.upload(h.names.ann, h.ann, NUMBER, "2025-02-28");
    expect(await h.privacy(byIban)).toEqual([h.ann, h.ann, h.ann]);
    expect(await h.privacy(byNumber)).toEqual([h.ann, h.ann, h.ann]);
  });

  test("another member's document of it stores nothing and says the account is taken", async () => {
    const h = await home(db().sql, true);
    const id = await h.upload(h.names.bea, h.bea, NUMBER, "2025-03-31");
    expect(await h.privacy(id)).toEqual([null]);
    const [p] = await db().sql`select status, checks from parses where file_id = ${id} and current`;
    expect([p!.status, p!.checks.map((c: any) => c.name).includes(ACCOUNT_REGISTERED)]).toEqual(["review", true]);
  });

  test("following the account ends the upload's default, and leaves a user's choice for the file", async () => {
    const h = await home(db().sql, true);
    const file = async (id: string) => (await db().sql`select private_to, sharing from files where id = ${id}`)[0]!;
    const fresh = await h.upload(h.names.ann, h.ann, NUMBER, "2025-05-31", "pending");
    expect(await file(fresh)).toEqual({ private_to: h.ann, sharing: null });
    // Shared with the switch: the file stays shared, what was read from it is the account's.
    const chosen = await h.upload(h.names.ann, h.ann, NUMBER, "2025-06-30", "chosen");
    expect(await file(chosen)).toEqual({ private_to: null, sharing: "chosen" });
    expect(await h.privacy(chosen)).toEqual([null, h.ann, h.ann]);
  });

  test("moving the account's privacy clears the upload default on the evidence file", async () => {
    const h = await home(db().sql, false);
    const id = await h.upload(h.names.ann, h.ann, NUMBER, "2025-07-31", "pending");
    const sharing = async () => (await db().sql`select sharing from files where id = ${id}`)[0]!.sharing;
    expect(await sharing()).toBe("auto");
    expect(await h.call("PATCH", `/accounts/${h.account}/privacy`, { private: true })).toBe(200);
    expect(await sharing()).toBeNull();
  });

  test("making the account private and shared again takes the evidence along", async () => {
    const h = await home(db().sql, false);
    const id = await h.upload(h.names.ann, h.ann, NUMBER, "2025-04-30");
    expect(await h.privacy(id)).toEqual([null, null, null]);
    expect(await h.call("PATCH", `/accounts/${h.account}/privacy`, { private: true })).toBe(200);
    expect(await h.privacy(id)).toEqual([h.ann, h.ann, h.ann]);
    expect(await h.call("PATCH", `/accounts/${h.account}/privacy`, { private: false })).toBe(200);
    expect(await h.privacy(id)).toEqual([null, null, null]);
  });
});
