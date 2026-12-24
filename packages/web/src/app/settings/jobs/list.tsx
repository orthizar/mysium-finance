"use client";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Empty } from "@/components/ui/empty";
import { RowList } from "@/components/ui/row";
import { Section } from "@/components/ui/section";
import { call, isSignedOut, saveError } from "@/lib/call";
import { cx } from "@/lib/cx";
import { GROUPS, inText, kindText, needsSettings, problemText, waitText, type Job, type JobList } from "@/lib/jobs";

const REFRESH_MS = 3000;
const LINK = "inline-flex min-h-11 items-center text-brand-ink underline";
/** Day and minute, the same on the server and in the browser. */
const WHEN = new Intl.DateTimeFormat("de-CH", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Zurich" });

export function Jobs({ initial }: { initial: JobList }) {
  const [list, setList] = useState(initial);
  const [error, setError] = useState<string>();
  const [retrying, setRetrying] = useState<number>();
  const [message, setMessage] = useState("");

  const refresh = useCallback(async () => {
    try {
      const r = await fetch("/api/v1/jobs", { redirect: "manual", cache: "no-store" });
      if (isSignedOut(r)) {
        setList((l) => ({ ...l, live: false }));
        return setError("You are signed out. Reload the page and sign in again.");
      }
      if (!r.ok) throw new Error();
      setList((await r.json()) as JobList);
      setError(undefined);
    } catch {
      setError("Could not refresh. What you see may be old.");
    }
  }, []);

  // Only while something moves, and only while the tab is looked at.
  useEffect(() => {
    if (!list.live) return;
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    const tick = async () => {
      if (!document.hidden) await refresh();
      if (!stopped) timer = setTimeout(tick, REFRESH_MS);
    };
    timer = setTimeout(tick, REFRESH_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [list.live, refresh]);

  async function retry(job: Job) {
    setRetrying(job.id);
    setMessage("");
    const r = await call("POST", `/jobs/${job.id}/retry`);
    setMessage(r.ok ? `${kindText(job.kind)}: queued again.` : saveError(r));
    await refresh();
    setRetrying(undefined);
  }

  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <p role="status" className="min-w-0 flex-1 text-sm text-muted-foreground">
          {error ?? (message || (list.live ? "Updates by itself while something is working." : ""))}
        </p>
        {!list.live && <Button onClick={refresh}>Refresh</Button>}
      </div>
      {list.jobs.length === 0 && (
        <Section>
          <Empty title="Nothing to do">Jobs appear here when a document is uploaded or read again.</Empty>
        </Section>
      )}
      {GROUPS.map(({ status, title }) => {
        const jobs = list.jobs.filter((j) => j.status === status);
        if (!jobs.length) return null;
        return (
          <Section key={status} title={`${title} (${jobs.length})`} inset="list">
            <RowList>
              {jobs.map((j) => (
                <li key={j.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-3">
                  <div className="min-w-0 flex-1 basis-56">
                    <p className="font-medium">{kindText(j.kind)}</p>
                    {j.document && (
                      <Link href={`/documents/${j.document.id}`} className={cx(LINK, "max-w-full text-sm")}>
                        <span className="truncate">{j.document.name}</span>
                      </Link>
                    )}
                    {j.wait && (
                      <p className="text-sm">
                        {waitText(j.wait)}
                        {j.nextRun && ` Next try ${inText(j.nextRun, list.now)}.`}
                      </p>
                    )}
                    {j.problem && (
                      <p className="text-sm">
                        <span className={cx("font-medium", j.status === "failed" && "text-critical")}>{j.status === "failed" ? "Failed: " : "Last try: "}</span>
                        {problemText(j.problem)}
                      </p>
                    )}
                    <p className="text-sm text-muted-foreground tabular-nums">
                      {j.attempts > 0 ? `Attempt ${j.attempts} of ${j.maxAttempts}` : "Not tried yet"}
                      {j.status !== "waiting" && (
                        <>
                          {" · "}
                          <time dateTime={j.updatedAt}>{WHEN.format(new Date(j.updatedAt))}</time>
                        </>
                      )}
                    </p>
                    {needsSettings(j.wait) && (
                      <Link href="/settings/household" className={cx(LINK, "text-sm")}>
                        Household settings
                      </Link>
                    )}
                  </div>
                  {j.status === "failed" && (
                    <Button disabled={retrying !== undefined} onClick={() => retry(j)} aria-label={`Try again: ${kindText(j.kind)} ${j.document?.name ?? ""}`}>
                      {retrying === j.id ? "Queuing…" : "Try again"}
                    </Button>
                  )}
                </li>
              ))}
            </RowList>
          </Section>
        );
      })}
    </>
  );
}
