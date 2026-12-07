# ADR-207: A long Strict span is split across PII redaction model calls by the caller

**Date:** 2026-11-25

**Status:** Accepted (v8: names are masked across the pieces of a text)

> One line: a Strict span batch of **more than 8,000 characters** is cut by data-privacy into
> **pieces of about 4,000** that the model answers in **parallel calls, 8 at a time per
> process**, spans taking turns call by call; a failed piece is **retried on its own**; findings
> are placed back **only on pieces the model cannot have reshaped**, merged by widest union,
> a name found in one piece being **masked in every other piece of its text**, and the span is **billed once**;
> any doubt, or 15 minutes without an answer, sends the **whole span to Presidio**.

## Context

The Strict level sends a span batch to the LangWatch PII Redaction Model only when its texts
total 8,000 characters or less (`PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS`,
`modules/data-privacy/contract/src/data-privacy.pii-redaction-spend.ts:24`); longer spans go to
Presidio with reason `too_long`. A production test found long spans were the main reason Strict
output still held names and addresses (langwatch/tasks#1226). The cap exists because the model's
time grows with length: on Lambda at 7,168 MB, 2,000 characters take 4.4 s and 20,000 take 63 s,
over its 55 s request deadline (langwatch-saas `apps/pii-redaction-model/README.md`, Measured).

Facts the design rests on, read in code:

- The model trims each entry with Python's whitespace set and unfolds `\n`, `\t`, `\r` in any
  entry that parses as JSON (its own extended syntax, `NaN` included); its offsets are code
  points of that prepared text (saas `adapters/httpapi/presidio.go:316-378`).
- Its name rule masks every word of a found name elsewhere in the text: cased scripts by word
  (3+ letters, capitalised, a stop list), uncased scripts by substring (saas `domain/namerule.go`).
- Cloud's model Lambda has a reserved concurrency of 300 (250 in v4, 50 before) and 10 warm environments, shared by
  every worker and app pod (saas `infrastructure/modules/workloads/pii_redaction_model_lambda.tf:70,74`).
  A Kubernetes or self-hosted pod answers one request at a time (`PII_MAX_CONCURRENT_REQUESTS=1`).
- The model can split a text itself across instances, but not as configured: a Lambda as its own
  peer needs egress, request signing and a gateway (a model change, out of scope here).
- The app already guards offset placement: `redactSparingNamesAndPlaces` refuses a text with a
  backslash or a surrogate, or that trim would change (`pii-analysis.rules.ts:123-140`).

ADR-201 prices every answered batch per character; it is revised alongside this (decisions 2, 6
and 12) so a split span stays one priced fact.

## Decision

1. **The caller splits; the model is unchanged.** data-privacy plans the calls. Rejected: the
   model's own split (needs a model and infra change, and runs a span's texts in series).
2. **Two ranges (v7).** Up to 8,000 characters: one call, exactly as today. Over 8,000: split,
   whatever its length, so no batch is `too_long` where splitting is on. The one bound is the
   1,000,000 characters a record may send for analysis (`PII_MODEL_MAX_TEXT_CHARACTERS`), past
   which its text is truncated before this point. With splitting off, or over HTTP (decision 8),
   a batch over 8,000 goes to Presidio as `too_long`. Measured, as today, on the texts after
   in-process Essential masking. The ranges hold for every Strict batch the model sees, span, log
   record or metric point: they share one route to the model today, and a long log body leaks a
   name as a long span does. Each is priced as ADR-201 prices it.
3. **Pieces.** A text over 4,000 characters is cut at whitespace into pieces of at most 4,000
   with 200 characters of overlap; a piece never starts or ends on a Python whitespace
   character. Texts of 4,000 or less are packed whole into calls of at most 4,000 characters.
4. **A whole text keeps today's handling.** For a text sent whole in a split call, the model's
   own masked text is used, as in a single call, so JSON texts and spared texts behave as today.
5. **A piece is placed by offsets only when the model cannot have reshaped it.** The piece has
   no backslash unless it cannot read as JSON (v4: `JSON.parse` after `NaN` and `Infinity` become
   `null`, any doubt counting as JSON), is unchanged by the model's Python strip, and its surrogate
   pairs are converted from code points with `codepointToCodeUnitConverter`. A second guard
   rebuilds the piece's masked text from the findings and requires it to equal the model's own
   masked piece. A piece that fails either sends the **whole span** to Presidio. v4 reverses the
   rejection of copying the model's JSON rule, for its JSON test only and erring wide: without it
   no OpenTelemetry message list ever split. The rebuild guard narrows drift but cannot rule it
   out alone (see below); a change to the model's JSON prep must update this check with it. Still rejected: a self-check alone (a constructed case passes it and leaks IBAN digits,
   judge round 2).
