import type { Metadata, Viewport } from "next";
import { Suspense } from "react";
import { Nav } from "@/components/nav";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Mysium Finance", template: "%s · Mysium Finance" },
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#e9eff3" },
    { media: "(prefers-color-scheme: dark)", color: "#060a10" },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="h-full antialiased">
      <body className="flex min-h-full flex-col text-foreground lg:flex-row">
        <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:z-30 focus:rounded-lg focus:bg-popover focus:p-3">
          Skip to content
        </a>
        <Suspense>
          <Nav />
        </Suspense>
        <main id="main" className="mx-auto w-full max-w-5xl min-w-0 flex-1 px-4 pt-4 pb-28 lg:pt-6 lg:pb-10">
          {children}
        </main>
      </body>
    </html>
  );
}
