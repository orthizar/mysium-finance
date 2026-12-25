import { expect, test as base, type Download, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";

interface Statement {
  name: string;
  bookings: number;
  credits: number;
  debits: number;
}
const statement = () => JSON.parse(readFileSync("/tmp/fixture/statement.json", "utf8")) as Statement;

// Any uncaught browser error, console error or server error fails the test, whatever it was doing.
const test = base.extend<{ problems: void }>({
  problems: [
    async ({ page }, use) => {
      const problems: string[] = [];
      page.on("pageerror", (e) => problems.push(`page error: ${e.message}`));
      page.on("console", (m) => {
        if (m.type() === "error") problems.push(`console: ${m.text()} ${m.location().url}`);
      });
      page.on("response", (r) => {
        if (r.status() >= 500) problems.push(`HTTP ${r.status()} ${r.url()}`);
      });
      await use();
      expect(problems).toEqual([]);
    },
    { auto: true },
  ],
});

/** A subject nobody has used: a new household, so a repeated run starts empty. */
async function signIn(page: Page, username: string) {
  await page.goto("/");
  await expect(page).toHaveURL(/\/signin$/);
  await page.getByRole("button", { name: "Sign in with Test SSO" }).click();
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Subject").fill(crypto.randomUUID());
  await page.getByRole("button", { name: "Continue" }).click();
}

const tab = (page: Page, name: string) => page.getByRole("navigation", { name: "Main" }).getByRole("link", { name }).click();

/** The amounts of an exported CSV, in Rappen. */
async function amounts(download: Download) {
  const rows = readFileSync(await download.path(), "utf8").trim().split("\r\n").slice(1);
  return rows.map((r) => Number(/"(-?\d+\.\d\d)"$/.exec(r)![1]!.replace(".", "")));
}

test("upload, book, categorise, export, delete, sign out", async ({ page }) => {
  const { name, bookings, credits, debits } = statement();
  await signIn(page, "anna");
  await expect(page).toHaveURL("/");

  await test.step("upload a statement over 10 MB", async () => {
    await page.getByRole("button", { name: "Upload", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Upload documents" });
    const chooser = page.waitForEvent("filechooser");
    await dialog.getByRole("button", { name: "Choose files" }).click();
    await (await chooser).setFiles(`/tmp/fixture/${name}`);
    await expect(dialog.getByText("1 new, 0 already uploaded")).toBeVisible();
    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(dialog).toBeHidden();
  });

  const rows = page.getByRole("table").locator("tr[data-row]");
  await test.step("the worker books it", async () => {
    await tab(page, "Transactions");
    // The page does not poll: reload until the worker is done.
    await expect(async () => {
      await page.goto("/transactions?scope=all");
      await expect(page.getByRole("status").filter({ hasText: "All time:" })).toContainText(`All time: ${bookings} bookings`, { timeout: 2000 });
    }).toPass({ timeout: 45_000 });
    await expect(rows).toHaveCount(bookings);
  });

  await test.step("categorise selected bookings", async () => {
    await rows.first().getByRole("checkbox").check();
    const selection = page.getByRole("region", { name: "Selection" });
    await selection.getByRole("button", { name: "Categorise" }).click();
    const sheet = page.getByRole("dialog", { name: "Categorise 1 booking" });
    await sheet.getByRole("button", { name: "Groceries" }).click();
    await expect(sheet).toBeHidden();
    await expect(selection).toBeHidden();
  });

  await test.step("categorise one booking on its page", async () => {
    await rows.first().getByRole("link").click();
    await expect(page).toHaveURL(/\/transactions\/[0-9a-f-]{36}$/);
    const category = page.getByRole("button", { name: /^Category/ });
    await expect(category).toContainText("Groceries");
    await category.click();
    const sheet = page.getByRole("dialog", { name: "Choose a category" });
    await sheet.getByRole("button", { name: "Restaurants" }).click();
    await expect(sheet).toBeHidden();
    await expect(category).toContainText("Restaurants");
    await page.reload();
    await expect(category).toContainText("Restaurants");
    await expect(page.getByText("set by you")).toBeVisible();
  });

  await test.step("export CSV", async () => {
    await page.goto("/transactions?scope=all");
    const all = page.waitForEvent("download");
    await page.getByRole("link", { name: "Export CSV" }).click();
    const exported = await amounts(await all);
    expect(exported).toHaveLength(bookings);
    expect(exported.filter((a) => a > 0).reduce((s, a) => s + a, 0)).toBe(credits);
    expect(exported.filter((a) => a < 0).reduce((s, a) => s - a, 0)).toBe(debits);

    await rows.first().getByRole("checkbox").check();
    const one = page.waitForEvent("download");
    await page.getByRole("region", { name: "Selection" }).getByRole("button", { name: "Export" }).click();
    expect(await amounts(await one)).toHaveLength(1);
  });

  await test.step("open the document and delete it", async () => {
    await tab(page, "Documents");
    await page.getByRole("link", { name }).click();
    // pdf.js drew the original (an untouched canvas is 300 wide).
    await expect.poll(() => page.locator('canvas[aria-label="Page 1"]').evaluate((c: HTMLCanvasElement) => c.width)).toBeGreaterThan(300);
    await page.getByRole("button", { name: "Delete document" }).click();
    await page.getByRole("dialog", { name: "Delete this document?" }).getByRole("button", { name: "Delete" }).click();
    await expect(page).toHaveURL(/\/documents$/);
    await expect(page.getByText("No documents yet")).toBeVisible();
    await tab(page, "Transactions");
    await expect(page.getByText("No bookings yet")).toBeVisible();
  });

  await test.step("sign out", async () => {
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/signin$/);
    await page.goto("/transactions");
    await expect(page).toHaveURL(/\/signin$/);
  });
});

test("an account that is not allowed gets no session", async ({ page }) => {
  await signIn(page, "beat");
  await expect(page).toHaveURL(/\/signin\?error=AccessDenied$/); // refused by the allow-list, not broken
  await expect(page.getByRole("alert").filter({ hasText: "Sign-in failed" })).toBeVisible();
  await page.goto("/transactions");
  await expect(page).toHaveURL(/\/signin$/);
});
