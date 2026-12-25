# The widget standard

Every dashboard widget follows these rules: first the card rules, then how a widget shows
missing data.

## Rules for every card

- **Get it in three seconds.** A busy manager understands the card at a glance: one big number,
  one comparison, a simple chart.
- **Rigour goes in the hover.** Sample size, intervals, provenance, definitions, method notes and
  coverage go behind the (i) or the hover. They never go on the card face.
- **No text walls.** No description line under the title, no footnotes, no generated sentences.
  A board has at most one short, specific headline.
- **Plain words.** Write "85% → 63%", never "-22.3 pts". Use no stats vocabulary.
- **Real names.** Use customer, topic, tool and model names. Never use codes such as t-07.
- **One time range per board.** A card's range never disagrees with the board's.
- **Numbers agree.** Two cards that show the same fact use the same window and the same rule.
- **Labels the product can derive.** Every label comes from data LangWatch has.
- **No invented ROI.** Show money value only when the project set value settings, and never as
  the headline.
- **4 to 6 cards a board.**
- **Every number opens its traces**, with the same filter.

## Missing data: the query reports it, the frame displays it

Every windowed LangWatchQL result carries a completeness report beside its rows
(`queryCompletenessSchema` in `modules/analytics/contract/src/analytics.lwql.ts`). Widget code
reads it from `LW.useChartQuery(...).completeness`. The widget never guesses coverage.

The widget frame (`ui/sections/dashboard-widget-frame.tsx`) watches every query the widget runs
and draws one of these states:

| State        | What the reader sees                                                                                                                                                      |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| loading      | A skeleton until a query first answers; "Slow query, still running…" after 5 seconds. See "Loading" below.                                                                |
| `no_access`  | What is withheld and who to ask, with a lock. See "No access" below.                                                                                                      |
| failed       | "Couldn't load", the reason, and Retry; the card title names the widget. Retry runs all the widget's queries again. Short faces show whole lines only.                    |
| `no_traffic` | "No traces in this period", naming what the query counts, and what sends it. See "Empty widgets" below.                                                                   |
| `missing`    | The setup view: "Needs <field>", what sends it, and "Ask Langy to help" when the board offers Langy.                                                                      |
| `partial`    | The widget's own card, with a clean face. The (i) says what is missing: "Total cost on 400 of 1,000 traces. No price for my-finetune-v2 (600 traces)." and "Add a price". |
| `complete`   | The widget's own card.                                                                                                                                                    |

A widget with several queries shows one state for all of them:

- A query refused because the reader may not see what it reads puts the widget in `no_access`.
- A query that fails before it ever answered fails the widget, once the frame has stopped
  retrying it. A refresh that fails keeps the rows on screen.
- `no_traffic` only when every query found no traffic. A query with no report (one that reads
  outside the period, such as "has this source ever sent data") leaves the card to the widget,
  so it can offer to connect the source. A query over another window (last week,
  for a comparison) may be empty while the main one is not, so it never empties the card.
- Otherwise the worst state wins: `missing`, then `partial`, then `complete`.

So widget code does not draw its own error, no-traffic or setup face. It draws its chart, and its
own loading state for a query that runs after the first answer.

## Loading: never a blank card

A board opens with every widget's queries in flight, and a blank card reads as broken.

- **A skeleton until the first answer.** The frame covers the card with a chart-shaped skeleton
  until any of its queries answers, then the widget draws its own card. A widget with no query,
  whose code reported an error, or whose code has loaded with no query open and no retry waiting
  (such as a query behind a tab), has nothing to wait for and shows none. Only the frame knows
  this, so it says so on each heartbeat; a query that opens later brings the skeleton back.
- **Slow says so.** After 5 seconds (`SLOW_WIDGET_LOADING_MS`) the skeleton says "Still
  loading…".
- **A refresh keeps the chart.** Once a query answered, a new run never brings the skeleton back.
  Retry starts the widget over, so it does.
- **So does coming back.** On a return to the board the card draws its last answer at once, faded
  under "Showing data from 10:42 · updating", until the new one lands. The page keeps the newest 100
  answers for 30 minutes, none over 2,000 rows, in memory only; one the server refuses is dropped.

