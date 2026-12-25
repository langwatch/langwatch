# ADR-243: The cost strip estimates a draft online evaluation through LangWatchQL, cached by the normalised WHERE

**Date:** 2026-12-13

**Status:** Accepted

**Amended:** 2026-12-15: with `release_instant_evals_routed` on, a yes-or-no decision draft the judge would route is priced at the routed average (decision 7). 2026-12-16: a draft the judge router takes (the `llm_judge` route) is priced at the judge's own expected charge, so the estimate matches the charge on every route (decision 7).

> One line: `evaluations.estimateOnlineEvaluationCost` answers matched traces, judge calls and
> cost a day for a draft online evaluation. It counts as the viewer through LangWatchQL over the
> last 7 days, or the last 24 hours above 100,000 traces a day, caches each count for 5 minutes
> under the normalised WHERE, and the editor asks 800 ms after the last keystroke.

## Context

- The online evaluations editor (plan row 2.6) shows a strip under the query: how many traces it
  matches, how many judge calls that makes and what it costs a day. A broad query on a busy
  project can judge every trace, and the strip is where the writer sees that before saving.
- The monitor module already parses a draft and derives its match plan (`MonitorApi.describeQuery`,
  ADR-235 and ADR-239): the conditions of the WHERE, each with its text and kind, and the
  variables a call sends. The plan's statement always reads `FROM traces`.
- The analytics module owns LangWatchQL and the `traces` view. Any other module counts traces only
  through `AnalyticsApi`, which checks the statement against the caller's permissions and runs it
  inside a fixed wrapper (`executeLangWatchQLPass`).
- The strip is asked for while someone types. Counting a week of a busy project on every keystroke
  would put a full scan behind each character.

## Decision

1. **The evaluation module answers it.** `evaluations.estimateOnlineEvaluationCost` takes the
   draft's project, level, query, sample and engine (kind, model, prompt, question count). It
   needs `evaluations:view` and `traces:view`, and answers only while
   `release_online_evaluations_editor` is on for the project; off, it answers an issue and counts
   nothing.
2. **The monitor module judges the draft.** The estimate asks `describeQuery` for the plan. A draft
   that does not parse or is not valid answers the same issues the editor already shows, and
   runs no count.
3. **Every count runs through LangWatchQL as the viewer.** `resolveRunCaller` gives the viewer's
   protections, and each count is a `count` pass over `SELECT TraceId FROM traces WHERE <plan
conditions> AND <window>`, capped by the pass's LIMIT. Before each read the estimate calls
   `assertLangWatchQLWithinBounds`, so every read counts against the project's per-minute
   LangWatchQL limit like a member's run; a cached answer reads nothing and counts nothing. A
   refusal caused by the statement or the caller (`lwql_not_permitted` for content the viewer
   may not read, `lwql_rate_limited`, `query_scan_limit_exceeded`) is answered as issues on the
   query; a platform failure (5xx) is thrown. A batch
   plan's period conditions are left out; the window replaces them. At conversation level the
   statement groups the matches by the conversation id, so conversations are counted.
4. **The window follows the traffic.** The estimate first counts the project's traces in the last
   day, capped at 100,001. At or below 100,000 it counts the draft over the last 7 days and
   divides by 7; above, it counts the last 24 hours. A count past its cap (1,000,000 matches)
   reads as a floor (`isAtLeast`).
5. **The cache key is the normalised WHERE.** Each condition has its whitespace collapsed and
   its `--` comments dropped outside quotes, the list is sorted, and the key hashes it with the project, level, window length and a
   fingerprint of the viewer's protections. Counts live 5 minutes in Redis, shared by every API
   replica. A cache that cannot be read or written is a miss, never a failure.
