import { useId } from "react";
import { cx } from "@/lib/cx";

const INSET = {
  /** Text, figures and charts. */
  pad: "p-4 md:p-5",
  /** Rows that run to the panel's edge: horizontal room only. */
  list: "px-4 md:px-5",
};

/**
 * One glass panel, the only surface level: never put a Section inside a Section.
 * With `title` the panel is labelled by its heading.
 */
export function Section({
  title,
  action,
  inset = "pad",
  className,
  children,
  ...rest
}: Omit<React.ComponentProps<"section">, "title"> & { title?: React.ReactNode; action?: React.ReactNode; inset?: keyof typeof INSET }) {
  const id = useId();
  return (
    <section aria-labelledby={title ? id : undefined} className={cx("glass min-w-0", INSET[inset], className)} {...rest}>
      {(title || action) && (
        <div className={cx("flex min-h-11 items-center justify-between gap-3", inset === "list" && "pt-4 md:pt-5")}>
          {title && (
            <h2 id={id} className="text-base font-semibold">
              {title}
            </h2>
          )}
          {action}
        </div>
      )}
      {children}
    </section>
  );
}
