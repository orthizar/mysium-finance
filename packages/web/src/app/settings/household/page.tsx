import Link from "next/link";
import { backend } from "@/lib/api";
import { ContractError, parseHousehold, type Household } from "@/lib/household";
import { Inference } from "./inference";
import { Members } from "./members";

export const metadata = { title: "Household" };

async function load(): Promise<{ household: Household } | { problem: string }> {
  let r: Response;
  try {
    r = await backend("/v1/household");
  } catch {
    return { problem: "The server could not be reached. Reload the page in a moment." };
  }
  if (r.status === 401) return { problem: "You are signed out. Reload the page and sign in again." };
  if (r.status === 403 || r.status === 404) return { problem: "You are not part of a household right now." };
  if (!r.ok) return { problem: `The household could not be loaded (error ${r.status}).` };
  try {
    return { household: parseHousehold(await r.json()) };
  } catch (e) {
    if (e instanceof ContractError || e instanceof SyntaxError) return { problem: "The server sent an answer this page does not understand." };
    throw e;
  }
}

export default async function HouseholdPage() {
  const res = await load();
  return (
    <div className="space-y-6">
      <div>
        <Link href="/settings" className="inline-flex min-h-11 items-center text-sm text-brand-ink underline">
          Settings
        </Link>
        <h1 className="text-2xl font-semibold">Household</h1>
      </div>
      {"problem" in res ? (
        <section role="alert" className="space-y-2 rounded-xl border border-border bg-card p-4 text-sm">
          <p>{res.problem}</p>
          <Link href="/" className="inline-flex min-h-11 items-center text-brand-ink underline">
            Back to the overview
          </Link>
        </section>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">
            {res.household.name}. Everyone here sees the shared accounts. A private account is visible only to the person it belongs to; manage that on the{" "}
            <Link href="/settings/accounts" className="text-brand-ink underline">
              Accounts
            </Link>{" "}
            page.
          </p>
          <Members household={res.household} />
          {(res.household.inference.provider || res.household.inference.enabled || res.household.inference.mine) && <Inference household={res.household} />}
        </>
      )}
    </div>
  );
}