6. **Merge.** Per text: shift each piece's findings by its start; drop PERSON and LOCATION for a
   spared text **before** merging; merge overlapping findings into the widest range, labelled by
   the higher score (the existing `mergeOverlapping`); mask once with `formatPiiMarker`.
7. **The model's name rule, across the pieces of one text (v8).** `pii-name-rule.rules.ts` is a
   copy of `namerule.go`, cased and uncased, held to it by the cases of the model's own tests.
   `pii-names-across-pieces.rules.ts` applies it per text, as the model applies it to one entry: a
   whole text already has the model's own rule, a spared text gets no name, and only findings of
   placed pieces are used as names. It serves redaction and evaluator checks (ADR-213) alike.
   - **What a piece's answer already has.** The model runs the rule last, over every finding of the
     entry, and then drops a finding inside another of the same entity with at least its score. So
     each answer holds the rule's work inside its piece. Two things are left: a name of one piece
     standing in another, and "Last, First" where the cut kept one half from the piece that found
     the other.
   - **What is added.** PERSON at score 1, which is how the model reports a name its rule adds; a
     range a piece already reports as a person keeps its own score. All findings are then put in
     the model's order (start, end, entity) and merged as in decision 6, so a name on another
     finding's characters is masked and labelled as the model's own masked text does it.
   - **Escapes.** Names are searched in the text as the model reads a cut piece: `\n`, `\t`, `\r`
     and their longer forms are the character they stand for (`domain/escapes.go`), so a name right
     after an escaped line break is found.
   - **Cost.** One pass over the text however many names there are. 1,000,000 characters with 5,000
     distinct names took about 0.1 s in all on a busy 12-core box, of which the search was 20 ms;
     one `indexOf` pass per name took 2 to 5 s.

   Where it differs from one unsplit call that found the same names:
   - **"Great, Ana" can spread "Great".** The model answers it as one finding and drops the one
     inside it, so the answer does not say which half was found. Both are searched, unless the word
     also stands unmasked in that piece, which shows it was not found as a name. The doubt masks
     more, never less.
   - **A name the model found inside a longer name** with at least its score is not in the answer,
     so it is spread only by the words of the longer one.
   - **A cut inside a word without spaces.** A part of an uncased name is not searched when the next
     piece found the name whole, nor is a part of a cased word ("Mar" of "Maria") unless its piece
     also found it elsewhere. A cut through the other half of "Last, First" leaves the rest
     of that word unmasked unless the next piece finds it.
   - **Entities the model was not asked for** stop "Last, First" in an unsplit call. They are not in
     the answer, so at a cut they do not stop it here.

   Rejected: a new guard of 5+ letters (leaves "Ana" raw where the unsplit call masks it); across
   texts (beyond what one unsplit call does, and an unplaceable whole text gives no names to spread).

8. **Only where the channel can split.** The one setting `PII_REDACTION_MODEL_ENDPOINT` is
   resolved once, as today, into a Lambda channel (an ARN) or an HTTP channel (a URL)
   (`http.data-privacy.channels.ts:66`). "Can split" is a type, not a flag: the Lambda channel
   implements `SplittingPresidioChannel` (it accepts `{ context: "split" }`), each invocation being
   its own execution; the HTTP channel implements only `PresidioChannel`, a pod answering one
   request at a time, so a split call to it does not compile. The service asks `canSplit` of
   the one channel before it plans a split, and a split call on a channel that cannot split
   throws rather than sends. Where it cannot, the
   8,000 cap stays and longer spans keep going to Presidio. No code branches on the endpoint kind.