## Empty widgets: say how to get the data

An empty card says what is not there and what sends it. The words are in
`model/dashboard-widget/widget-guidance.ts`.

- **No traffic.** In a project that never received a trace, "Send traces with the LangWatch SDK
  to fill this widget." and "Set up tracing", which opens the traces page. In a project that
  did, the period is quiet: the card offers no setup. Evaluations say they come from evaluators.
- **Setup view.** The field's own step, such as "Send user_id in the trace metadata with the
  LangWatch SDK." A trace field with no words of its own reads "Send <field> on your traces with
  the LangWatch SDK."
- **Several empty.** When two or more widgets on a board show no data (no traffic, the setup
  view, or no rows from any query) in a project that never received a trace, a board that offers
  Langy says how many and offers "Ask Langy to set this up", a draft naming them
  (`boardSetupDraft`). A quiet period is not a setup step, so a project with traces gets none.

A widget's hand-kept needs (`requirements` in the catalogue) keep only what no query can see,
such as a judge, a setting or a source to connect. A trace field the query reads is the query's
to report.

## No access: the board opens, the widget says what is withheld

A person who may not see some data still sees the board. The widget that shows that data keeps
its card, its title and its place in the grid, and its body says so. The server refuses a query
that reads a column or calls a function the person's role may not see, and names what they lack
(`missingGates` on each violation, `findLangWatchQLMissingGates` in the analytics contract). The
frame turns that refusal into this state. No widget handles it itself.

| State       | What the reader sees                                                                                                                                                 |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `no_access` | A lock, then what is withheld in plain words ("Cost figures are hidden for your role"), then who to ask ("Ask an admin of Checkout Agent if you need to see them."). |

- **It is not an error.** No red, no warning colour, no Retry, no error code and no query text.
- **Nothing leaks.** No figure, no chart, no column name. The card offers no Ask Langy, no
  "Edit with Langy", no alert and no report, because each would read the same data. "Edit code"
  stays only for a reader who may edit widgets (`analytics:update`).
- **The whole widget, not one column.** The server refuses a query as a whole, so a widget with
  one cost column among others is in this state. A widget with several queries is in it as soon
  as one of them is refused for access.
- **It comes first.** Before a failure, before "missing": a person who may not see cost is not
  told to retry, or to send cost.
- **It follows the reader, not the board.** The same board shows cost to a Member or a Lite
  member and this state to a Viewer, who does not hold `cost:view`.

The words are in `model/dashboard-widget/widget-access.ts`. Cost has its own line; any other
gate, such as captured input or output hidden by the project's data privacy settings, reads
"This data is hidden for your role".

## Export CSV: the rows the widget's queries returned

Every widget's menu has **Export CSV**, on a stored board and on a read-only From LangWatch
board, where the menu holds nothing else. One click downloads one file; there is no dialog.

- **The file is what the widget already holds.** The frame keeps each query's last result
  (`behavior/use-widget-query-records.ts`), and the export writes those rows. Nothing is asked
  of the server again, so a reader never exports a row or a column the widget could not show
  them. A widget the reader may not see has no export.
- **Every row the query returned, not only the rows drawn.** A widget that draws the top six of
  a query exports all the query's rows, up to the 10,000 one request may return. At that limit
  the reader is told rows may be missing.
- **One file for all the widget's queries.** The first column is `Query`, then the union of the
  queries' own column names, unchanged. A column a query did not return is empty on its rows.
- **Raw values.** Numbers as the query returned them: no "$", no "1.2K", no rounding. A missing
  value is an empty cell, never 0. Date and time columns are ISO instants in UTC
  ("2026-10-01T00:00:00Z"). A list or a map is written as JSON.
- **The period on every row.** `Period start (UTC)` and `Period end (UTC)` close each row, the
  end being the first instant after the period. A query that reads outside the board's period
  leaves both empty.
- **The name.** `{board}_{widget}_query-results_{from}_{to}.csv`, with the first and last UTC
  day of the period: `running-costs_spend_query-results_2026-10-01_2026-10-07.csv`.
- **For a spreadsheet.** The file opens with a UTF-8 byte order mark, and a cell a spreadsheet
  would run as a formula is neutralised (`@langwatch/csv`).
