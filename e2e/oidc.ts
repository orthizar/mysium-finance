// A test-only OpenID Connect provider for the browser smoke test. It signs in whoever fills in its
// form: never run it anywhere a real person or real data can reach.
export {}; // a module, so that it may await at the top level

const ISSUER = "http://localhost:9000";
const CLIENT_ID = "finance-e2e";

const keys = await crypto.subtle.generateKey(
  { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
  true,
  ["sign", "verify"],
);
const jwk = { ...(await crypto.subtle.exportKey("jwk", keys.publicKey)), kid: "e2e", use: "sig", alg: "RS256" };
const codes = new Map<string, Record<string, string>>();
const tokens = new Map<string, object>(); // access token → the person, for userinfo

const b64 = (v: string | ArrayBuffer) => (typeof v === "string" ? Buffer.from(v) : Buffer.from(v)).toString("base64url");
const bytes = (s: string) => new TextEncoder().encode(s);
async function jwt(claims: object) {
  const body = `${b64(JSON.stringify({ alg: "RS256", kid: "e2e" }))}.${b64(JSON.stringify(claims))}`;
  return `${body}.${b64(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", keys.privateKey, bytes(body)))}`;
}
const attr = (s: string) => s.replace(/[&"<>]/g, (c) => `&#${c.charCodeAt(0)};`);

Bun.serve({
  hostname: "127.0.0.1",
  port: 9000,
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === "/.well-known/openid-configuration")
      return Response.json({
        issuer: ISSUER,
        authorization_endpoint: `${ISSUER}/authorize`,
        token_endpoint: `${ISSUER}/token`,
        userinfo_endpoint: `${ISSUER}/userinfo`,
        jwks_uri: `${ISSUER}/jwks`,
        response_types_supported: ["code"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256"],
        token_endpoint_auth_methods_supported: ["client_secret_basic"],
        code_challenge_methods_supported: ["S256"],
      });
    if (url.pathname === "/jwks") return Response.json({ keys: [jwk] });
    if (url.pathname === "/authorize" && req.method === "GET") {
      const hidden = [...url.searchParams].map(([k, v]) => `<input type="hidden" name="${attr(k)}" value="${attr(v)}">`).join("");
      return new Response(
        `<!doctype html><title>Test SSO</title><link rel="icon" href="data:,"><form method="post">${hidden}<label>Username <input name="username" required></label><label>Subject <input name="subject" required></label><button>Continue</button></form>`,
        { headers: { "content-type": "text/html" } },
      );
    }
    if (url.pathname === "/authorize") {
      const p = Object.fromEntries(new URLSearchParams(await req.text()));
      const code = crypto.randomUUID();
      codes.set(code, p);
      const back = new URL(p.redirect_uri!);
      back.searchParams.set("code", code);
      if (p.state) back.searchParams.set("state", p.state);
      return Response.redirect(back.href, 302);
    }
    if (url.pathname === "/token" && req.method === "POST") {
      const form = new URLSearchParams(await req.text());
      const code = form.get("code") ?? "";
      const p = codes.get(code);
      codes.delete(code);
      const challenge = b64(await crypto.subtle.digest("SHA-256", bytes(form.get("code_verifier") ?? "")));
      if (!p || p.client_id !== CLIENT_ID || challenge !== p.code_challenge) return Response.json({ error: "invalid_grant" }, { status: 400 });
      const now = Math.floor(Date.now() / 1000);
      const person = { sub: p.subject, preferred_username: p.username, name: "Muster Anna" };
      const access = crypto.randomUUID();
      tokens.set(access, person);
      const claims = { iss: ISSUER, aud: CLIENT_ID, ...person, iat: now, exp: now + 300, ...(p.nonce ? { nonce: p.nonce } : {}) };
      return Response.json({ access_token: access, token_type: "bearer", expires_in: 300, id_token: await jwt(claims) });
    }
    if (url.pathname === "/userinfo") {
      const person = tokens.get((req.headers.get("authorization") ?? "").replace(/^Bearer /i, ""));
      return person ? Response.json(person) : new Response("unauthorized", { status: 401 });
    }
    return new Response("not found", { status: 404 });
  },
});
