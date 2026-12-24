import { cx } from "@/lib/cx";

/** A screen: its header and its panels, on the 8 px grid. */
export function Page({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={cx("space-y-4 md:space-y-5", className)}>{children}</div>;
}

/** The page title with its tools (period control, buttons) as children. `above` holds a back link. */
export function PageHeader({ title, above, children }: { title: React.ReactNode; above?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <header>
      {above}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight text-balance">{title}</h1>
        {children}
      </div>
    </header>
  );
}
