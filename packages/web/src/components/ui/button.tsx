import { cx } from "@/lib/cx";

const BASE =
  "inline-flex min-h-11 touch-manipulation items-center justify-center gap-2 rounded-lg border text-sm font-medium whitespace-nowrap " +
  "transition-[translate,box-shadow,background-color,filter] duration-(--duration-state) " +
  "motion-safe:hover:-translate-y-px disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:translate-y-0 disabled:hover:brightness-100";

const VARIANT = {
  primary: "border-transparent bg-primary text-primary-foreground shadow-[0_8px_24px_-12px_rgb(var(--glow)/0.9)] hover:brightness-108",
  secondary: "border-input bg-secondary text-foreground hover:bg-input",
  ghost: "border-transparent text-muted-foreground hover:bg-muted hover:text-foreground",
  danger: "border-transparent bg-critical text-critical-foreground hover:brightness-108",
};

const SIZE = {
  md: "px-4",
  /** A square button holding only an icon: give it an `aria-label`. */
  icon: "size-11 shrink-0",
};

export type ButtonStyle = { variant?: keyof typeof VARIANT; size?: keyof typeof SIZE; className?: string };

/** The classes of a button, for a `<Link>` or `<a>` that should look like one. */
export const buttonClass = ({ variant = "secondary", size = "md", className }: ButtonStyle = {}) => cx(BASE, VARIANT[variant], SIZE[size], className);

export function Button({ variant, size, className, type = "button", ...rest }: React.ComponentProps<"button"> & ButtonStyle) {
  return <button type={type} className={buttonClass({ variant, size, className })} {...rest} />;
}