6. **The call size is sampled once and kept apart from the count.** For an LLM judge or Instant
   Evals the estimate reads up to 20 matches' variables (the plan's own selections, or the
   captured input and output when it has none) as a `page` pass with eval functions off, so
   sizing never judges or pays for anything, and prices one call from their average size. The
   size is cached 15 minutes under the variables, not the conditions, so changing a filter recounts
   but does not resample. With no match, empty text, a variable that calls an app function (a page
   hydrates none) or a failed read, the call is priced at 4,800 bytes (about 1.2k tokens); that
   default is cached too, except after a failed read. At conversation level a call reads every
   turn of the conversation, so the size is multiplied by the traces a matched conversation holds
   in the window: one more count, over every trace whose conversation id is among the matched
   ones, divided by the conversation count, cached 5 minutes beside it. A failed turns read
   counts one trace a conversation. A turns count that reaches the count limit stops short of
   the real total, so the call is left unpriced rather than priced from a partial average. A
   rate limit hit by any read answers the refusal. **Amended 2026-12-24:** the same read takes the
   stored images and audio of the sampled traces (`langwatch.reserved.media_refs.*`), since an LLM
   judge reads them (ADR-238 decision 9). An image counts as 1,600 tokens at the input rate and a
   clip as 60 seconds at 32 tokens a second at the audio rate, at most the 8 files one call
   carries, and a kind the model does not read counts as nothing. Files the trace names by a public
   address, or in a message with no stored copy, are not counted.
7. **The price comes from the engine.** An LLM judge is priced at the project's own cost rule for
   its model (`ModelProviderApi.listCosts`), else its catalogue rate, through the same cascade
   (`ModelProviderApi.estimateCost`) the judge's real call is priced by, for the sampled text, its
   prompt and the judge's framing, with the judge's own token budget as the ceiling. A model
   neither names reads as unpriced, and so does every model while the rules cannot be read,
   since a rule may name it. Instant Evals is priced at the hosted rate with its markup for the text and the
   question count, or, for a call the judge would route, at the routed average (below). Code and
   query engines cost nothing. Agent and specialised evaluators read as unpriced.
   - **A routed call is priced at an average.** With `release_instant_evals_routed` on, a draft that
     asks LangWatch Instant only yes-or-no questions is put to the judge's own routing rule
     (`EvaluationJudgeRouteChoiceService`, which asks `InstantEvalJudgeApi.routedSearchCall`). If it
     would route, the call costs 0.110 USD per million judged tokens at the markup, the average
     ADR-190 decision 13 records, with the text counted once per question as a routed run counts
     it. The answer's basis is `routed_decision_average` and the strip says "average rate". Every
     other call, and a routing read that fails, keeps the decision rate.
   - **A draft on the `llm_judge` route is priced from the judge's own legs** (Sergio, 2026-12-16:
     the estimate shows values consistent with the charge). With `release_instant_evals_judge_router`
     on, a draft on LangWatch Instant (preview) (the written model id, which the judge router also
     takes) that runs on LangWatch's model goes to the `llm_judge` route (ADR-190 decision 10), and
     a run is charged the summed cost of its legs at the markup (ADR-190 decision 3). The estimate
     asks `InstantEvalJudgeApi.routedJudgeEstimate`, which plans the call on the route table and
     prices the legs sent first (the gate, the primary and its pair) at the table's prices. It
     sums and marks them up with the charge's own functions (`instantEvalSpentCostUsd`,
     `instantEvalPriceUsd`), so the markup and the nano-USD rounding are the charge's. The basis is
     `routed_judge_price` and the strip says "priced at the expected charge on LangWatch Instant
     (preview)".
   - **Each question goes with its kind.** The editor sends `questionKinds`, and the judge plans
     each kind as the charge does. A kind the table does not route sends the whole call down the
     single classifier call (ADR-190 decision 5), so the estimate keeps the decision rate for it.
   - **What the price leaves out.** An LLM leg counts its prompt and an output allowance of 256
     tokens a question; ADR-190 records reasoning legs writing 508 tokens at p90 and up to the
     1,100-token cap, so an LLM first leg can be priced low. The estimate also leaves out an
     escalation and a gated plan's hard branch, which the judge sends to a dearer backend instead
     of the primary. A call the judge finds hard is charged more than shown. Closing this gap by an
     expected share from the route pricing measurement is open for the product owner.
   - **The editor says what is asked.** The draft's engine carries `isYesNoOnly`, since the estimate
     gets a question count and not the questions. Absent, the call is priced as not routed.
   - **No price is cached.** The cache holds counts and sizes, and the route is read on every ask,
     so a flag change reprices a cached draft at once.
