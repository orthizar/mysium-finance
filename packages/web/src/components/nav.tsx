"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";

const ITEMS = [
  { href: "/", label: "Overview", icon: "M3 12l9-9 9 9M5 10v10h14V10" },
  { href: "/spending", label: "Spending", icon: "M4 20V10m6 10V4m6 16v-7m4 7H2" },
  { href: "/transactions", label: "Transactions", icon: "M4 6h16M4 12h16M4 18h10" },
  { href: "/upload", label: "Upload", icon: "M12 16V4m0 0l-5 5m5-5l5 5M4 20h16" },
  { href: "/documents", label: "Documents", icon: "M7 3h7l5 5v13H7zM14 3v5h5" },
  { href: "/accounts", label: "Accounts", icon: "M3 7h18v12H3zM3 11h18M7 15h3" },
  { href: "/settings", label: "Settings", icon: "M12 15a3 3 0 100-6 3 3 0 000 6zM4 12h2m12 0h2M12 4v2m0 12v2M6.3 6.3l1.4 1.4m8.6 8.6l1.4 1.4M6.3 17.7l1.4-1.4m8.6-8.6l1.4-1.4" },
];

/** A top bar on wide screens, a bottom tab bar on phones (thumb reach). */
export function Nav() {
  const path = usePathname();
  if (path.startsWith("/signin")) return null;
  const active = (href: string) => (href === "/" ? path === "/" : path.startsWith(href));
  return (
    <>
      <header className="sticky top-0 z-20 border-b border-border bg-background/90 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-5xl items-center gap-6 px-4">
          <Link href="/" className="flex items-center gap-2 font-semibold">
            <span aria-hidden className="size-7 bg-brand [mask:url(/brand/mysium-mask.png)_center/contain_no-repeat]" />
            Finance
          </Link>
          <nav aria-label="Main" className="hidden gap-1 md:flex">
            {ITEMS.map((i) => (
              <Link
                key={i.href}
                href={i.href}
                aria-current={active(i.href) ? "page" : undefined}
                className="rounded-md px-3 py-2 text-sm text-muted-foreground hover:bg-muted aria-[current=page]:bg-muted aria-[current=page]:text-foreground"
              >
                {i.label}
              </Link>
            ))}
          </nav>
          <Link href="/settings" aria-label="Settings" aria-current={active("/settings") ? "page" : undefined} className="ml-auto flex size-11 items-center justify-center rounded-md text-muted-foreground aria-[current=page]:text-brand-ink md:hidden">
            <svg aria-hidden viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round"><path d={ITEMS.at(-1)!.icon} /></svg>
          </Link>
        </div>
      </header>
      <nav
        aria-label="Main"
        className="fixed inset-x-0 bottom-0 z-20 grid auto-cols-fr grid-flow-col border-t border-border bg-background/95 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden"
      >
        {ITEMS.filter((i) => i.href !== "/settings").map((i) => (
          <Link
            key={i.href}
            href={i.href}
            aria-current={active(i.href) ? "page" : undefined}
            className="flex min-h-14 flex-col items-center justify-center gap-1 text-xs text-muted-foreground aria-[current=page]:text-brand-ink"
          >
            <svg aria-hidden viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
              <path d={i.icon} />
            </svg>
            {i.label}
          </Link>
        ))}
      </nav>
    </>
  );
}
