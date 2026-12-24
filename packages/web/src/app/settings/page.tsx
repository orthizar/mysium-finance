import { existsSync } from "node:fs";
import Link from "next/link";
import { backendJson } from "@/lib/api";
import { SHORTCUT_PATH } from "@/lib/shortcut";
import { StorageCheck, type StorageReport } from "./storage-check";
import { Tokens, type Token } from "./tokens";

export const metadata = { title: "Settings" };

export default async function Settings() {
  const [{ tokens }, { storage }] = await Promise.all([
    backendJson<{ tokens: Token[] }>("/v1/tokens"),
    backendJson<{ storage?: StorageReport | null }>("/v1/status"),
  ]);
  const signed = existsSync(SHORTCUT_PATH);
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">Settings</h1>

      <section className="space-y-2 rounded-xl border border-border bg-card p-4">
        <h2 className="font-medium">Household</h2>
        <p className="text-sm text-muted-foreground">See who shares these accounts, add or remove people, and choose which accounts stay private.</p>
        <div className="flex flex-wrap gap-2 text-sm">
          <Link href="/settings/household" className="inline-flex min-h-11 items-center rounded-lg border border-border px-4">
            Manage household
          </Link>
          <Link href="/settings/accounts" className="inline-flex min-h-11 items-center rounded-lg border border-border px-4">
            Accounts
          </Link>
          <Link href="/insights/investments" className="inline-flex min-h-11 items-center rounded-lg border border-border px-4">
            Investments and prices
          </Link>
        </div>
      </section>

      {storage !== undefined && <StorageCheck report={storage} />}

      <section className="space-y-2 rounded-xl border border-border bg-card p-4">
        <h2 className="font-medium">CSV imports</h2>
        <p className="text-sm text-muted-foreground">Describe your bank’s CSV export once, so that uploads of it can be read and checked.</p>
        <Link href="/settings/csv" className="inline-flex min-h-11 items-center rounded-lg border border-border px-4 text-sm">
          CSV mappings
        </Link>
      </section>

      <section className="space-y-3 rounded-xl border border-border bg-card p-4">
        <h2 className="font-medium">Share from iPhone</h2>
        <p className="text-sm text-muted-foreground">
          The Mysium Finance shortcut appears in the share sheet for PDFs and photos and uploads them here. Each
          device gets its own token, which only allows uploading and can be revoked below.
        </p>
        <ol className="list-decimal space-y-1 pl-5 text-sm">
          <li>Create a token below and copy it. It is shown once.</li>
          <li>
            {signed ? (
              <a href="/shortcut" className="text-brand-ink underline">
                Add the shortcut
              </a>
            ) : (
              <span>Add the shortcut (not yet signed, see below)</span>
            )}{" "}
            and paste the token when it asks.
          </li>
          <li>In any app, tap Share, then Mysium Finance.</li>
        </ol>
        {!signed && (
          <p className="rounded-lg bg-warning/15 p-3 text-sm">
            iOS only imports signed shortcuts. Build it with <code>scripts/build-shortcut.py https://your-host</code>,
            sign it on a Mac with <code>scripts/sign-shortcut.sh</code>, and mount the result at <code>{SHORTCUT_PATH}</code>.
          </p>
        )}
      </section>

      <Tokens initial={tokens} />
    </div>
  );
}
