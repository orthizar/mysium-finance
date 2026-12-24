/** Nothing to show: say why in `children` and offer the fix as `action`. Sits inside a Section or on its own. */
export function Empty({ title, children, action }: { title: React.ReactNode; children?: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 py-8 text-center">
      <p className="text-base font-semibold text-balance">{title}</p>
      {children && <p className="max-w-prose text-sm text-pretty text-muted-foreground">{children}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}