9. **One endpoint; every call names its context.** Split calls go through the same channel as
   single calls: `detect(request, { context })`, `context` typed `ModelCallContext = "single" |
"split"`. What differs by context lives in one table, `MODEL_CALL_RULES: Record<ModelCallContext,
ModelCallRules>` (the time a batch has, and the slots), so a context without its rules does not
   compile; each context also has its own breaker, in a record keyed by the same type; nothing
   tests `context === "split"`. The Lambda channel names the context on each event, in the
   `x-langwatch-pii-call-context` header (`single` when a call names none); the model ignores it
   today, and it lets the model's own logs tell the two apart. **Slots are taken per call (v7).**
   Split calls go through the existing `ConcurrencyLimiter` (`packages/limiter`) with 8 slots per
   process (6 in v4, 2 before) and its queue. A span runs up to 8 workers. A worker waits for a
   slot, makes one call on it, frees it and queues again for its next piece, so spans share the
   slots in turn: a span of 1,000,000 characters delays a short one by the calls already running
   and waiting, not by all of its own. A span has at most 8 entries in the queue however many
   pieces it has, and the queue holds 10,000, so it fills only past 1,250 long texts at once. Each
   call keeps its 50 s cap. A redaction span has one deadline of 15 minutes for its waits and all
   its calls (`PII_REDACTION_MODEL_SPAN_DEADLINE_MS`, see "The span deadline"). At the deadline it
   falls back as `breaker_open` if the breaker holds it, `busy` if nothing was ever sent, else
   `timeout`, and its calls in flight are aborted. A call our own abort
   rejects holds its slot until 60 s after it started (the model's 55 s deadline plus its 5 s
   stop grace); its piece is retried without waiting for that slot. Evaluator checks (ADR-213)
   run the same way within their caller's deadline. Single-call spans are not limited, as today. **Trade-off, accepted by the owner:** split and
   single calls share the one function's reserve (300 since v5, 250 in v4, 50 before) and its 10 warm
   environments, so a burst of long spans can take slots short spans would use. It is bounded by
   the 8 split slots per process
   and the split-only breaker (decision 11), and splitting stays on one organisation until R3's load
   test on the Cloud Lambda passes its bar (Gates). "On for one organisation" is the repo's own
   per-organisation flag: one new entry, `release_pii_redaction_model_split_enabled`, off by default,
   in `FEATURE_FLAGS` (`modules/feature-flag/contract/src/feature-flag.ts:55`), read through
   `FeatureFlagApi.isEnabled` (`feature-flag.api.ts:51`) with the organisation target, exactly as
   the model's own flag is read today (`pii-redaction-model.service.ts:263`). No env var, column
   or allowlist. The chart forces only the model flag, so self-hosted never splits. Rejected: a second model function
   behind a new setting (v2; one more endpoint to configure, rejected by the owner on 2026-11-26);
   8 split calls per process (25 pods x 8 = 200; at v3's reserve of 50 that starved short spans).
10. **All or nothing for what is stored.** A piece that uses up its tries (decision 15) fails the
    span: it falls back at once, its other answers are discarded and its other calls are left to
    finish. Nothing is stored unmasked and no partial result is used.
11. **A breaker of its own**, one per `ModelCallContext`; how many failures open it is a column of
    `MODEL_CALL_RULES`. The split breaker opens after **8 split calls in a row** timed out or were
    throttled (v7), as many as a process runs at once, so one slow call or one throttle no longer
    stops every long span. Any answer starts the count again. It stays open for the same 2 minutes;
    a call already in flight when it opened does not prolong them. **A redaction span waits for
    the next probe** within its deadline, holding no slot, instead of falling back: when the
    cool-down ends one call goes out as the probe, and its answer wakes every waiting span. A probe
    its caller's deadline cuts is given back: the next call is the probe, with no new cool-down. An
    evaluator check does not wait: it fails as `breaker_open`, as before, so a guardrail waits no
    longer than it did. The single-call breaker is unchanged: one timeout or throttle opens it.
    Rejected: one shared breaker (a long span's throttle would push short spans, which work today,
    off the model).
12. **One usage line per span**, with a new `calls` count; fallback reasons gain `busy` and `unplaceable`.
13. **One-off, not shared.** The planner and merge live in data-privacy rules; no shared package.
14. **Repeated long texts are held per process (v4).** A process keeps the model's clearing of each
    text of 2,000 characters or more for ten minutes (256 entries and
    8,000,000 characters of masked text, oldest dropped first), keyed by
    organisation, level, entities in force (none given means the level's own, never an empty
    list), spared flag and the text's SHA-256. The whole span passes the
    size ranges (decision 2) first; held texts only shrink what is sent. Only an answer the text
    gets alone is held: one call, a whole text in a split call, or a text over 8,000 (cut the same
    way alone); never a text cut only because its span was long. Price and request id stay the
    whole span's (ADR-201), so a span bills as with nothing held and a retry stays idempotent.
    The span's one usage line (decision 12) counts the texts it held, outcome `held` when none was
    sent, and `pii_redaction_model_repeats_held` counts every held text.
    Rejected: a shared Redis cache (cross-process state for a ten-minute saving; masked text
    leaves the process); pricing only what is sent (a retry would bill twice).
15. **Retries.** A **single call** that times out, is throttled or is refused is tried once more
    (v6) with a fresh 50 s budget. Never after `too_long`, `unplaceable` or `breaker_open`, nor
    after the probe that follows a cool-down. When the failure opened the breaker, the retry is that
    window's probe, so its answer closes it again. A timeout or throttle that finds the breaker
    already open is not retried: calls failing together send one retry, not one each.
    A **split span retries the piece, not the span (v7)**: a piece that times out, is throttled or
    is refused is sent again up to 3 tries in all, after 1 to 2 s and then 2 to 4 s when it was
    throttled (jittered, holding no slot). Answered pieces are kept. A wait for the breaker is not
    a try. An evaluator check gives each piece 2 tries with no wait between them, so a failing
    model costs it what the one retry did.
    When the retries fail too, the fallback is counted and logged by the first failure's reason,
    and the usage line records the last one as `retryOutcome`. Only an answered batch is priced;
    the usage line records `retried`. `pii_redaction_model_pressure` counts `slot_wait` (once per
    span), `retry` and `retry_succeeded`. Each Presidio request has its own 60 s.
    A batch of 400,000 characters or less is one request, so a single-call batch reaches Google DLP
    after 160 s at most. A longer one is read in requests one after another (four or five for
    1,000,000 characters) and leaves for DLP at the first that fails, so a split span reaches it
    after 20 minutes at most, and after 16 when Presidio is down.

## The span deadline

15 minutes, from what was read in code and the estimate of 2.5 ms per character:

- **Work.** 1,000,000 characters are about 263 calls of 10 s, 330 s on 8 slots with nothing else
  running. 15 minutes leaves a span of that size nearly three times what it needs, or one
  process 2,880,000 characters (8 slots, 400 characters a second each) of backlog.
- **The job has no time cap.** Redaction runs in the record span command, a group-queue job. Its
  active key lives 300 s and a heartbeat renews it while the handler runs, so a slow span is not
  taken by another worker.
- **Shutdown.** A worker drains for 25 s (its pod has 55 s), then leaves the job. The job is run
  again elsewhere once its lease lapses, from its start, so the model calls of a long span are sent
  twice; the spend request id is the same, so it is billed once. A longer deadline makes this more
  likely on every deploy.
- **What waiting spans hold.** The queue lets one project have 50 groups in flight
  (`DEFAULT_TENANT_CAP`), by project and not by organisation, and a worker starts at 100 slots. So
  one project can hold half a worker's slots while its spans wait, and two can hold them all.
- **Batches of spans.** A job can carry up to 64 spans of one trace and redacts them one after
  another, storing at the end. Their deadlines add up: the 15 minutes bound a span, not a job.

The last three are why the deadline is not hours. A backlog over 15 minutes means the process is
short of capacity, which a longer wait hides and more slots or pods fix.

## Constants

| name                                       | value                                                                                                                                 | purpose                                                   |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| `PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS` | 8,000                                                                                                                                 | most characters a span sends in one call (unchanged)      |
| `PII_REDACTION_MODEL_SPAN_DEADLINE_MS`     | 900,000 ms                                                                                                                            | a redaction span's waits and calls, then Presidio         |
| `SPLIT_RUN_RULES`                          | redaction: 3 tries a piece, 1 s throttle wait doubling, waits for the breaker; evaluation: 2 tries, no waits                          | what differs between the two callers of split calls       |
| `PII_REDACTION_MODEL_PIECE_CHARACTERS`     | 4,000                                                                                                                                 | most characters in one split call                         |
| `PII_REDACTION_MODEL_PIECE_OVERLAP`        | 200                                                                                                                                   | characters a piece repeats from the previous one          |
| aborted call slot hold                     | 60,000 ms from start                                                                                                                  | the model's 55 s deadline + 5 s stop grace                |
| `MODEL_CALL_RULES`                         | `single`: 50 s a call, unlimited, 1 failure opens its breaker; `split`: 50 s a call, 8 slots per process, queued, 8 failures in a row | the time, slots and breaker of each context, in one table |

## Invariants

| invariant                         | meaning                                                                                                                                                   | how, and its test                                                                                                  |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| never raw                         | no text is stored with a finding the model reported left unmasked                                                                                         | all-or-nothing fallback; seam fixture asserts zero unmasked tokens                                                 |
| offsets index the raw piece       | a mask lands on the characters the model found                                                                                                            | decision 5 guard; fixtures: JSON lines, `NaN` JSON, U+0085 edge, emoji before a name                               |
| no worse than today               | a span under 8,000 and a span that falls back get exactly today's result                                                                                  | single-call result unchanged (its event only gains the context header); existing tests stay green                  |
| no caller waits for ever          | a redaction span reaches Presidio within 15 minutes, its waits included; an evaluator check ends at its caller's deadline and never waits for the breaker | span deadline; fake-clock unit tests                                                                               |
| a long span starves none          | a span's next call queues behind every call already waiting                                                                                               | slots taken per call; fake-clock unit test and the load test                                                       |
| HTTP targets unchanged            | self-hosted and Kubernetes keep today's 8,000 cap                                                                                                         | target check; unit test on an HTTP target                                                                          |
| billed once                       | one spend record per span, its characters counted once, overlap never                                                                                     | ADR-201 rev; 20,000-char span bills 20,000                                                                         |
| short spans unharmed by long ones | a split call's throttle never opens the single-call breaker                                                                                               | split-only breaker; unit test                                                                                      |
| matches the unsplit call          | a name found in one piece is masked wherever one unsplit call would mask it in that text, but for the differences decision 7 lists                        | decision 7; the cases of the model's own name rule tests, and unit tests of each listed difference that has a rule |

## Assumptions

| assumption                                                                                           | what breaks if false                                                                                                                                                                                                 |
| ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| a 4,000-character call takes about 9 to 10 s warm (interpolated from 2,000 and 20,000)               | an estimate: an aarch64 dev box measured 18.5 s; if Cloud is that slow, a process clears half as many characters in a deadline                                                                                       |
| at most 25 pods call the model at once on Cloud                                                      | the reserve of 300 is shared thinner; throttles rise (R3's load test)                                                                                                                                                |
| a cut of escaped JSON rarely reads as JSON on its own (v4: every long text sampled was escaped JSON) | such pieces send the span to Presidio; counted as `unplaceable`                                                                                                                                                      |
| the model's prep stays as read on 2026-11-25 and its name rule and escapes as read on 2026-12-07     | the guard keeps offsets safe (it falls back), but the copy of the name rule drifts without a failing test here: its cases are copied, so a change to `namerule.go` or `escapes.go` must bring its cases to this copy |

## Gates

| path                                         | reversible?                            | blast radius                            | gate                                                                                                                                                                                                                                                                              |
| -------------------------------------------- | -------------------------------------- | --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| masking of split spans (decisions 3-7, 10)   | no: a missed mask stores customer text | large                                   | human review of the PR, plus the seam fixture, the guard fixtures and the name rule cases in CI; ships behind the existing model flag, so one org first                                                                                                                           |
| billing of split spans (ADR-201 rev)         | no: money                              | large                                   | human review; unit test of the fact; the Cloud price ADR stays as is                                                                                                                                                                                                              |
| concurrency, budget, breaker (8, 9, 11)      | yes                                    | large (every Strict org on a pod)       | automated: unit tests with a fake clock; R3 load test on the dev Lambda before the flag widens                                                                                                                                                                                    |
| shared reserve of 300 (decision 9 trade-off) | yes                                    | large (short spans of every Strict org) | R3 load test on the Cloud dev Lambda, before the split flag leaves one organisation. Pass: short-span p95 unchanged with split on, and long spans of mixed sizes answered with no fallback at the expected rate. The 9.5 s per piece is an estimate; the last one was off by half |
| split on for one organisation                | yes                                    | small (one organisation)                | the existing per-organisation flag (`feature-flag.ts:55`, new key `release_pii_redaction_model_split_enabled`, off by default); no env var, column or allowlist                                                                                                                   |
| held texts (decision 14)                     | yes                                    | large (every Strict org on the model)   | unit tests: size ranges on the whole span before holding (8,001 held with split off goes to Presidio, priced for nobody), only alone-answers held, scope keys, ten minutes and 256 entries; human review of the PR                                                                |
| G1 one channel, no new setting               | yes                                    | small                                   | review: `PII_REDACTION_MODEL_ENDPOINT` is read once; no second channel; split calls use `detect(request, { context })`                                                                                                                                                            |
| G2 context rules in one table                | yes                                    | small                                   | typecheck: `MODEL_CALL_RULES` is a `Record<ModelCallContext, ModelCallRules>`; grep: no `context === "split"` outside it                                                                                                                                                          |
| G3 "can split" is the channel's              | yes                                    | small                                   | typecheck: only `SplittingPresidioChannel` (the Lambda channel) accepts `split`; a split call on the HTTP channel fails to compile                                                                                                                                                |
| G4 the diff stays small                      | yes                                    | small                                   | review: nothing v2 added that v3 does not need (split setting, split target, second channel and its tests) is in the PR                                                                                                                                                           |
| docs, picker note                            | yes                                    | small                                   | none beyond the PR                                                                                                                                                                                                                                                                |

## Rejected alternatives

- Raise the 8,000 cap without splitting: the model passes its deadline near 15,000 to 20,000.
- The model's own split: a model and infra change; texts run in series.
- Copy the model's trim rule: drifts; a guard that falls back is safer. (Its JSON test is copied
  since v4, erring wide, decision 5: without it no escaped JSON message list ever split.)
- Self-check alone (decision 5): a constructed case passes and leaks.
- Abort sibling calls early to save cost: an aborted Lambda keeps running; the slot would lie.
- One shared breaker; 8 calls per process (sums to 104 to 200 against v3's reserve of 50).

## Consequences

- Positive: long spans of any length get the model; short spans are untouched.
- Negative: spans over 8,000 characters that fell back for free are now **priced** at the
  same rate per character (customers on Strict pay for them, and the docs say so); a piece of
  escaped JSON that reads as JSON on its own still falls back (v4); self-hosted and Kubernetes targets gain nothing yet (8,000 cap kept); more Lambda invocations and request
  fees per long span, and long spans share the short spans' reserve and warm pool (decision 9's trade-off).
- Neutral: one more fallback reason (`busy`), one more usage field (`calls`).

## Open questions

- An invocation our 50 s abort rejects can run past the 60 s slot hold (body read before the
  model's deadline starts, cold starts over 60 s), so the limiter can overcommit and our cost
  estimate undercounts. Today's single calls share the cost gap. Follow-up row R4; owner: agent.
- A split span with a failed call records nothing (decision 2), so the completed calls' cost is
  missing from the margin report; today's failed single calls share this. Same follow-up R4.
- Split on HTTP targets: needs per-pod slots the app can see, or the model's own split. Later.
- The 4,000 comes from the issue, not a measurement; R3's benchmark confirms or moves it before the
  flag widens.
- The load test of v7 (`pii-redaction-model.load.unit.test.ts`) runs the real services over a fake
  model with a fake clock, at 2.5 ms a character, 2% of calls throttled and 0.5% never answered.
  One process cleared 31 spans of 2,200,000 characters in 757 s, about 2,900 characters a second.
  Spans arriving for an hour had no fallback up to 3,200 a second and some at 3,400; over about
  2,900 the backlog grows, and the 15 minutes absorb it for a while. It says nothing about the real
  Lambda's speed, throttling or cold starts; R3 does.
- A cut depends only on the text before it, so a conversation sent again with more messages at its
  end repeats its leading pieces exactly. Decision 14 holds whole texts, so it misses these. In a
  made-up conversation growing to 200,000 characters, 89% (10,000 a turn) to 97% (1,500 a turn) of
  the characters sent were in pieces already answered. Holding answers by piece would save those
  calls where the turns reach one process within the ten minutes; real traffic is not measured.
- Three tries suit throttles that come in bursts. If calls were throttled independently at a steady
  5%, one piece in 8,000 would use up its tries, about 3 in 100 spans of 1,000,000 characters.

## Revisions

- v1, 2026-11-25: drafted from the map of tasks#1226 after a three-round challenge (refuters on
  Opus and Sonnet, judge gpt-6.2-astra). Round 1 added the fleet budget, the split-only breaker,
  the span budget, the missed docs and tests; round 2 moved sparing before merge and copied the
  whole name rule; round 3 replaced the self-check with the backslash and strip guard and held
  aborted calls' slots. ADR red-team round 1 (astra): split only on Lambda, no queueing, name
  rule per text, failed-span cost added to the open question. Round 2: warm pool 10 to 60 with
  the reserve. Round 3 broke that (shared slots, warmer pings, enable before infra); answer after
  the last round, not re-judged: split calls on a function of their own behind a new setting. Open after round 3: aborted-call runtime (Open questions).
- v2, 2026-11-25: accepted as drafted, split calls on a model function of their own, off until it exists in Cloud. Captain: Sergio ("do it ffs", confirming the Founder Associate's relayed yes).
- v3, 2026-11-26: one endpoint. The second function and `PII_REDACTION_MODEL_SPLIT_ENDPOINT` are
  dropped; every call names its context and per-context rules sit in one table; "can split" is
  the channel's. Split and single calls now share the reserve of 50 (decision 9 trade-off, R3
  gate, with its pass bar). Split is on for one organisation through the existing flag mechanism.
  Gates G1 to G4 added; "can split" and the context table are types (p18), not flags. Captain: Sergio ("that a terrible desing ... use the same
  endpoint and pass context"; PR #9967 closed).
- v4, 2026-11-27: the first high-volume organisation on the split showed three gaps. (a) Decision 5
  refused every piece holding a backslash, so OpenTelemetry GenAI message lists (escaped JSON,
  every long text sampled) never split; a piece with a backslash is now placed when it cannot
  read as JSON (JSON.parse after NaN and Infinity become null, erring towards "may"), since the
  model unfolds escapes only for an entry that parses; the rebuild guard stays. Checked against
  the live model: a cut of an escaped message list came back with offsets on its raw characters
  and passed the rebuild guard. (b) Split slots per process 2 to 6, with the model's reserve
  raised from 50 to 250 in the same release (saas). (c) A process holds the model's clearing of
  texts of 2,000 characters or more for ten minutes (256 entries, keyed by organisation, level,
  entities, spared flag and the text's SHA-256) and sends only the rest; a system prompt repeated
  on every span (11 distinct in 1,126 sampled) is analysed once per process. Only an answer the
  text would get alone is held (not a text cut only because its span was long). Price and
  request id stay the whole batch's, so a held text bills as before and a retry stays idempotent. Captain: Sergio ("update our implementation so
  it can take this volume").
- v5, 2026-12-04: about 40% of one organisation's split fallbacks in a day were `busy`, since a
  span with no free slot fell back at once. A span now waits for its slots within its 50 s
  budget (decision 9), and split slots per process go from 6 to 8. The model Lambda's reserve
  goes from 250 to 300 in the same release (saas): the account pool is 1,000, langevals reserves
  600 and AWS keeps 100 unreserved. 25 pods at 8 split slots take 200, leaving 100 for single
  calls, the same headroom as v4 (25 x 6 = 150 of 250).
- v6, 2026-12-04: decision 15, retry once before Presidio (or before an evaluator check fails),
  accepting up to double latency. No caller cuts a retry short: trace redaction runs in the record
  span command, whose group-queue job heartbeats with no time cap, so a batch's worst case grows
  from 110 s (model 50 s, Presidio 60 s) to 160 s before DLP. An evaluator check keeps its
  caller's deadline (5 min by default, a guardrail's own `deadlineMs`), which ends a retry where
  it would end the first try.
- v7, 2026-12-07: a split span has no upper length (decision 2), so a long conversation no longer
  goes to Presidio for its size. Slots are taken per call and shared in turn, with one deadline of
  15 minutes instead of 50 s for the whole span (decision 9); a failed piece is retried on its own
  (decisions 10 and 15); the split breaker opens after 8 failures in a row and a redaction span
  waits for its probe (decision 11). `PII_REDACTION_MODEL_MAX_SPLIT_CHARACTERS` and the estimate of
  how many slots a span needs are gone. Captain: the owner, who asked that the model handle every
  span without a fallback.
- v8, 2026-12-07: decision 7 built. A name found in one piece of a cut text is masked in all of it,
  for redaction and evaluator checks. The load test on the Cloud Lambda (R3) is still open.

## References

- ADR-201 (revised alongside), langwatch/tasks#1226, `modules/data-privacy/specs/span-pii-redaction.feature`,
  `modules/data-privacy/specs/pii-redaction-billing.feature`.
