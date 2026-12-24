"use client";
import { createContext, useContext, useId } from "react";
import { cx } from "@/lib/cx";

const Ctx = createContext<{ id: string; describedBy?: string; invalid: boolean } | null>(null);

const CONTROL = "min-h-11 w-full min-w-0 rounded-lg border border-input bg-card px-3 text-base text-foreground aria-invalid:border-critical";

function useField() {
  const field = useContext(Ctx);
  if (!field) throw new Error("Input and Select belong inside <Field>");
  return { id: field.id, "aria-describedby": field.describedBy, "aria-invalid": field.invalid || undefined };
}

/** A labelled control with its helper text and error. The control is an `Input` or `Select` child. */
export function Field({ label, labelStyle = "visible", hint, error, children }: { label: React.ReactNode; labelStyle?: "visible" | "sr"; hint?: React.ReactNode; error?: React.ReactNode; children: React.ReactNode }) {
  const id = useId();
  const describedBy = cx(hint ? `${id}-hint` : false, error ? `${id}-error` : false) || undefined;
  return (
    <div className="space-y-1">
      <label htmlFor={id} className={labelStyle === "sr" ? "sr-only" : "block text-sm font-medium"}>
        {label}
      </label>
      <Ctx value={{ id, describedBy, invalid: Boolean(error) }}>{children}</Ctx>
      {hint && (
        <p id={`${id}-hint`} className="text-sm text-muted-foreground">
          {hint}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} role="alert" className="text-sm text-critical-ink">
          {error}
        </p>
      )}
    </div>
  );
}

export function Input({ className, ...rest }: React.ComponentProps<"input">) {
  const field = useField();
  return <input {...rest} {...field} className={cx(CONTROL, className)} />;
}

export function Select({ className, ...rest }: React.ComponentProps<"select">) {
  const field = useField();
  return <select {...rest} {...field} className={cx(CONTROL, className)} />;
}
