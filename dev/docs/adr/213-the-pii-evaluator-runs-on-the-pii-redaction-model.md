# ADR-213: The PII evaluator and guardrail run only on the PII model, for paid organizations

**Date:** 2026-12-02

**Status:** Accepted (v2, 2026-12-08: a check over 1,000 characters is cut into small pieces, a throttled check waits for room, and gateway request and response guardrails give PII detection 15 s; v3, 2026-12-08: a piece the model already answered is answered again from Redis for an hour; v4, 2026-12-22: the evaluate API's guardrail mode answers `passed: false` for a PII check that errored; v5, 2026-12-25: a check with no payer is skipped, and a guardrail that is not paid for passes; v6, 2026-12-27: a check on a deployment with no model is skipped, and its guardrail passes; an online evaluation without the plan or the licence is skipped; v7, 2026-12-30: the simple check inside the process answers a check older than its price without a payer, and every check on a deployment with no model)

> One line: a `presidio/pii_detection` evaluation or guardrail check always runs on the LangWatch
> PII model through data-privacy's `evaluatePiiOnModel`, billed per character for paid
> organizations. Without a payer an older check runs a free simple check in the process. A new one is skipped with the reason, and a free plan gets an
> upgrade error. Presidio never answers a
> check, and every Presidio PII call that remains elsewhere logs at error and is counted.

## Context

- Strict trace redaction runs on the PII model for routed organizations and is priced per
  character (ADR-201). The PII evaluator and guardrail ran Presidio in langevals, so a check could
  miss what Strict redaction catches on the same text.
- The model answers the same exchange as langevals' Presidio evaluator: route
  `/presidio/pii_detection/evaluate`, body `{ data: [{ input }], settings: { entities,
min_threshold } }`, and a result with the findings and the anonymized text.
- The model's routing, breakers, split calls (ADR-207), usage log and spend recording live in
  data-privacy. Evaluation may only reach data-privacy through its `*Api`.

## Decision

1. **Two `DataPrivacyApi` operations.** `evaluatePiiOnModel` takes one text, the entities, the
   threshold, an optional request key and the caller's signal. It answers `answered` with the
   findings and the masked text, or `failed` with a reason, and throws `PiiModelPlanRequiredError`
   (`pii_model_plan_required`, 402) for an organization without a plan.
   `getPiiEvaluationAccess` tells the evaluator picker the same routing without a call.
2. **Routing is by the payer, then the plan.** On Cloud, the checks of an organization on
   `release_pii_redaction_model_free` (ADR-201) run unpriced, like its traces. With
   `release_pii_checks_need_payer` on, LangWatch pays for its traces only, and every organization needs
   an accepted price that can be charged; `release_pii_checks_unpaid` exempts one. A check without one
   answers `not_paid`, which evaluation turns into a skipped result, so a guardrail lets the text
   through unchecked. A check from before `PII_CHECKS_PAYER_SINCE` is answered by
   `evaluatePiiLocally` instead, free (v7): a saved evaluator is dated by its versions, a check
   without one by its online evaluation, else by whether the organization ran evaluators or guardrails
   before, refused checks included; calls to `/v1/pii` do not count and never get the simple check. An online evaluation whose
   first saved evaluator came with a later edit keeps its own date, and one turned into PII detection
   counts from that change. An older online evaluation or gateway guardrail moved to a newer PII
   evaluator keeps its age (`keepsPiiAge`), until it runs another kind of check. One made after the
   price never gets that mark, so moving a check cannot make it free. A check whose
   age cannot be read counts as older, so a failed read never lets a text through unchecked. Where the
   simple check can look for nothing a guardrail asks for, the check is an error, so the guardrail's
   own failure setting decides; what it did find always counts. Otherwise an organization whose active plan is not
   free is routed and priced. Self-hosted, the Enterprise licence routes it unpriced, as for Strict
   redaction. The model flag is not read for a check: it gates the trace
   redaction rollout, and a check without Presidio behind it has nowhere else to go.
3. **Never Presidio.** The breaker open, a timeout (the model's, or
   the caller's deadline, also while a full model keeps throttling the check), a refusal, an answer without a list of findings or a full
   slot queue all answer `failed`. Evaluation turns it into an error result
   (`error_type: pii_model_<reason>`), so a guardrail follows its on-error policy. Nothing is
   billed for a failed check. The evaluate API's guardrail mode has no policy of its own and
   answers `passed: true` for an evaluator that errors; for PII detection it answers
   `passed: false` (v4). A guardrail that is not paid for is skipped with `passed: true` there and at
   the gateway (v5): a price that was never accepted must not stop the caller's traffic. A guardrail call to a
   PII monitor that is switched off answers `skipped` with `passed: true`: that is a choice, not a
   failure. A guardrail call that names the evaluator (`evaluators/<slug>`) answers the same when it
   has guardrails and all of them are off, and the gateway allows the request. Only guardrail calls
   are skipped for that: a plain evaluate call runs the evaluator and is billed, whatever its monitors say.
   A deployment with no model has no price to ask, so the simple check answers every check there, new
   ones too, with or without the licence (v7). An online evaluation without the plan or the licence is
   skipped, never an error on every trace,
   with the reason `pii_model_plan_required`: errors would pause it, and it would not start by itself
   once it can run. A direct evaluate call still answers 402, so its caller reads what to upgrade. A
   model that is set up and fails still errors and blocks.
4. **Long texts are split, up to 1,000,000 characters.** A longer one is refused with
   `PiiTextTooLongError` (`pii_text_too_long`, 413), unless it is only whitespace, which passes
   with no call at any length. Trace processing refuses nothing: it redacts a
   span's, log record's or metric point's first 1,000,000 characters and stores `[TRUNCATED]` in
   place of the rest. Characters are UTF-16 code units (`text.length`) in the limit, the cuts and
   the bill, so an emoji outside the basic plane counts as two. Up to 1,000 characters is one call under the
   single-call breaker. A longer text is cut by ADR-207's rules into pieces of at most 1,000
   characters with 200 of overlap, as many as it needs, sent at the same time (decision 9 has their
   slots and breaker). A call waits in the slot queue while every slot is taken, until the caller's deadline
   (the guardrail's deadline, the evaluation's signal) or at most 5 minutes, the evaluator's
   timeout; then the check fails as `timeout`. A deadline the caller set says nothing about the
   model, so a call it cuts neither opens nor closes a breaker; a probe it cuts is given back, so
   the next call may try the model at once. An answer that arrives after the deadline still fails
   the check as `timeout`, unbilled and not retried, but it settles the breaker as an answer does. The same deadline covers reading the
   organization's plan, so a caller who stops during it is answered at once. Every character is billed. The pieces' findings are shifted
   into the text's offsets, in code points, and merged where the overlap repeats them, and a name one
   piece found is a finding wherever else it stands in the text (ADR-207 decision 7). A piece's
   offsets are used under the guards a redaction span has (ADR-207 decision 5). Where they fail,
   each finding of the piece is kept and covers the whole piece, so a check never passes because a
   finding could not be placed, and the answer has no masked text. A single call's offsets have the
   same guards, and it keeps the model's own masked text. An HTTP endpoint answers one request
   at a time (ADR-207 decision 8), so there small pieces would only add up: up to 8,000 characters is
   one call, and a longer text is cut into pieces of 4,000, sent one after another.
5. **An answered check is priced as a Strict batch.** One priced fact per check at 500 nano-USD
   per character, through the same spend pipeline and meter. Its record key is
   `evaluation:<key>`: the evaluation's idempotency key when it has one, so a retry is billed once,
   else a random one.
6. **Evaluation shapes the result.** The text is the input and output joined as langevals joins
   them; an empty one passes with no call. The result is the Presidio evaluator's: score is the
   number of findings at or over the threshold, details name each with its likelihood, and the
   raw response carries the findings and the masked text. The ingestion augmenter runs on it.
7. **The picker says why.** `listEvaluators` marks PII detection unavailable for an organization
   without a plan (with `upgrade: true`, so the card links to the plans page). `LANGWATCH_ENABLE_PRESIDIO` no longer decides the evaluator's availability.
8. **Every remaining Presidio PII call is visible.** Trace redaction batches that Presidio
   analyses (Strict fallbacks, and the levels that run Presidio by design) increment
   `pii_presidio_calls{level}` and log at error with `event: pii_presidio_called` and the message
   `PII check ran on Presidio at level <level>`, at most one line per level per minute per
   process, carrying the batch count. The message differs per level so a Strict fallback is its
   own error signature. Evaluator failures count in `pii_evaluation_model_failures{reason}`.
9. **Checks have slots and a breaker of their own (v2).** Their pieces are the `check` context of
   `MODEL_CALL_RULES`, beside `single` and `split`: 40 slots per process, at most 10 of them at once
   for one check, so a very long check leaves slots for the short ones. The check breaker opens after
   8 timeouts without an answer between them, for 1 minute. A throttle never opens it, as with the
   single-call breaker: it says that the model is full, not that it is down. Trace redaction keeps
   its 8 split slots and its breaker. So long spans and checks neither wait for each other nor fail
   each other. A call the caller's deadline cuts holds its slot for 5 s after the cut, as the
   model may still be running the piece. A piece takes about 2 s for prose and up to 5 s for tool JSON.
   For redaction the hold is 60 s (ADR-207 decision 9), but a gateway guardrail gives up
   after 15 s, or as soon as another guardrail blocks, and four such checks would otherwise hold
   all 40 slots for a minute. A call that meets our own 50 s cap still holds its slot for 60 s.
10. **A throttled check waits for room until its caller's deadline (v2).** A throttled call, the one
    call of a short check or a piece of a longer one, waits 250 to 500 ms and is sent again, the wait
    doubling up to 4 to 8 s (jittered, holding no slot). A throttle uses up no try: a timeout or a
    refusal is still tried once more. The waits end at the caller's deadline, or at the 5 minutes of
    decision 4, and the check then fails as `timeout`, as for anything else it was waiting for. An
    open breaker still ends a check at once. Over HTTP a throttle cannot be told from other refusals,
    so there it gets the one retry and no wait.
11. **A gateway guardrail gives PII detection 15 s, on requests and responses (v2).** The control plane
    holds the limits, per guardrail: 12 s on a request or a response (ADR-190), also for the lookups
    before any evaluator is known, and 15 s for PII detection in both directions. It sets none for a
    stream chunk, which the data plane cancels after 50 ms. The data plane waits 16 s for a request or a
    response, so the control plane's limit and the guardrail's failure mode decide. Its calls use the
    client that only the context bounds, as the pooled one stops at 10 s.
    Why 15 s: a fail-closed guardrail out of time answers 503, and waiting is better than refusing a valid
    request. Tool definitions make a request slow to check: 5 to 7 s at 8,000 characters and 9 to 11 s at
    16,000 (measured below). A check that has to start new environments took up to 14.4 s.
    Rejected: 4.5 s, inside the data plane's earlier 5 s. It refused 36 of 40 checks of 8,000 characters
    of tool JSON, all by time.
    The evaluator's id is `PII_DETECTION_EVALUATOR` in the evaluator contract, which the gateway reads.
    With both kinds on one request or response, the others still stop at their own limit and the answer
    waits for PII detection, so that its block (403) wins over a fail-closed guardrail with no verdict
    (503). Such a 503 can come up to 14.2 s later on a request, and 10 s later on a response, than it would
    alone. Rejected: answering the 503 at the first limit, because a client retries a 503 and the text PII
    detection would have blocked is sent again.

12. **A piece the model already answered is not sent again for an hour (v3).** A gateway request
    carries the whole conversation and its tools on every turn, so most pieces of a check were checked
    the turn before. After every answered call, data-privacy keeps each piece's answer in the app's Redis
    for 1 hour, and a later call whose every piece has a kept answer is not sent. This covers a check's
    pieces and a short check's one call. Redaction keeps its answers per line instead, in the same key
    space for a day (ADR-207 decision 16, v13), and no longer reuses pieces.
    - **The same answer.** The key covers everything the answer depends on: the project, the level, the
      entities in force (sorted), the threshold, the deployment's model endpoint, a version, and the
      piece's text. A kept answer is used only where it rebuilds exactly into what the call returned:
      the model's masked text must equal the piece with its findings masked in place, else nothing is
      kept. An answer that failed, was cut short, or belongs to a check or span that failed as a whole is
      never kept, and Presidio's answers never reach this path.
    - **No text at rest.** The key is an HMAC-SHA256 under a key derived from the key pepper (as the
      spend request ids, ADR-201), so a short text cannot be guessed by hashing candidates. The value is
      each finding's entity, offsets and score, nothing else. With no key pepper nothing is kept.
    - **Tenancy.** The project is in the key, so one project never reads another's answer.
    - **Never a failure.** A read waits at most 250 ms; a failed or slow read or a failed write only
      means the model is called. `pii_model_piece_answers{outcome}` counts hits, misses, kept and
      unkept answers and reads or writes that did not happen, and a usage line names `heldCalls`. While the Redis
      connection is not ready, or 20,000 of these commands (one a line since ADR-207 v13) are in flight in the process, nothing is
      read or written, so an outage never fills the shared client's offline queue. A check whose
      deadline passes while its earlier answers are read fails as `timeout`, unbilled.
    - **Billing does not change.** An answered check or span is priced by its characters, held pieces
      included, as the in-process repeats are.
    - **What repeats.** Pieces are cut from the start of the text, so the pieces before the first
      change repeat and the ones after it do not. Other guardrails read a request as its messages, then
      its tools, then its MCP servers. PII detection reads the tools and MCP servers first and the
      messages last, as a conversation grows only at its end: only the last one or two pieces are new.
      Its verdict counts findings, so the order does not change it. In a simulated agent with 6,300
      characters of tools and 1,600 characters a turn, turn 12 (29,366 characters, 37 pieces) sent 3
      pieces, where messages first sent 11 and no reuse sends all 37.

## Why 1,000 characters with 200 of overlap

The model's time grows with the length of a call, so a check is cut and its pieces run at once.

**Speed, measured** with this code on a copy of the model on Lambda: one check at a time, 10 pieces at
once, every environment warm. Seconds, median / p95. "Names" is a check that also asks for names, which
the evaluator does not by default.

| text            | characters | checks | default entities | with names  |
| --------------- | ---------- | ------ | ---------------- | ----------- |
| prose, one call | 8,000      | 40     | 13.7 / 14.0      | 22.6 / 23.1 |
| prose           | 1,000      | 40     | 1.5 / 1.6        | 2.0 / 2.2   |
| prose           | 8,000      | 40     | 1.6 / 1.6        | 2.1 / 2.1   |
| prose           | 16,000     | 14     | 3.1 / 3.1        | 4.1 / 4.2   |
| prose           | 32,000     | 14     | 6.5 / 6.6        | 8.7 / 8.9   |
| chat messages   | 8,000      | 5      | 1.9 / 1.9        | 2.3 / 2.4   |
| chat messages   | 32,000     | 5      | 7.3 / 7.7        | 9.5 / 9.8   |
| Japanese        | 8,000      | 15     | 3.3 / 3.4        | 4.8 / 5.0   |
| JSON with tools | 4,000      | 15     | 3.7 / 4.1        | 4.3 / 4.6   |
| JSON with tools | 8,000      | 20     | 5.2 / 6.3        | 6.5 / 7.3   |
| JSON with tools | 16,000     | 5      | 9.2 / 9.4        | 10.7 / 10.9 |
| JSON with tools | 32,000     | 5      | 16.1 / 16.3      | 18.8 / 19.3 |

**Warm environments, measured** with 8,000 characters of prose. The model keeps 10 warm, which is one
such check.

| warm environments | checks at once | median / slowest, default | median / slowest, with names |
| ----------------- | -------------- | ------------------------- | ---------------------------- |
| 10                | 1              | 1.7 / 1.7 s               | 3.7 / 3.7 s                  |
| 10                | 2              | 4.2 / 11.3 s              | 5.5 / 14.4 s                 |
| 20                | 2              | 1.6 / 1.7 s               | 2.8 / 3.8 s                  |
| 0                 | 1              | 10.4 / 11.1 s             | 10.4 / 13.2 s                |

With 10 warm, the check that needed new environments took 7 to 14 s. All of these end within 15 s, but
they are 5 or 10 checks each, of prose. Tool JSON on cold environments was not measured.

**The size of a piece.** The times for 2,000 and 500 were not measured with this code. They are
estimates from single calls.

| cut          | 8,000 characters with names, median | calls at 8,000 | false names, 48 labelled texts |
| ------------ | ----------------------------------- | -------------- | ------------------------------ |
| one call     | 22.6 s                              | 1              | 122                            |
| 2,000 by 200 | 5.1 s (estimate)                    | 5              | 129                            |
| 1,000 by 200 | 2.1 s                               | 10             | 206                            |
| 500 by 200   | 1.8 s (estimate)                    | 27             | 408                            |

- **What it finds was measured** on 48 labelled texts of 151,388 characters with the real model. At
  1,000 by 200 it found all 469 names, as one call did. Of 143 values that are neither names nor places
  it found 137 against 134: four more, and one fewer. Of 111 places it found 84 against 63.
- **In the timed checks** every planted name was found. Of the planted email addresses, prose cut into
  pieces missed none, where one call missed 3 of 924. Chat missed 4 of 1,302 and tool JSON 9 of 890. Those
  two shapes were not run as one call, so the cut may or may not be the cause.
- **What it costs is false findings**, because the model has less text around each word. False names went
  from 122 to 206, which only reaches a check that asks for names. Without names there are some too: 22 of
  160 prose texts of 1,001 to 8,000 characters had a false finding, against 11 of 160 in one call. Nearly
  all were the word "router" reported as an IP address.
- **The compute** of a check is about the same. At 8,000 characters of prose the ten calls add up to about
  20 s with names against 22.6 s in one call, and 15 s without names against 13.7 s.
- **500 was rejected**: false names more than tripled.

## Rationale / Trade-offs

Putting the routing behind data-privacy keeps one place that decides who is on the model and who
pays. Failing a check instead of falling back means a result always comes from the same detector,
and a guardrail already has a policy for an evaluator that errors.

A long check waits for a slot instead of failing, because failing a long text is not an answer a customer can act on; the
caller's deadline bounds the wait. Every call waits for a slot of its own and a check queues at
most 10, so checks take turns. A check
does not wait for an open breaker: it fails before it queues for a slot, and leaves the queue when
the breaker opens. Only a full slot queue (10,000 waiting calls) fails a check as
`busy`.

Rate-limiting the error line keeps Loki usable while the levels that run Presidio by design still
exist; the counter keeps the exact number.

Several calls fail more often than one, because a cut check needs every piece. That is why a throttle
waits. If each try is throttled with the same chance `p`, independently, ten pieces with one retry at
once fail with `1 - (1 - p²)^10`: 2.5% at `p` = 5%, 9.6% at 10% and 34% at 20%. With the waits, a piece
of a 15 s guardrail is sent at least five times early enough to be answered in about 2 s. The check
then fails with 0.01% or less at 10% and 0.32% or less at 20%. These are calculated, not measured, and
the tries of a piece are not fully independent. Measured with room for only 10 calls and three checks at
a time, a check of 8,000 characters took 6.6 s at the median and up to 22 s (6 checks), so a model that
stays full still runs a guardrail out of time.

## Consequences

- A check of 1,001 to 8,000 characters is answered from the merge of its pieces, as longer ones were
  already. The score and the details count merged findings per entity, where one call also lists a
  name inside a longer one, so a count can be lower. For a JSON text the offsets are the findings' own
  instead of the whole text. The masked text keeps the text's own line breaks and the whitespace at its
  edges, and is missing when a piece cannot be placed (decision 4).
- A check is several calls, so `pii_checks` and the evaluation duration metric count each of them. The
  bill does not change: one priced fact for the text's own characters.
- 25 processes may now have 1,200 piece calls in flight (8 split and 40 check slots each), above the
  model's reserve of 300 (ADR-207). Past the reserve, calls are throttled.
- PII detection on a gateway request or response adds about 2 s for prose or chat up to 8,000 characters,
  5 to 7 s for that much JSON with tool definitions, and 15 s at most. A request is checked with all its
  messages and tools. With 10 pieces at once, 16,000 characters of tool JSON fit in 15 s and about 32,000
  do not, while 32,000 characters of chat do. A longer text runs out of time and follows the failure mode.
- The model keeps 10 environments warm, one check of 8,000 characters. A second check at the same moment
  waits for new environments, 7 to 14 s in the measurements.
- Next step, not part of this: 20 pieces at once take long checks to about half the time (tool JSON of
  32,000 characters in 9.6 s instead of 16.1 s). That needs more warm environments. With only 10 warm, a
  check of 16,000 characters of prose took 10.1 s instead of 3.2 s.
- An API process that shuts down gives requests in flight 5.5 s (`HTTP_DRAIN_GRACE_MS`). A check that
  needs longer is cut, and the data plane treats it as a check it could not run.
- A stream chunk guardrail has 50 ms and always fails open, so PII detection on it checks nothing.
- A check without a deadline of its caller, such as an online evaluation, can wait up to 5 minutes for a
  full model.
- Paid organizations start paying for PII evaluator and guardrail calls at the PII rate, on the
  same meter as Strict redaction. Free organizations, and self-hosted ones without the licence,
  can no longer run the PII evaluator or guardrail.
- Self-hosted deployments with no `PII_REDACTION_MODEL_ENDPOINT` can no longer run the PII
  evaluator; the picker says so.
- The platform health probe runs a PII evaluation; its project's organization needs a paid plan
  with a payer, or `release_pii_checks_unpaid`.
- The prod "New Error Signature" Grafana alert fires the first time each level's line appears in
  24 hours; a dedicated alert on `pii_presidio_calls{level="strict"}` can follow.

## References

- ADR-201 (the model call is metered), ADR-207 (long spans are split)
- Spec: `modules/evaluation/specs/pii-evaluator-on-model.feature`
- Spec (v3): `modules/data-privacy/specs/pii-piece-answer-reuse.feature`
