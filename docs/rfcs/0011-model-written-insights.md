# RFC 0011: Model-written insights from computed aggregates

- Status: Rejected (2026-12-25)
- Author: AI-drafted (Claude Code), for maintainer review
- Date: 2026-12-24
- Roadmap issue: #25 (closed with the deterministic half; reopen it or open a new one for this)
- Milestone: 0.8

## Summary

The configured model (RFC 0006) may word up to three sentences about one month. It receives only
the month's computed facts: no booking, merchant, counterparty, account or name. A sentence that
cites a number outside the evidence of its fact is discarded. The deterministic facts stay on
screen and are complete without any model. The feature is off by default, has its own opt-in, and
is switched on for a model only after that model passes an evaluation.

## Motivation

ROADMAP 0.8 reads: "Model-written insights fed only computed aggregates; claims citing numbers
outside the evidence are discarded". The first half of issue #25 exists:
`packages/core/src/insights.ts` computes `Fact` records (`computeAggregates`), and `acceptInsights`
checks text against them. `GET /v1/insights` serves the facts. Nothing calls a model, and nothing
calls the check outside its tests.

The facts are already readable sentences. A model can at most word them better or pick what matters
most. If it cannot do that measurably (see Evaluation), doing nothing is the right outcome.

## Design

### One source of facts

Today the Insights page does not show all the server's facts. `factsWithEvidence`
(`packages/web/src/lib/insights.ts`) replaces `spend.vs-baseline` and `category.change.*` with its
own comparisons, and `usualMonths` picks other months than the server does when history is short. A
model fed the server's facts could then contradict the screen.

Before any model call, the comparison moves into core: one function returns the facts that the page
shows and that the model receives. This is a change without a model and ships first. Model text is
offered for complete months only; a running month changes daily and is pro rata.

### What is sent

The `system` text is a fixed prompt. The `prompt` is this JSON and nothing else:

```json
{ "month": "2026-11",
  "baselineMonths": ["2026-10", "2026-09", "2026-08"],
  "facts": [ { "id": "spend.total", "statement": "Spending in 2026-11 was CHF 2100.00." } ] }
```

The `statement` strings carry the numbers, so `numbers`, `percents` and `counts` are not sent
separately. There are at most about eight facts. Category names come from the preset in
`categories.ts`; `computeAggregates` skips unknown ids, so no text typed by a person or printed on a
document can reach the model. Not sent: bookings, texts, merchants, counterparties, account
numbers, names, household or user ids, booking counts, balances, budgets, goals, holdings.

A builder function returns the payload, and a test asserts its exact keys. Widening the payload
(budgets, merchants, history) needs a change to this RFC.

The answer schema, within the `JsonSchema` subset of the adapters:

```
{ "sentences": [ { "factId": <enum of the sent ids>, "text": string } ] }
```

### Scope and consent

Figures differ by viewer: a member sees shared rows and their own private ones (RFC 0001). The
worker acts for no person and sees every row, so it must apply the visibility filter itself. There
are two scopes:

| Scope | Rows | Needed to send |
|---|---|---|
| shared | `private_to is null` | the household's insights switch |
| personal | shared and that member's private rows | the household's switch and the member's own |

- The request computes both payloads. Where they are equal, the member uses the shared text. Where
  they differ and the member has not opted in, the member sees no model text. Showing them the
  shared text would put figures next to the page that do not match it.
- Another member's private rows are never in a payload. `netSpending` must accept "no viewer" for
  the shared scope, so that a private payback nets nothing there. `receipt_parts` already counts a
  split only when receipt and booking have the same privacy.
- Both switches are new and separate from the document opt-ins of RFC 0006, whose dialog speaks of
  text and images of documents, and both are off by default. The dialog names the provider's host
  and says that monthly totals per category and income are sent.
- A function `llm_insight_allowed(household, user)` answers for the worker, as `llm_file_allowed`
  does for documents. When unsure, no. It is asked before the job is claimed and again before the
  call. `jobs.claimLlm` today admits only jobs with an allowed `fileId`; it gets a second branch for
  `kind = 'insights'`, and the payload holds scope and month, never figures (`jobs` has no RLS).
- Withdrawing a switch deletes the texts it covers, and nothing cached is shown while it is off or
  no provider is configured. What was already sent cannot be taken back.

### Verifying claims

The host checks every sentence; a failing one is dropped, never repaired or retried.

1. `factId` is one of the sent facts. One sentence is about one fact.
2. `acceptInsights` with that fact: every number occurs in the fact with the same unit, no sign, no
   quantity words, no direction word the statement does not carry, only the aggregate's months.
3. New: a preset category name in the text must occur in the fact's statement.
4. New: a short list of refused wording: causes ("because", "due to"), advice ("should"),
   superlatives and history claims ("record", "ever", "usual" unless the statement says it).
5. New: at most 200 characters, ASCII letters and punctuation only, English only.

Checks 1, 3 and 5 matter because the current gate checks numbers, not prose. Run against
`insights.ts` on synthetic figures, it kept all of these:

| Sentence | Why it is wrong |
|---|---|
| "Food was CHF 1500.00." (fact: Housing) | the number belongs to another category |
| "Spending was not above CHF 400.00." | negates the fact |
| "Housing was CHF 1500.00, probably because of a holiday; cut it." | invented cause and advice |
| "Die Ausgaben haben sich verdoppelt: CHF 2100.00." | quantity wording in another language |
| "Spending of CHF 2100.00 was a record low." | history claim the fact does not make |

The new checks still do not make prose provably true: negation and unlisted wording pass. That is
why the computed facts stay visible, the text is labelled, and adoption depends on measured error.

The check also runs when a cached text is read, so a stricter gate applies to old texts.

### Caching and cost

