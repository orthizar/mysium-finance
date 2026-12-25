import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  reactStrictMode: true,
  // Screens that moved in the four-tab layout. The query string is carried over.
  redirects: async () =>
    [
      ["/spending", "/insights"],
      ["/fees", "/insights/fees"],
      ["/investments", "/insights/investments"],
      ["/accounts", "/settings/accounts"],
    ].map(([source, destination]) => ({ source: source!, destination: destination!, permanent: false })),
  // The workspace root is two levels up; tracing must not climb past it.
  outputFileTracingRoot: new URL("../..", import.meta.url).pathname,
};

export default nextConfig;
