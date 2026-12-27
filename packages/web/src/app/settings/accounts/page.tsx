import Link from "next/link";
import { backend } from "@/lib/api";
import { ContractError, kindLabel, maskNumber, numberLabel, parseAccounts, type Account } from "@/lib/household";
import { PrivateBadge } from "@/components/private-badge";
import { Empty } from "@/components/ui/empty";
import { Page, PageHeader } from "@/components/ui/page";
import { Section } from "@/components/ui/section";
import { PrivacyToggle } from "./privacy-toggle";

export const metadata = { title: "Accounts" };

async function load(): Promise<{ accounts: Account[] } | { problem: string }> {
  let r: Response;
  try {
    r = await backend("/v1/accounts");
  } catch {
    return { problem: "The server could not be reached. Reload the page in a moment." };
  }
  if (r.status === 401) return { problem: "You are signed out. Reload the page and sign in again." };
  if (!r.ok) return { problem: `Accounts could not be loaded (error ${r.status}).` };
  try {
    return { accounts: parseAccounts(await r.json()) };
  } catch (e) {
    if (e instanceof ContractError || e instanceof SyntaxError) return { problem: "The server sent an answer this page does not understand." };
    throw e;
  }
}

export default async function Accounts() {
  const res = await load();
  return (
    <Page className="max-w-2xl">
      <PageHeader
        title="Accounts"
        above={
          <Link href="/settings" className="inline-flex min-h-11 items-center text-sm text-brand-ink">
            ← Settings
          </Link>
        }
      />
      <p className="text-sm text-muted-foreground">
        Shared accounts are visible to everyone in your{" "}
        <Link href="/settings/household" className="text-brand-ink underline">
          household
        </Link>
        . A private account is visible only to the person it belongs to. One number in several currencies is private or shared as a whole.
      </p>
      {"problem" in res ? (
        <Section role="alert" className="text-sm">
          {res.problem}
        </Section>
      ) : res.accounts.length === 0 ? (
        <Section>
          <Empty title="No accounts yet">They appear after you upload a statement.</Empty>
        </Section>
      ) : (
        <Section inset="list" aria-label="Your accounts">
          <ul className="divide-y divide-border">
          {res.accounts.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3">
              <div className="min-w-0 flex-1 basis-48">
                <p className="flex flex-wrap items-center gap-2 font-medium">
                  <span aria-label={`${kindLabel(a.kind)} ${numberLabel(a.number)}`} className="break-all tabular-nums">
                    {maskNumber(a.number)}
                  </span>
                  {a.private ? (
                    <PrivateBadge />
                  ) : (
                    <span className="inline-flex shrink-0 items-center rounded-full border border-border px-2 py-0.5 text-xs font-medium text-muted-foreground">Shared</span>
                  )}
                </p>
                <p className="text-xs text-muted-foreground">
                  {kindLabel(a.kind)} · {a.currency} · {a.transactionCount} {a.transactionCount === 1 ? "transaction" : "transactions"}
                </p>
              </div>
              <PrivacyToggle account={a} />
            </li>
          ))}
          </ul>
        </Section>
      )}
    </Page>
  );
}
