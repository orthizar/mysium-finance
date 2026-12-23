import { NextResponse, type NextRequest } from "next/server";

const SESSION_COOKIE = /^(?:__Secure-)?authjs\.session-token(?:\.\d+)?$/;

/** Cheap gate: no session cookie → sign in. Pages and routes still verify with auth(). */
export function proxy(request: NextRequest) {
  if (request.cookies.getAll().some(({ name }) => SESSION_COOKIE.test(name))) return NextResponse.next();
  // Scripted calls get a status, not a redirect to an HTML page that would look like success.
  if (request.nextUrl.pathname.startsWith("/api/")) return NextResponse.json({ error: "signed out", code: "signed_out" }, { status: 401 });
  return NextResponse.redirect(new URL("/signin", request.nextUrl), 307);
}

/**
 * `/api/files` (the upload) is left out: Next buffers the body of a matched request and cuts it off
 * at 10 MB. Its handler refuses cross-site and signed-out requests itself, before reading the body.
 */
export const config = { matcher: ["/((?!api/auth|api/files$|_next|signin|.*\\..*).*)"] };
