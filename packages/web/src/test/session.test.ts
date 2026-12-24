import { afterAll, describe, expect, mock, test } from "bun:test";

let config: any;
const signedOut: unknown[] = [];
mock.module("next-auth", () => ({
  default: (factory: () => unknown) => {
    config = factory();
    return { handlers: {}, auth() {}, signIn() {}, signOut: async (o: unknown) => void signedOut.push(o) };
  },
}));
const before = process.env.FINANCE_ALLOWED_USERS;
afterAll(() => {
  if (before === undefined) delete process.env.FINANCE_ALLOWED_USERS;
  else process.env.FINANCE_ALLOWED_USERS = before;
});

describe("session", () => {
  test("ends when the person leaves the allow-list", async () => {
    await import("../auth");
    const { jwt } = config.callbacks;
    process.env.FINANCE_ALLOWED_USERS = "anna";
    const token = await jwt({ token: {}, profile: { preferred_username: "anna", sub: "s1", iss: "https://i" } });
    expect(await jwt({ token })).toMatchObject({ sub: "s1" });
    process.env.FINANCE_ALLOWED_USERS = "bob";
    expect(await jwt({ token })).toBeNull();
  });

  test("signing out ends the session and lands on the sign-in page", async () => {
    const { endSession } = await import("../lib/sign-out");
    await endSession();
    expect(signedOut).toEqual([{ redirectTo: "/signin" }]);
  });

  test("a signed-out request is refused before its body is read", async () => {
    const proxy = await import("../app/api/v1/[...path]/route");
    const upload = await import("../app/api/files/route");
    const tokens = await import("../app/api/tokens/route");
    const req = () => new Request("http://app/api/x", { method: "POST", headers: { "sec-fetch-site": "same-origin", "content-type": "multipart/form-data; boundary=b" }, body: "--b--\r\n" });
    for (const post of [(r: Request) => proxy.POST(r, { params: Promise.resolve({ path: ["goals"] }) }), upload.POST, tokens.POST]) {
      const r = req();
      expect((await post(r)).status).toBe(401);
      expect(r.bodyUsed).toBe(false);
    }
  });
});