One new table (next free migration), written by the worker:

```
insight_texts(household_id, user_id null, month, digest, provider, model, prompt_version,
              sentences jsonb, discarded int, created_at)
unique (household_id, user_id, month) nulls not distinct
```

Row-level security follows the `settings` policy: rows with `user_id` null are the household's,
others their member's alone, plus the worker policy. A membership's end deletes its rows.

- `digest` is a hash of the canonical payload and `prompt_version`. A text is shown only while its
  digest, provider and model match what the request computes now. A new upload, a corrected
  category or a changed privacy setting therefore hides the old text by itself; a change of privacy
  also deletes the household's texts.
- Generation is on demand: opening a complete month with no matching text queues one job per scope
  and month, unless one is queued. The page never waits for it.
- An answer whose sentences are all discarded is stored as empty, so the same digest is not tried
  again. `BadAnswer`, `Busy` and `Unavailable` behave as in RFC 0006.
- At most three generations per scope and month per day, so repeated re-categorising cannot run up
  a bill.
- One call is roughly under 1,000 input tokens. `maxTokens` is 2,000, which also covers a model
  that thinks before it answers. A household with two members causes at most three calls per month
  and changed figures. Token counts from the provider are logged, without content.

### Evaluation before adoption

The layer above is the fixed sentences, and the model is kept only if it beats them (AGENTS.md).

- `packages/core/scripts/measure-insights.ts` generates synthetic month tables (seeded; held out
  from prompt writing), runs the real payload builder, adapter and gate, and writes each fixed
  sentence next to the accepted model sentences. No real figure is needed or sent.
- At least 200 months, including edge cases: one baseline month, refunds, overspending, no income.
- A person judges the accepted sentences and compares months blind (order shuffled).
- Proposed bar: no false claim among accepted sentences; at least 80 % of sentences accepted;
  the model's version preferred in at least 60 % of months.
- As with category suggestions, the operator sets `FINANCE_LLM_INSIGHTS=provider:model@prompt` to
  the value the script prints. Another model or prompt is off until measured. The script cannot
  judge truth, so it prints the value only after the judgements are entered.
- CI keeps an adversarial corpus of sentences that must be dropped, starting with the table above,
  and extends the existing fuzz tests to the new checks. No live model in CI.

### UI

- Insights page only; the Overview keeps its computed sentences.
- A block "Summary" above "What happened", with "Written by <model> from the totals below" and up to
  three sentences, each linking to its fact's bookings. The fact list is unchanged.
- No text, pending, rejected, switched off or provider down all look the same: no block, no spinner,
  no error. A pending text appears on the next visit.
- The household settings page gets the two switches next to the document ones, with an example of
  the exact JSON that is sent.
- Targets of at least 44 px, works at 360 px, no motion on arrival.

## Security and privacy

Aggregates are not anonymous. Income in one month is often one person's salary, and a category with
one booking is that booking's amount. With a hosted provider these leave the machine; the consent
text says so. Prompts and answers are not logged. The answer is untrusted data: schema-checked,
gated, rendered as plain text, with no tools and no path to a booking. The new table holds text
derived from figures the reader may already see; the scope rules and RLS above keep a personal
text from other members. No real document or personal data is needed for tests.

This departs from RFC 0006 in one point: its output "lands in review". Here nobody reviews a
sentence before it is shown, because it changes no data. Accepting this RFC accepts that.

## Alternatives considered

- **Send bookings or merchants** for richer text. Contradicts the milestone and #25.
- **Placeholders**: the model writes "{food.amount}" and no digits, the host fills them in. Binds
  numbers to facts by construction and allows sentences about several facts. It needs a new fact
  shape and still cannot check prose; worth it if one fact per sentence reads no better than the
  fixed text.
- **The model only selects and orders facts.** No false claim possible, but then it writes no
  insight, and a sorting rule would likely do as well.
- **A second model as judge.** Doubles cost, and the judge is as unproven as the writer.
- **Generate after every categorise run.** Spends calls on months nobody opens.
- **One household-wide text including private rows.** Leaks private totals to other members.

## Rollout and compatibility

Three steps, each its own PR: facts move into core (no model); payload builder, stricter gate and
measurement script; table, switches, job and UI. All additive; existing instances see no change.
Unsetting `FINANCE_LLM_INSIGHTS` or the provider hides the texts; the table can be left or emptied.

## Open questions

Decisions for the maintainer, each with the proposal above:

1. **Consent.** A separate insights opt-in, or reuse the RFC 0006 switches with new wording?
   Proposed: separate.
2. **Private figures.** Personal texts for members who opt in, or shared-scope text only and none
   for members with private rows? The second is much simpler. Proposed: personal texts.
3. **One fact per sentence, or placeholders** for sentences that connect facts? Proposed: one fact,
   measure, and drop the feature if it does not beat the fixed text.
4. **Show without review**, labelled, although checks cannot prove prose true? Proposed: yes, with
   the facts always beside it.
5. **The bar for adoption**, and who judges. Proposed: the numbers under Evaluation, judged by the
   maintainer.
6. **Language.** English only, as facts and gate are; German needs its own word lists and
   evaluation. Proposed: English only.

## Decision record

Accepted by the maintainer (2026-12-24): a separate insights opt-in; one fact per sentence, shown
without review and labelled, dropped if not better than the fixed text; the proposed adoption bar
(200+ synthetic months, no false claim accepted, 80% accepted, 60% blind preference, judged by the
maintainer; English only). Other open decisions take the proposed option.

## Rejected (2026-12-25)

Built and reviewed, then dropped by the maintainer. A word-list check let a model swap figures
within a sentence. A check strict enough to stop that leaves a model almost no room to reword, so
it could not have met the bar of being preferred over the fixed text. The fixed sentences stay.
