"use client";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { buttonClass } from "@/components/ui/button";
import { UploadButton } from "@/components/upload/upload-button";
import { cx } from "@/lib/cx";
import { endSession } from "@/lib/sign-out";
import { PERIOD_ROUTES } from "@/lib/period";

/** The four tabs (UI rework spec section 3). Settings and Upload (a sheet) are utilities, not tabs. */
const TABS = [
  { href: "/", label: "Overview", icon: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z" },
  { href: "/insights", label: "Insights", icon: "M4 20V10M10 20V4M16 20v-8M22 20H2" },
  { href: "/transactions", label: "Transactions", icon: "M4 7h16M4 12h16M4 17h10" },
  { href: "/documents", label: "Documents", icon: "M7 3h7l5 5v13H7zM14 3v5h5" },
];
const SETTINGS = "M4 7h9m4 0h3M4 17h3m4 0h9M15 5v4M9 15v4";
const UPLOAD = "M12 16V4m0 0l-5 5m5-5l5 5M4 20h16";
const SIGN_OUT = "M9 4H5v16h4M15 8l4 4-4 4M19 12H9";

const Icon = ({ d }: { d: string }) => (
  <svg aria-hidden viewBox="0 0 24 24" className="size-5 shrink-0" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
    <path d={d} />
  </svg>
);

const Brand = () => (
  <Link href="/" translate="no" className="flex min-h-11 items-center gap-2 font-semibold">
    <span aria-hidden className="size-7 bg-brand [mask:url(/brand/mysium-mask.png)_center/contain_no-repeat]" />
    Finance
  </Link>
);

/** A sidebar on wide screens; a header and a bottom tab bar on phones and tablets (thumb reach). */
export function Nav() {
  const path = usePathname();
  const m = useSearchParams().get("m");
  if (path.startsWith("/signin")) return null;

  const current = (href: string) => ((href === "/" ? path === "/" : path === href || path.startsWith(`${href}/`)) ? ("page" as const) : undefined);
  // The chosen month survives moving between the screens that follow it.
  const to = (href: string) => (m && PERIOD_ROUTES.includes(href) ? `${href}?m=${encodeURIComponent(m)}` : href);
  const settings = current("/settings");

  return (
    <>
      <header className="sticky top-0 z-20 border-b border-border bg-background/80 pt-[env(safe-area-inset-top)] backdrop-blur-xl lg:hidden">
        <div className="flex h-14 items-center gap-2 px-4">
          <Brand />
          <UploadButton className="ml-auto shadow-none!">
            <Icon d={UPLOAD} />
          </UploadButton>
          <Link href="/settings" aria-label="Settings" aria-current={settings} className={buttonClass({ variant: "ghost", size: "icon", className: "aria-[current=page]:text-brand-ink" })}>
            <Icon d={SETTINGS} />
          </Link>
          <form action={endSession}>
            <button type="submit" aria-label="Sign out" title="Sign out" className={buttonClass({ variant: "ghost", size: "icon" })}>
              <Icon d={SIGN_OUT} />
            </button>
          </form>
        </div>
      </header>

      <aside className="sticky top-0 hidden h-dvh w-60 shrink-0 flex-col gap-4 py-4 pl-4 lg:flex">
        <div className="px-2">
          <Brand />
        </div>
        <nav aria-label="Main" className="glass grid gap-1 p-2">
          {TABS.map((t) => (
            <Link
              key={t.href}
              href={to(t.href)}
              aria-current={current(t.href)}
              className={cx(
                "flex min-h-11 items-center gap-3 rounded-lg border border-transparent px-3 text-sm text-muted-foreground transition-colors duration-(--duration-state)",
                "hover:bg-muted hover:text-foreground aria-[current=page]:border-signal/30 aria-[current=page]:bg-signal/15 aria-[current=page]:text-foreground",
              )}
            >
              <Icon d={t.icon} />
              {t.label}
            </Link>
          ))}
        </nav>
        <div className="mt-auto grid gap-2">
          <UploadButton>
            <Icon d={UPLOAD} />
          </UploadButton>
          <Link href="/settings" aria-current={settings} className={buttonClass({ variant: "ghost", className: "justify-start! aria-[current=page]:text-brand-ink" })}>
            <Icon d={SETTINGS} />
            Settings
          </Link>
          <form action={endSession} className="grid">
            <button type="submit" className={buttonClass({ variant: "ghost", className: "justify-start!" })}>
              <Icon d={SIGN_OUT} />
              Sign out
            </button>
          </form>
        </div>
      </aside>

      <nav aria-label="Main" className="glass fixed inset-x-2 bottom-[max(0.5rem,env(safe-area-inset-bottom))] z-20 mx-auto grid max-w-md grid-cols-4 gap-1 bg-popover/92 p-1.5 lg:hidden">
        {TABS.map((t) => (
          <Link
            key={t.href}
            href={to(t.href)}
            aria-current={current(t.href)}
            className="flex min-h-13 min-w-0 flex-col items-center justify-center gap-0.5 rounded-2xl text-xs text-muted-foreground aria-[current=page]:bg-signal/20 aria-[current=page]:text-foreground"
          >
            <Icon d={t.icon} />
            <span className="max-w-full truncate">{t.label}</span>
          </Link>
        ))}
      </nav>
    </>
  );
}