- **When there is nothing to give.** The item cannot be picked and says why: "Still loading",
  "This widget did not load" or "No data in this period". A widget with no query, a setup view
  or no access has no item.

The table and the name are written in `model/dashboard-widget/widget-export.ts`. A widget does
not yet declare a shaped table of its own (ranks, changes against the period before, lower
bounds): the file is its query results.

## Never show missing as zero

The chart kit is `@langwatch/charts` in widget code (`model/dashboard-widget/chartsLib`).

- **Sums.** A sum that can only grow once the rest arrives is a lower bound. A sum above 0 with
  some spans unpriced gets a "+" ("$830+"), and the hover says why. A cost sum that can reach 0
  reads through `costFigure` (`costParts` underneath). A sum behind an early return on a falsy
  total never shows 0, so it keeps `plus`, as does any other sum: both ask
  `isLowerBound({ completeness, field })`. A 0 sum with some spans unpriced shows
  "$0.00, some requests not priced", never "$0.00+". Nothing priced on a card or a per-source
  row shows "Not priced". The cost setup view for a card with nothing priced is deferred to
  langwatch/tasks#1263. Averages and rates never get a "+".
- **Unpriced cost.** Cost with no price is unknown, not $0. Pass `completeness.unpriced` to a
  `Leaderboard` (or `LwqlChart`): each model gets a "no price" row and "–" for its cost.
- **Averages.** An average divides by the rows that carry the field, so unpriced traces never
  pull a cost per trace down.
- **Buckets.** The report lists every bucket in the window, and empty ones have `n` 0.
  `mergeBuckets` merges them with the rows.
  - Each series declares its `kind`, `"count"` or `"measure"`. The default is `"measure"`,
    because it is the safe one.
  - A count over an empty bucket is a real 0.
  - A measure (a rate, an average or a percentile) over an empty bucket is a gap. In
    `AreaTimeseries` its area breaks, a faint dashed bridge joins the points either side, and
    the hover says "No data on Oct 7" or the widget's own words (`gapLabel`). A stacked area
    has no bridge.
- **Big numbers** never average in empty buckets: `averageOf({ rows, key, weight })` skips them.
- **A change in a total** (tokens), or in conversation length, compares the first full day with
  data with the last full day with data (`changeOver` in the template parts; hours and weeks
  alike), and the label says so: "last full day against the first". A figure beside the change is
  that last full day's. The window cuts today short until the reader's midnight, and often the
  first day. A day or a week may end up to an hour after the period does, for a period that ends at
  23:59, but never after its rows came in: a 23-hour day counts from 01:00. A refresh moves the
  period before its rows arrive, so `keepReading` holds the period and the time each set of rows
  was read with, and they are judged by those.
- **A usual level, and a flag for a low bucket** (requests), read whole buckets only (`wholeOf`):
  a day that has just begun is not a quiet one.
- **A rate or a percentile** reads its latest bucket (`latest`) and never waits for a whole one.
- **A problem flag that compares** the start with the end is raised only when two whole buckets
  exist (`comparable`). With fewer, the card shows no change either.
- **Formatting.** Nothing turns null, NaN or undefined into 0 on the way to the screen.
  `toNumber` keeps null, and the kit prints "–" for a value it does not have. One exception,
  under Cost coverage.
- **Nothing to show.** A source that sent nothing says so ("Nothing ran"), not "$0.00".
- **Cost coverage.** A row's cost counts as present only when the row carries a cost and no
  unpriced span. A project that sends no cost reads `missing` ("Needs total cost"), never $0.
  - Exception, until [tasks#1264](https://github.com/langwatch/tasks/issues/1264) is fixed: a
    per-source row on the running-costs card reads a null cost sum as $0.00 when its unpriced
    count is real and some trace is priced. Zero-rate spans store a null cost but are not
    counted as unpriced. The evaluations row keeps "–": its unpriced count is a constant 0.
- **Nothing to flag.** A widget whose job is to flag problems says so plainly when it finds
  none ("All costs priced", with a check), filling the card so it never reads as broken. The
  (i) says how much any whole-data widget checked: "Checked 1,880 traces in this period."
