# UI rework and insights: design plan (v4)

Status: draft for review. Nothing is built for production; one clickable prototype exists in
`docs/superpowers/prototype/glass.html` (invented data, single file, open it in a browser).
Date: 2026-12-18. v4 removes the pointer-following light, makes Bookings and Documents real data
tables, and adds a document page for every document kind (sections 4, 5.2 and 5.3). v3 replaced the
"no shadows, one surface" visual rules of v2 with the dark glass direction you chose, and settled the
period selector, the Overview layout and chart honesty. The brief
is: **rework the whole UI to be modern, clean and polished, following UI/UX best practice, and add
insights and visualisation as part of it.**

## 1. Brief

- **Subject:** self-hosted personal finance for a Swiss household. Statements in, answers out.
- **Audience and context:** one to a few adults, mostly on a phone, usually for a minute ("was this
  month normal?"), occasionally at a desk to review documents and categorise.
- **Primary job of the product:** make the state of the money legible in seconds, and make the few
  chores (review inbox, upload, categorise) fast and calm.
- **What "clean" means here, made testable (v3):**
  1. One idea per screen region; if two things compete, one is removed or demoted.
  2. **One glass level.** Panels are translucent and sit directly on the ground; no panel inside a
     panel. Inner structure is hairlines and space. Glow and grain are the only decoration and are
     kept low: a panel's edge light never exceeds 75 % alpha, grain stays at or under 8 % overlay.
  3. Two radii (12 controls, 22 panels), one hairline colour, **one hue** (Signal) for data and
     action; status colours only beside a word.
  4. Every number has one obvious place to be read, aligned, in one typeface. The same sentence never
     appears twice on a screen.
  5. Nothing moves unless the movement says what changed. **The pointer never lights or moves
     anything that cannot be clicked** (no flashlight, no hover on panels or static rows).

## 2. Findings that shaped this plan

- The current UI is already tidy, built on Tailwind v4 tokens, with a measured single data hue.
  Its weakness is **structure, not colour**: every section is a bordered rounded card, six
  top-level tabs on mobile, system font only, charts are plain bars. The palette work in
  `globals.css` is valuable and stays.
- The UX tool's generated system (landing-page pattern, handwritten font, navy SaaS palette) does
  not fit a household finance app and was **rejected**. Its useful outputs: the style fit
  (Minimalism and Swiss style), and the chart table below.
- **Chart table says a Sankey is wrong for a mobile-primary context** and carries conditional
  accessibility risk. v1 of this plan made a Sankey ribbon the hero. That is **withdrawn**; the hero
  is now a single part-to-whole bar (section 6) that works at 360 px. A Sankey stays an optional
  desktop-width extra, not part of the first release.
- Mobile nav best practice is five or fewer bottom tabs; the app has six (Upload and Settings
  compete). The IA below fixes that.
- Constraint kept: no network fetch in `next build`, so any webfont is self-hosted.

## 3. Information architecture

| Today (6 tabs) | Proposed (4 tabs + 2 utilities) |
|---|---|
| Overview | **Overview**: this month at a glance, review inbox, latest bookings |
| Spending | merged into **Insights**: categories, budgets, goals become sections of it |
| (new) | **Insights**: the month's facts, charts, budgets, goals |
| Transactions | **Transactions** |
| Documents, Upload | **Documents**: Upload becomes its primary action (a sheet), not a tab |
| Settings | utility in the header (account menu), not a tab |
| Review | utility: reached from the Overview banner and Transactions filter, keeps its route |

Decision: Spending merges into Insights, Upload becomes a button (section 11).

### 3.1 Period selection (settled)

One shared `PeriodControl` in the page header of Overview, Insights and Bookings. Documents is not
tied to a period (a document is filed by upload date, not by month).

| Aspect | Rule |
|---|---|
| Unit | A calendar month. Year and range views are an Insights extra, later |
| Default | The **last complete month**, never an unfinished one: a partial month always reads "low" and teaches the wrong lesson |
| Current month | Selectable and labelled "so far, day 17 of 31". "Usual" is pro-rated by days elapsed; fixed costs such as rent are not pro-rated |
| Control | `‹ November 2026 ›` stepper plus a picker. Prev is disabled before the first month with a document; next is disabled after the current month |
| Picker | A month grid for the year, a dot on months that still have bookings needing a category, "Last complete month" and "This month so far" shortcuts. Keyboard: arrows move, Escape closes and returns focus |
| State | In the URL: `?m=2026-11`. Absent means the default. Deep links and back work; it survives navigation between Overview, Insights and Bookings |
| Everything follows it | Hero figure, usual baseline, categories, balance chart, facts, bookings list. The "usual" baseline is the mean of the three previous complete months (the following three when fewer than three exist) |
| Empty month | Says so and what to do ("No documents cover October. Upload a statement"), never a zero-filled screen |
| Not in v1 | Custom date ranges, week or day grain, comparison to the same month last year as a selector (it is a fact, not a control) |

Reasoning: the household question is monthly, statements arrive monthly, and a calendar month needs
no explanation. A free range control adds a calendar widget, validation and a hundred states for a
question nobody asked.

## 4. Design tokens

Colour keeps the existing Signal hue and its validated lightness. Dark is the primary theme; light
is a first-class equal, not an inversion.

| Role | Dark | Light | Notes |
|---|---|---|---|
| Ground | `#060A10` | `#E9EFF3` | page behind the glass |
| Panel | `rgba(14,21,30,.52)` + 22 px blur | `rgba(255,255,255,.55)` + 22 px blur | translucent; legible because text sits on the tint, not on the raw backdrop |
| Hairline | `rgba(255,255,255,.075)` | `rgba(10,25,40,.09)` | the one divider and panel border |
| Ink | `#EAF0F5` | `#101820` | text and figures |
| Quiet | `#8F9CAB` | `#556270` | 6.3:1 on panel in dark, 5.9:1 in light |
| Signal | `#34A1BF` (text `#6CC4DD`) | `#178EAC` (text `#0E6F8A`) | text steps chosen to clear 4.5:1 |
| Good, warn, bad | `#5CC8A1`, `#E8A85A`, `#E0776B` | `#17785A`, `#9A5A0C`, `#AB3E31` | always beside a word or sign |

Measured in the prototype: every text pair at or above 4.5:1 in both themes; primary button text
4.6:1 in light.

**Glass, glow and grain (settled look).** Three layers, all behind or on the edge of content, all
**static** with respect to the pointer:
1. **Ambient glow**: two fixed blurred radials of Signal in the corners of the ground.
2. **Edge light**: each panel has a fixed hairline gradient on its border, brighter toward the top,
   plus a faint inner tint. Pure CSS.
3. **Grain**: an SVG `feTurbulence` noise tile as a fixed overlay at about 7 % with `overlay` blend,
   `pointer-events: none`. No image request.
**Pointer feedback (settled, v4):** only controls and rows that can be clicked react to the mouse:
buttons (a small lift and glow), chips, segmented controls, nav items, sortable table headers and
clickable table rows. Panels, static lists and text do nothing. There is no pointer-following light
(it was tried in v3 and removed). Touch devices and `prefers-reduced-motion` get no lift.
Rules: no more than ten glass panels per screen (backdrop blur cost), checked on a mid-range phone.

Type: self-hosted variable face via `next/font/local`. Candidates, all OFL-1.1: Geist, Figtree,
Schibsted Grotesk, Hanken Grotesk, IBM Plex Sans; pick by rendering the real Overview at 360 px.
Scale: 12 meta (floor, including chart axes at their rendered size), 14 secondary, 16 body and
inputs, 20 section title, 24 page title, 46 hero figure. Hero uses proportional figures, columns use
tabular. No all-caps labels, no eyebrow above headings.

Space on an 8 px grid. Targets at least 44 px (measured in the prototype). Motion durations: 120 ms
state, 240 ms enter, 160 ms exit; the hero count-up and bar grow about 650 to 800 ms, once per month
change.

## 5. Screens, reworked

| Screen | Rework |
|---|---|
| Overview | **Answer, then why, then what to do** (section 5.1). Five panels, no more |
| Insights (new) | Spending this year against last, savings rate against the goal, every category against usual, income sources. Fact list with evidence links |
| Transactions | A **data table** (section 5.2): search, filters, sortable columns, selection, pagination, export |
| Transaction detail | Single column facts, category as a tappable row opening a sheet, reimbursement as its own section |
| Review inbox | One booking at a time with the three likely categories as large choices, progress as "12 left" |
| Documents | A **data table** (section 5.2) of every kind of document; Upload is the primary button, opening a sheet with drop zone and camera/file choices |
| Document detail | A page of its own for every kind of document (section 5.3): the original with what was read drawn on top, and the data beside it |
| Settings | Grouped list, tokens and shortcut as sections, destructive actions confirmed in a sheet |
| Sign-in | Centered, one button, brand mark |

### 5.1 Overview information layout (settled)

The one question is "how am I doing this month?", so the answer leads and everything else is
subordinate. Reading order is the visual order:

```
1  HERO (8 of 12)                       2  INSIGHTS (4 of 12)
   Spent in November                       three sentences, each built from the
   CHF 5'082.00        (46 px)              numbers and citing its evidence
   About usual. Groceries rose most.        ("Based on 21 bookings in Groceries")
   [====spent=======|usual     ] income
3  WHERE THE INCOME WENT (5)            4  BALANCE (7)
   donut of four parts + labelled rows     line, scale labelled, table fallback
5  WORTH A LOOK (12)
   bookings needing a category (action) · the two biggest movers against usual
```

- **Hero** carries one figure and one sentence. The meter shows spent against the usual-month tick
  and the income; the three keys beneath it are the only other numbers.
- **Insights** never repeats the hero sentence. They are drawn from `Fact` records (PR 48) and each
  cites how many bookings it rests on, so a person can check it.
- **Balance is demoted** from hero to supporting evidence: a balance can rise because of a bonus while
  spending ran hot. Spending against usual is the better first answer.
- **Worth a look** is the only place that asks for action. The review count is a quiet row with one
  button, not a banner.
- Removed from the first prototype: income-sources table (moved to Insights), category columns,
  latest-bookings list (Bookings owns it). Seven panels became five.

### 5.2 Data tables (settled in the prototype)

Bookings and Documents are tables, not styled lists. Shared behaviour:

| Aspect | Rule |
|---|---|
| Structure | Real `<table>` with a caption, `scope="col"`, sticky header and a sticky total row; the table scrolls inside its panel, the page never scrolls sideways |
| Sorting | Click a header; shift-click adds a second key (numbered). `aria-sort` is set. Date and amount sort descending first, text ascending first |
| Search | Words must all match (name, category, account, month, weekday, amount). `>100` and `<20` filter by size. Matches are highlighted, results announced in a live region |
| Filters | Bookings: direction, category, account, amount range, in a panel with a count badge and removable chips. Documents: status and kind as segmented controls |
| Scope | Bookings: this month or all time. Documents: not tied to a period |
| Selection | Checkbox per row, page select with an indeterminate state, "select all N". Bookings: a floating bar with Categorise and Export. Selection clears when the scope changes |
| Grouping | Bookings sorted by date show day headers with the day's net total (optional) |
| Paging | 25, 50 or 100 rows per page with "1–25 of 454". Production pages on the server; this is not virtualised |
| Density | Comfortable (56 px rows) or compact (40 px). Columns can be hidden |
| Keyboard | Arrows, Home and End move between rows, Space selects, Enter opens, `/` focuses search, Escape clears it |
| Phone | The first two columns stay pinned while the rest scroll; tap targets stay at 44 px |
| Empty | Says why and offers the fix ("Clear filters", "Search all time"), never a blank table |
| Export | CSV of the filtered rows or the selection (needs a download handler in production) |

### 5.3 Document page (settled in the prototype)

One route per document, the same layout for every kind, modelled on today's `documents/[id]` with
`Review`: the **original on the left with a box over each thing that was read**, the **data on the
right**. Clicking a box selects its row and clicking a row selects its box; the page changes if the
row is on another page of the original. Boxes are focusable buttons.

Right column, top to bottom: headline figure and kind-specific facts; **Checks** (the document's own
totals, ✓ or ✗, with expected and read values when a check fails); **what was read** (bookings for
statements, lines for receipts, fields for the rest); a note on how the document is counted; file
details (file, upload, size, parser version) behind a disclosure. A banner appears when the status is
not Reconciled.

Statuses are the real ones: **Reconciled**, **Needs review**, **Failed** (and Parsing). The project
rules hold on the page: a document that does not reconcile **creates no bookings** and says so; a
receipt or any document that confirms an existing booking is **evidence, never a new booking**
("Show the booking" jumps to it); a photo read by OCR waits for the person to confirm it.

| Group | Kinds | What is read, and the check |
|---|---|---|
| Bank | Account statement, card bill, depot statement, camt.053 | Bookings; opening plus movements equals closing; booking count; card bill total |
| Receipt | Receipt photo | Lines, total, merchant; lines add up to the total; matches an existing booking; low-confidence amounts are boxed dashed |
| Income | Salary certificate (Lohnausweis) | Ziffer 8 gross, 9 contributions, 10.1 pension, 11 net; gross minus deductions equals net |
| Tax | Tax return, tax assessment, pillar 3a certificate | Taxable income; parts add up to the total due; contribution within the legal maximum. Evidence only, the payment is counted on the account statement |
| Insurance | Health insurance premium, health insurance benefits, household insurance | Premium parts and total; franchise, the 10 % share and the reimbursement add up to the billed total |
| Other | Anything unreadable | Failed, with advice (take it flat, upload the PDF) |

Phone: a Data / Document switch instead of two columns. The Documents table gets a kind icon, a Kind
column, a status in words and "what was read" per row. Real parsers exist today only for the Bank
group (and OCR receipts in PR 49); the other kinds need parsers and `PARSER_VERSION` bumps before
this page can show them, so they are future work, designed here so the page does not change.

Cross-cutting: skeletons shaped like the content (Suspense per section), empty states that say what
to do next, errors that say what happened and how to fix it, bottom sheets as native `<dialog>`
with focus trap, first-class dark mode, `prefers-reduced-motion` everywhere.

## 6. Insights and visualisation

What helps, ranked by the one job (answer "was this month normal, and why not?"):

1. **Fact list**: three to five sentences from `Fact.statement` (PR 48), each with an evidence link to
   the bookings behind it. Complete without any model text.
2. **Spent against usual (hero meter)**: one bar, one tick, three labelled values. Zero baseline.
3. **Month against usual (diverging rows)**: deviation from usual, capped at 60 %, sorted by size.
   Replaces the absolute dumbbell, which rent dominated.
4. **Part-to-whole (donut, four parts at most)** with direct labels and a rows table. Allowed here
   because there are four parts and they sum to income; more than five parts becomes a bar.
5. **Savings rate gauge** against a stated goal. One value against one target is the case a gauge is
   for; it always shows the number.
6. **Spending, this year and last**: two lines. **Balance**: one line.
7. Later: daily strip (needs `/v1/spending/daily`), fees per year (after PR 46), goal progress.

**Chart honesty rules (settled).** (a) Lines and bars only encode what the axis supports: **no area
fill under a line whose axis does not start at zero**, because the filled area then suggests a
magnitude that is not there. (b) A line chart whose axis does not start at zero says so in a note
under it ("The scale starts at CHF 16'000, not at zero"). (c) Bars always start at zero. (d) Curves
are monotone cubic so they never overshoot the data between two points (a salary jump must not dip
below the real balance first). (e) Glow is a decoration on the line and carries no data.

Not doing: 3D, a hue per category, tickers on every number, pie charts of more than four parts.

Every chart is SVG with `role="img"`, a label, keyboard focus and arrow-key reading of values, and a
real `<table>` one tap away; colour is never the only carrier of meaning. Axis text renders at 12 px
or more on a phone (the chart draws at its real width and redraws on resize, instead of scaling a
fixed viewBox). The final state is in the HTML; animation only enhances it.

## 7. Motion

There is no ambient pointer motion. One orchestrated moment: on first view of Overview and Insights the part-to-whole bar grows
segment by segment and the hero figure lands on its exact value (integer Rappen, snapped, never a
fraction). Everything else is quiet: no scroll-triggered fade on every section, and hover feedback only on things that can be
clicked (section 4). Meaningful motion is welcome: sheet open and close, month change redraws from the current
state, re-sorting rows, list-to-detail shared element.

Tool split, one owner per element: React `<ViewTransition>` for navigation (list row to detail,
month to month, type-keyed forward/back); the animation library for in-chart choreography. Reduced
motion renders the final state immediately.

Animation library: **Motion (MIT)** is the default, with `d3-scale` and `d3-shape` for geometry. It
has layout animation, scroll-linked animation, SVG path draw and a lazy bundle of about 5 kB
initial per its docs (to be measured in our build). Alternatives: Anime.js (MIT), or GSAP, whose
licence is a custom non-OSI "no charge" licence and needs your sign-off against AGPL-3.0-only (see
the licence review earlier in this session). Budget: at most 25 kB gzipped added on the routes that
animate, checked from `next build` output.

## 8. Architecture

- Server components fetch and shape data; static SVG rendered on the server; client islands are
  small and receive shaped props. Motion loads lazily inside islands only.
- Primitives first, in `components/ui/`: `Page`, `Section`, `Row`, `Stat`, `MonthSwitcher`,
  `Sheet`, `Button`, `Field`, `Empty`, `Skeleton`, `ChartFrame`. Compound components with shared
  context instead of boolean props; explicit variants; children over render props.
- Independent fetches in `Promise.all`; `React.cache` for shared lookups (categories); no inline
  component definitions; direct imports, no barrel files.
- Money stays integer Rappen end to end; formatting only at render. The browser never gets the
  backend token (existing proxy rule).

## 9. Delivery

Parallel writer lanes only after the foundation freezes, one worktree per lane, disjoint files.

| # | Slice | Depends on |
|---|---|---|
| 0 | Decisions (section 11) and a **clickable HTML prototype** of Overview and Insights at 360 px and desktop, light and dark, for you to approve the look before code | you |
| 1 | Foundation: tokens, font, primitives, new nav, month switcher; no screen redesign | slice 0 |
| 2 | Overview, Bookings data table, Transaction detail | slice 1 |
| 3 | Insights page and charts (needs PR 48 merged) | slice 1 |
| 4 | Documents table, Upload sheet, Document page (Bank kinds first; other kinds when parsers exist), Review, Settings, Sign-in | slice 1 |
| 5 | Motion and view transitions pass | slices 2 to 4 |
| 6 | Audit: accessibility, performance, visual QA | all |

Slices 2, 3 and 4 touch different files and can run as three parallel lanes. Verification per slice:
`bun run test`, `bun run typecheck`, `next build`, screenshots at 360 px, 768 px and 1280 px in
light and dark, keyboard-only pass, reduced-motion pass, contrast check, and the web interface
guidelines review of the changed files.

## 10. Risks

- Full rework is large; mitigated by freezing tokens and primitives first and shipping per screen.
- Merging Spending into Insights moves budgets and goals; existing links to `/spending` redirect.
- A new typeface changes figure widths everywhere; checked on the real screens before adopting.
- The document page promises kinds that have no parser yet (tax, insurance, salary); it must not ship
  showing a kind it cannot read. The prototype's documents, numbers and issuers are all invented.
- Data tables at 450+ rows need server paging and sorting; the prototype sorts in the browser.
- Motion library choice affects licence and bundle; measured, not assumed.

## 11. Decisions

Settled by you on 2026-12-18: dark glass look with a restrained glow and grain, no pointer-following
light, hover only on clickable things; Bookings and Documents as data tables; a document page with
the original and an overlay, for every document kind; prototype first. Settled in this version, for you to veto: period model (3.1), Overview layout
(5.1), chart honesty rules (section 6).

Still open:
1. **Motion library:** Motion (default). Glow and hover are plain CSS, so the library only affects
   chart choreography. GSAP needs your licence sign-off against AGPL-3.0-only.
2. **Information architecture:** merge Spending into Insights and make Upload a button (section 3),
   or keep six tabs. The prototype assumes the merge.
3. **Typeface:** self-host one variable face (shortlist in section 4), or stay on system sans.
4. **Performance budget for glass:** confirm the ten-panel cap and the 25 kB motion budget after
   measuring on a real mid-range phone; backdrop blur is the main cost.
