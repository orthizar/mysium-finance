import NextAuth from "next-auth";
import { isAllowed } from "@/lib/identity";

declare module "next-auth" {
  interface Session {
    /** Last seen username claim: a label for display, never a key. */
    username: string;
    name: string;
    /** The key is (iss, sub). */
    iss: string;
    sub: string;
  }
}

/**
 * Sign-in through any OpenID Connect provider (Authentik, Keycloak, Authelia, Zitadel, …).
 * Identity only: the app never calls the provider's API, so there is no access token to
 * refresh. The session stays small: iss, sub, username, display name.
 * FINANCE_ALLOWED_USERS (usernames or `sub:<subject>`) is required — with it empty, nobody can
 * sign in, so a misconfigured provider cannot open the app to everyone it knows. A profile
 * without `sub` or without a username is refused.
 * The config is a function so the build reads no environment.
 */
export const {
  handlers: { GET, POST },
  auth,
  signIn,
  signOut,
} = NextAuth(() => ({
  trustHost: true,
  session: { maxAge: 12 * 3600 },
  pages: { signIn: "/signin", error: "/signin" },
  providers: [
    {
      id: "oidc",
      name: process.env.OIDC_NAME ?? "OpenID Connect",
      type: "oidc",
      issuer: process.env.OIDC_ISSUER,
      clientId: process.env.OIDC_CLIENT_ID,
      clientSecret: process.env.OIDC_CLIENT_SECRET,
    },
  ],
  callbacks: {
    signIn({ profile }) {
      return isAllowed(process.env.FINANCE_ALLOWED_USERS, username(profile), str(profile?.sub));
    },
    jwt({ token, profile }) {
      if (profile) {
        token.username = username(profile);
        token.name = str(profile.name);
        token.sub = str(profile.sub);
        token.iss = str(profile.iss) || process.env.OIDC_ISSUER || "";
      }
      // Checked on every read, not only at sign-in: a session ends when its person leaves the list.
      if (!isAllowed(process.env.FINANCE_ALLOWED_USERS, str(token.username), str(token.sub))) return null;
      return token;
    },
    session({ session, token }) {
      session.username = str(token.username);
      session.name = str(token.name);
      session.sub = str(token.sub);
      session.iss = str(token.iss);
      return session;
    },
  },
}));

const str = (v: unknown) => (typeof v === "string" ? v : "");
const username = (profile: Record<string, unknown> | undefined) =>
  str(profile?.[process.env.OIDC_USERNAME_CLAIM ?? "preferred_username"]);
