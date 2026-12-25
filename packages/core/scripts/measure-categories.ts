// Does the configured model beat the categoriser on your own held-out bookings? (AGENTS.md, issue #24)
//   bun scripts/measure-categories.ts bookings.jsonl
// One JSON object per line: {"amount": -1250, "counterparty": "...", "text": "...", "hint": null,
// "category": "food.restaurants"} (scripts/export-bookings.sql writes them). It SENDS the held-out bookings
// to the provider of FINANCE_LLM_*. Keep the file out of the repository.
import { inferenceFromEnv, inferenceTargetFromEnv } from "../src/inference";
import { categorySwitch, measureCategories, MIN_ANSWERED, MIN_MEASURED, MIN_PRECISION, type Labelled } from "../src/suggest";

const file = process.argv[2];
const inference = inferenceFromEnv();
const target = inferenceTargetFromEnv();
if (!file || !inference || !target) {
  console.error("usage: FINANCE_LLM_PROVIDER=... bun scripts/measure-categories.ts <bookings.jsonl>");
  process.exit(2);
}
const data = (await Bun.file(file).text()).split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l) as Labelled);
console.log(`Sending held-out bookings to ${new URL(target.baseUrl).host} (${target.model}).`);
const m = await measureCategories(inference, data);
const show = (r: { answered: number; correct: number }) => `${r.correct}/${r.answered} correct`;
console.log(`held out without a rule: ${m.heldOut} (at least ${MIN_MEASURED} needed)`);
console.log(`classifier: ${show(m.classifier)}`);
console.log(`model, on the ${m.model.asked} the classifier leaves open: ${show(m.model)} (needed: ${MIN_ANSWERED} answers, precision ${MIN_PRECISION} and the classifier's)`);
console.log(m.passed ? `PASSED. Set FINANCE_LLM_CATEGORY_SUGGESTIONS=${categorySwitch(target.provider, target.model)}` : "NOT PASSED. Category suggestions stay off.");
process.exit(m.passed ? 0 : 1);