8. **A batch draft is described with a nominal schedule.** The monitor module asks a batch for
   its schedule; the estimate supplies a daily one, since its own window replaces the period.
9. **The debounce is the editor's.** The contract exports `ONLINE_EVALUATION_ESTIMATE_DEBOUNCE_MS
= 800`; the editor asks that long after the last change and drops an answer to an older draft.

## Rationale / Trade-offs

Counting through LangWatchQL keeps the evaluation module out of the trace tables and makes the
count obey what the viewer may read: a viewer who may not see captured input cannot learn how
many traces contain a word by typing it into a draft. The price of that is the policy check on
each count, which is small next to the scan.

Caching by the normalised WHERE, not by the query text, means a draft that only changes its SELECT
list or its line breaks reuses the count. Putting the protections in the key keeps a count from
crossing to a viewer who sees less.

The 24-hour window above 100,000 traces a day bounds the scan of a busy project to one day while a
quiet one is averaged over a week, where a single day would swing with weekends.

The conversation count groups by the same conversation id expression the trace module uses, so a
trace with no conversation id is not counted at conversation level. A conversation evaluation runs
once per conversation end, so the call count matches what it will run, not how often a
conversation is extended. The call reads the whole conversation, so sizing it per trace priced
one turn of it; the turns count scales the sampled trace to the conversation. Turns outside the
window are not counted, so a conversation that started before the window is still sized short.

A cache read or write that takes more than 250 ms counts as a miss, because the shared Redis client
retries without a limit and a stalled cache must not hold the strip.

A routed call's cost varies: most calls stop at the first answer and about one in ten asks a second
model. The 0.15 USD per million that bounds a routed run or query was rejected as "at most",
because nothing stops a single judge call there. The call's true worst case was rejected because it
counts every fallback at its longest answer, tens of times the usual cost, which would hide what a
day costs. The average can be low for very short or very long texts, and leans high for several
questions, where the first model may read the text once.

Pricing reads the project's cost rules because the judge's real call is priced by them: a
project with a negotiated or self-hosted rate would otherwise see the catalogue price, and a
model only the project names would read as unpriced. It does not apply the daily cap, which
would make the strip depend on a setting outside the draft. The cap's per-call mean
(ADR-241) is kept per saved monitor and day, so a draft has none to read; the editor can show a
monitor's cap beside the estimate without changing this read.

## Consequences

- The editor can show the strip without another round trip to describe the query.
- A draft over content the viewer may not read shows the refusal instead of a count.
- Each first ask for a draft costs up to four LangWatchQL reads (traffic, count, sample keys,
  sample rows), five for a conversation-level judge (the turns count), each counted against the
  project's rate limit; a repeated ask within 5 minutes costs none.
- The ClickHouse suite runs the estimate's statements inside the pass wrappers the contract
  describes, not through the LangWatchQL policy, since evaluation does not install analytics in
  its tests. The policy judges each statement when it runs, and a refusal reaches the editor as
  an issue.

## References

- Spec: `modules/evaluation/specs/online-evaluation-cost-estimate.feature`
- ADR-235 and ADR-239 (match plan), ADR-238 (online LLM judge), ADR-240 (Instant Evals questions),
  ADR-241 (daily cap)

**Own decision model.** A draft that runs on the organization's own decision model is left unpriced (`unpriced`, with the call's input tokens), never at the hosted rate: its provider bills it, not LangWatch. The strip says so, and a project with no decision model shows no cost for one.
