import { existsSync } from "node:fs";
import { backendJson } from "@/lib/api";
import { Page, PageHeader } from "@/components/ui/page";
import { Row, RowList } from "@/components/ui/row";
import { Section } from "@/components/ui/section";
import { SHORTCUT_PATH } from "@/lib/shortcut";
import { StorageCheck, type StorageReport } from "./storage-check";
import { Tokens, type Token } from "./tokens";
import { PhoneCards, type Cards } from "./cards";

export const metadata = { title: "Settings" };

const LINKS = [
  { href: "/settings/household", title: "Household", about: "Who shares these accounts, and reading documents with a model" },
  { href: "/settings/accounts", title: "Accounts", about: "Which accounts stay private" },
  { href: "/settings/rates", title: "Exchange rates", about: "What other currencies are worth in francs" },
  { href: "/insights/investments", title: "Investments and prices", about: "Holdings and their prices" },
  { href: "/settings/jobs", title: "Jobs", about: "What is running in the background, and what went wrong" },
  { href: "/settings/csv", title: "CSV mappings", about: "Describe your bank\u2019s CSV export once, so uploads of it can be read and checked" },
];

export default async function Settings() {
  const [{ tokens }, { storage }, cards] = await Promise.all([
    backendJson<{ tokens: Token[] }>("/v1/tokens"),
    backendJson<{ storage?: StorageReport | null }>("/v1/status"),
    backendJson<Cards>("/v1/events/cards"),
  ]);
  const signed = existsSync(SHORTCUT_PATH);
  return (
    <Page className="max-w-2xl">
      <PageHeader title="Settings" />

      <Section inset="list" aria-label="Manage">
        <RowList>
          {LINKS.map((l) => (
            <Row key={l.href} href={l.href} trailing={<span aria-hidden>›</span>}>
              <p className="font-medium">{l.title}</p>
              <p className="text-sm text-muted-foreground">{l.about}</p>
            </Row>
          ))}
        </RowList>
      </Section>

      {storage !== undefined && <StorageCheck report={storage} />}

      <Section title="Share from iPhone" className="space-y-3">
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
      </Section>

      <Tokens initial={tokens} />

      <Section title="Payments from your phone" className="space-y-2">
        <p className="text-sm text-muted-foreground">
          An iPhone Shortcuts automation can send each Wallet card payment as it happens. It shows up as an unconfirmed booking until a
          statement lists it, and is then counted once. Create a token that sends payments, then add an automation &ldquo;Transaction&rdquo; that
          posts <code>source</code> (&ldquo;wallet&rdquo;), <code>occurredAt</code> (ISO 8601, with seconds and time zone), <code>amount</code> (as text),{" "}
          <code>merchant</code> and <code>card</code> as JSON to <code>/api/events</code> with the token as <code>Authorization: Bearer</code>.
          Notifications of PostFinance, TWINT and Wallet can be sent too: <code>source</code> (the app&rsquo;s name), <code>title</code>,{" "}
          <code>subtitle</code>, <code>body</code> and <code>occurredAt</code>. Use either the Transaction automation or Wallet&rsquo;s notifications, not both.
        </p>
      </Section>

      <PhoneCards {...cards} />
    </Page>
  );
}
