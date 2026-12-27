# ADR-207: A long Strict span is split across PII redaction model calls by the caller

**Date:** 2026-11-25

**Status:** Accepted (v19: short texts with no field rule go as one text; the line answers' masking change pending human review)

> One line: a Strict span batch of **more than 8,000 characters** is cut by data-privacy into
> **pieces of about 4,000** that the model answers in **parallel calls, 8 at a time per
> process**, the **oldest span first** whatever its organization (v14); a failed piece is **retried on its own**; findings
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
3. **Pieces.** A text over 8,000 characters (v12; 4,000 before) is cut at whitespace into pieces
   of at most 4,000 with 200 characters of overlap; a piece never starts or ends on a Python
   whitespace character. Texts of 4,000 or less are packed whole into calls of at most 4,000
   characters; a text of 4,001 to 8,000 goes whole in a call of its own (v12). A text of only
   whitespace is not sent, as the model would trim it away; the span still bills on it.
   In a span, a cut inside a run of non-whitespace characters (v15) starts the next piece at the
   later of the run's start and 500 before the cut, never later than where the 200-character
   overlap would start. Lengths here are UTF-16 code units, as everywhere in the cut (an emoji
   counts two). So any whitespace-free value of up to 501 that crosses the cut is whole in one
   piece. Where the next piece, after a hard cut or a cut at whitespace, would be one the model
   could reshape (decision 5), it starts at the first of up to 8 units later whose piece is
   placeable. That repeats 492 to 500 after a hard cut, so a value of up to 501 minus the move is
   whole; no PII value starts on the JSON quote such a move steps over. Where no start is
   placeable, it starts where the 200-character overlap would, as before: a defensive guard a
   hard cut does not reach, since it lies in a run of 1,700 or more non-whitespace units and two
   starts in a row cannot both slice to JSON with a backslash. The next cut at whitespace is
   measured from where the 200-character overlap would have started the piece, so the repeat
   does not make it cut short. An evaluator check keeps 200 everywhere (ADR-213): its caller
   waits on every extra call. A guardrail check can so miss a whitespace-free value of over 201
   across a cut and let it through to the provider (Open questions).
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
   placed pieces are used as names. It serves redaction and evaluator checks (ADR-213) alike, whose
   pieces are smaller (1,000 characters).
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
   single calls: `detect(request, { context })`, `context` typed `ModelCallContext`: `single`,
   `split`, or `check` for a piece of an evaluator check (v10, ADR-213). What differs by context lives in one table, `MODEL_CALL_RULES: Record<ModelCallContext,
ModelCallRules>` (the time a batch has, and the slots), so a context without its rules does not
   compile; each context also has its own breaker, in a record keyed by the same type; nothing
   tests `context === "split"`. The Lambda channel names the context on each event, in the
   `x-langwatch-pii-call-context` header (`single` when a call names none); the model ignores it
   today, and it lets the model's own logs tell them apart. **Slots are taken per call (v7).**
   Split calls go through the existing `ConcurrencyLimiter` (`packages/limiter`) with 8 slots per
   process (6 in v4, 2 before) and its queue. A span runs up to 8 workers. A worker waits for a
   slot, makes one call on it, frees it and queues again for its next piece. **Since v14 a
   redaction span's calls take their turn in order:** the oldest span first, whatever its
   organization (the earliest deadline, as every span has 15 minutes), so a newer span never
   delays an older one. A span that cannot finish behind the spans before it (theirs and its own
   characters at 2.5 ms a character on the process's slots, within 85% of the time it has left)
   is shed to Presidio as `busy`, detail `backlog`, when it arrives, or at its first turn if it
   sent nothing yet and the spans before it took longer than estimated. A worker keeps its turn
   after an answer or a failure it retries at once, and lets it go only for a throttle or breaker
   wait; a call whose slot is held after an abort keeps its turn until the hold ends, and the
   estimate counts the held time, so turns and slots never drift apart. While other
   organizations have spans on the slots, running or waiting, a span is also shed the same way
   when it would not leave each of them that holds less than its own organization then would
   room to catch up with it: a reserve of the difference, at most 100,000 characters as sent,
   overlaps included (`PII_REDACTION_SPLIT_ORGANIZATION_RESERVE`, about one more long span). The
   reserves together keep at most half (`PII_REDACTION_SPLIT_RESERVES_SHARE`) of the backlog, which
   is 85% of what the process clears in 15 minutes, less what larger holders have. Nothing is kept
   for an organization that holds as much or more: the larger holder yields, so the smaller one can
   use the room kept for it. A span that leaves that room is admitted whenever it fits, however far
   past an even share. An organization with
   no span on the slots may always admit one that fits the backlog, however long, so one long
   span can eat the others' reserves; an organization alone on the slots is not capped, so idle
   slots never shed a span that fits. The estimate is per process: throttle waits caused by other pods on the
   same model are not in it, so a span admitted in time can still run out of time there. A redaction span's calls never queue at the limiter, as a turn follows a
   free slot; only evaluator checks use its queue of 10,000. Each
   call keeps its 50 s cap. A redaction span has one deadline of 15 minutes for its waits and all
   its calls (`PII_REDACTION_MODEL_SPAN_DEADLINE_MS`, see "The span deadline"). At the deadline it
   falls back as `throttled` if one of its pieces is waiting after a throttle (v9), `breaker_open` if
   only the breaker holds it, `busy` if nothing was ever sent, else `timeout`, and its calls in
   flight are aborted. A call our own abort
   rejects holds its slot until 60 s after it started (the model's 55 s deadline plus its 5 s
   stop grace); its piece is retried without waiting for that slot. Evaluator checks (ADR-213)
   run the same way within their caller's deadline, on slots of their own: 40 per process, 10 at once
   for one check (v10). A call their caller's deadline cuts holds its slot for 5 s after the cut, not for 60 s from its start. Single-call spans are not limited, as today. **Trade-off, accepted by the owner:** split and
   single calls share the one function's reserve (300 since v5, 250 in v4, 50 before) and its 10 warm
   environments, so a burst of long spans can take slots short spans would use. It is bounded by
   the 8 split slots per process (checks add 40 since v10, ADR-213)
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
11. **A breaker of its own**, one per `ModelCallContext`; how many failures open it, and for how
    long, are columns of `MODEL_CALL_RULES`. The split breaker opens after **8 split calls in a
    row** timed out or were throttled (v7), as many as a process runs at once, so one slow call or
    one throttle no longer stops every long span. Any answer starts the count again. It stays open
    for **1 minute (v9)**, whatever opened it, as the single-call breaker does since v11; a call
    already in flight when it opened does not prolong it. A cool-down must be longer than a call's
    50 s cap, or a second probe could start beside the first. **A redaction span waits for the next
    probe** within its deadline, holding no slot, instead of falling back: when the cool-down ends
    one call goes out as the probe, and its answer wakes every waiting span. A probe its caller's
    deadline cuts is given back: the next call is the probe, with no new cool-down. An evaluator
    check does not wait: it fails as `breaker_open`, as before, so a guardrail waits no longer than
    it did. **A throttle still counts towards the split breaker (v9)**, and a throttled probe starts
    another minute: the pause is what leaves room for short batches while the model is full (see
    "The split breaker at the cap"). **The single-call breaker opens on three timeouts in a row
    (v11; one before) and never on a throttle (v9)**, for redaction batches and evaluator checks,
    for 1 minute (v11; 2 minutes before). A throttle comes back at once and
    says the model is full, not down. **The pieces of evaluator checks have a third breaker (v10)**
    with the split breaker's numbers, so long spans and checks do not stop each other. Only
    timeouts open it: a check's caller is waiting, so it stops for a model that is down and not for
    a full one. Whether a throttle counts is a column of `MODEL_CALL_RULES` too. A short batch does not wait for an open breaker: in an outage
    that would hold every ingestion job, so it falls back as `breaker_open`. A batch whose every
    line has a kept answer (v13) is cleared from them with no call, so the open breaker does not
    reach it.
    **A throttled single-call probe settles nothing (v9)**, as it shows neither that the model
    answers in time nor that it does not. The try after a cool-down is given back, so the next call
    is the probe with no new cool-down; the throttled batch asks again only after its wait, so it
    cannot loop. The retry of the timeout that opened the breaker stays that cool-down's probe
    through its waits: its answer closes the breaker, and the cool-down still counts from the
    timeout, after which any call may try, unless that retry is being sent again: each send holds
    off other tries for one cool-down from its start (v11), longer than its 50 s cap, so a send
    late in the cool-down never runs beside the next probe. Rejected: giving that one to the next
    call too (it would
    end the cool-down a timeout opened); counting a throttled probe as failed (each would add 2
    minutes).
    Rejected: one shared breaker (a long span's throttle would push short spans, which work today,
    off the model).
12. **One usage line per span**, with a new `calls` count; fallback reasons gain `busy` and `unplaceable`.
13. **One-off, not shared.** The planner and merge live in data-privacy rules; no shared package.
14. **Superseded by decision 16 (v13).** Repeated long texts were held per process (v4). A process keeps the model's clearing of each
    text of 2,000 characters or more for ten minutes (256 entries and 8,000,000 characters of
    masked text, oldest dropped first), keyed by organisation, level, entities in force (none given
    means the level's own, never an empty list), spared flag and the text's SHA-256. The whole span
    passes the size ranges (decision 2) first; held texts only shrink what is sent. Every long text
    sent is held (v12): its answer must be the one it gets alone, and that now rests on decision 3
    alone, which sends every text of 8,000 or less in a split span whole (a text over 8,000 is cut
    the same way alone). Lowering that threshold would cache cut answers again. Price and request
    id stay the whole span's (ADR-201), so a span bills as with nothing held and a retry stays
    idempotent. The span's one usage line (decision 12) counts the texts it held, outcome `held`
    when none was sent, and `pii_redaction_model_repeats_held` counts every held text.
    Rejected: a shared Redis cache (cross-process state for a ten-minute saving; masked text
    leaves the process); pricing only what is sent (a retry would bill twice).
15. **Retries.** A **single call** that is refused, or whose timeout opens the breaker, is tried
    once more (v6) with a fresh 50 s budget. Never after `too_long`, `unplaceable` or
    `breaker_open`, nor after the probe that follows a cool-down. The retry of the timeout that
    opened the breaker is that window's probe, so its answer closes it again. A timeout that leaves
    the breaker closed (the first or second in a row, v11) is not retried: the aborted call may
    still run on the model, a retry right after a cold start would likely meet another, and an
    answer between timeouts would let every timeout send one. A timeout that finds the breaker
    already open is not retried either: calls failing together send one retry, not one each.
    A **throttled single call of a redaction batch waits and is sent again (v9)**: 1 to 2 s, then
    doubling up to 15 to 30 s (jittered, holding no slot or connection), until it is answered or
    its waits add up to 2 minutes, the last one cut to what is left. Then it falls back as
    `throttled`. It asks the breaker before each send and falls back, still as `throttled`, when
    another call's timeout opened it. Throttles do not use up the one retry, so a timeout or a
    refusal after one is still tried once more. A throttled evaluator check waits too (v10), more
    briefly and until its caller's deadline: 250 to 500 ms, then doubling up to 4 to 8 s.
    A **split span retries the piece, not the span (v7)**: a piece that times out or is refused is
    sent again at once, up to 3 tries in all. Answered pieces are kept. **A throttle uses up no try
    (v9)**: the piece waits as a short batch does, 1 to 2 s, then doubling up to 15 to 30 s
    (jittered, holding no slot), and is sent again until it is answered or the span's 15 minutes
    end. A span with a piece still waiting after a throttle then falls back as `throttled`, also
    when the breaker holds that piece. A wait for the breaker is not a try. An evaluator check gives
    each piece 2 tries. Its throttled pieces use up none and wait as a short check does (v10), until the
    caller's deadline, when the check fails as `timeout`.
    When the retries fail too, the fallback is counted and logged by the first failure's reason,
    and the usage line records the last one as `retryOutcome`. Only an answered batch is priced;
    the usage line records `retried`. `pii_redaction_model_pressure` counts `slot_wait` (once per
    span), `retry` (each call sent again) and `retry_succeeded` (once per batch or piece answered
    by one). The usage line's `durationMs` includes the waits; spend uses the answered call's
    own. Each Presidio request has its own 60 s. A batch of 400,000 characters or less is one
    request, so a single-call batch reaches Google DLP after 160 s at most (110 s unless its
    timeout opened the breaker, v11), plus the 2 minutes it
    may wait when throttled and the time of each refused call, which those 2 minutes do not count.
    A longer one is read in requests one after another (four or five for
    1,000,000 characters) and leaves for DLP at the first that fails, so a split span reaches it
    after 20 minutes at most, and after 16 when Presidio is down.
16. **Answers are kept per line, for a day (v13).** Every Strict redaction batch, below 8,000
    characters too, is read as lines: real breaks and JSON-escaped ones (`\n`, `\r`, `\u000a`
    with an odd count of backslashes before them), cut again around skipped tokens. A line of 40
    characters or more (after trimming) is looked up in the app's Redis under an HMAC of the piece
    cache's scope (ADR-213 v3: model, project, level, entities, threshold) and the line's text.
    The value is `[entity, start, end, score]` in the line's code points; no text is stored. TTL
    24 hours; a read waits 250 ms at most, then every line is sent.
    - A text with nothing held and nothing skipped is sent as before (whole up to 8,000, cut above
      it), and its sent findings, clipped to each line, become that line's answer.
    - A text that holds escaped JSON is read by lines even with nothing held, so its lines can be
      kept: sent whole, the model unfolds the escapes and its findings no longer place on the lines.
      When line answers cannot be kept (no key pepper, no store, a failed read, or no line of 40
      characters in the text), such a text of 8,000 or less goes whole, as before lines.
    - Otherwise only runs of consecutive unanswered lines are sent, one run up to a piece (4,000
      when the span splits, else 8,000), never across a skipped token. A run that would read as
      JSON on its own is sent line by line. When one line still would, the text is sent as before
      lines, whole or cut, its held lines and skipped tokens included: the model reads it with all
      its context, which Presidio would not match.
    - A text is masked from the placed findings of its sent runs plus its held lines. A name found
      anywhere in a text is masked in all of it, held lines included (decision 7).
    - **Markers are never masked again.** Ranges of known `[ENTITY]` and `<ENTITY>` markers, and
      their wrapping bracket (`<[PERSON]>`), are cut out of every finding.
    - **Skipped tokens are not sent and never masked:** a data URI's base64 payload of 16 or more
      characters (a shorter run after `;base64,` costs nothing to send), a hex run of
      32 or more with a letter and a digit, and a token of 64 or more `[A-Za-z0-9+/_-]` with mixed
      case and a digit, under 30% vowels and entropy of 4.5 bits or more a character.
    - Billing is unchanged: the span is priced on all its characters, held lines included
      (ADR-201). Usage `characters` counts the characters of text sent, an overlap of cut pieces
      once, and is 0 when nothing is sent; `held` counts texts with nothing sent.
    - A line answered in two places of one batch keeps every finding of both. A write unites its
      findings with the answer already kept for the line in one Redis script per key (v18), so
      neither a clean answer nor another span writing the same line at the same moment drops a
      kept name. The stored value keeps its shape, so the previous release reads it.
    - Only an answered span keeps lines; a span that falls back keeps none.
      **Trade-off, needs human review (masking):** a held line was answered with the context of the
      text it first came in. A name the model finds only from context (a first name alone, a
      nickname next to a surname on another line) can be missed when the same line returns in a new
      text, except where the new text's own sent lines name it (decision 7 masks it there too). The
      same context loss applies to lines sent as runs instead of the whole text. Lines under 40
      characters are always sent with their neighbours, so short name lines keep their context. A
      skipped token is stored as it came; a name hidden inside base64 or a random-looking token is not
      masked, as Presidio would not mask it either.
      Rejected: per-process holding of whole texts (decision 14: misses a prompt at a new offset and
      every other process); per-piece keys for redaction (a piece's cut moves with the text before it).
17. **A trace's spans share calls (v17).** A coalesced record-span job hands all its spans to
    redaction at once (`CommandHandler.handleBatch`). Spans at one level are sent in order, a span
    joining the open call while the call stays within 8,000 characters; a span is never cut across
    calls and a longer one goes alone, as before. Each span is still priced alone: the call's texts
    are billed per span under the span's own record key, so its request id, characters and price are
    those of the span sent by itself, and a retried job that groups spans differently bills nothing
    twice. Our cost, request fee included, is shared by characters. A span delivered twice in one
    job is sent in a second round, alone. A shared call that fails retries each span alone on
    Presidio, so only a span Presidio fails on reaches Google DLP, with that span's texts only: no
    more text goes to DLP than when spans were sent one by one, and a span Presidio answers keeps
    its answer. Each span is stored as its call answers and, outside production, every call is
    tried, so a call that fails marks only its own spans incomplete.
    Rejected: a wait window joining spans of a trace across jobs (adds latency to every span for
    the few traces split across jobs).
18. **A field rule's values go as one text, and are kept per field (v16).** Under a field rule
    (`pii.fields`) a span sends a few short values, about 74 characters a call in production. The
    model runs its whole pipeline (two GLiNER label passes and the Tracer) once per text, so cost
    followed texts, not characters, and no value under 40 characters was ever kept, so every span
    called the model.
    - **Packing.** In a single call, every listed field's value is sent as a line `key: value` of
      one text, first fit up to 4,000 characters; the key gives the model the context a bare value
      lacks. A value the model would reshape (escaped JSON it unfolds, edge spaces), or a pack that
      would read as JSON, goes alone as before. The packed answer must rebuild the model's own
      masked text exactly, or the batch goes to Presidio (`unplaceable`). Each value's findings are
      the packed findings cut to it: one that runs across two values masks both, a key is never
      masked. Split calls are not packed.
    - **Kept per field.** A field value's every line, short ones included, is kept for a day under
      the scope plus the field's key (`{ field }` added to the HMAC settings). A value is reused only
      under the same key: "Jordan" answered clean under `country` is sent again under
      `first_name`. A value nested under a listed key is labelled by the path from that key
      (`first_name.value`), and an attribute named for a listed field by that field's name.
      Other texts keep decision 16 unchanged.
    - Billing is unchanged: the span is priced on its values' characters, never the keys.
    - Measured with the fake model on 1,000 spans of six listed keys (about 235-character user
      turns): 1,000 calls and 6,000 model texts before; 1,000 calls and 1,000 texts after; with the
      same 40 transactions repeating, 40 calls and 40 texts after.
    - Rejected: joining spans of a trace across jobs (a job redacts its spans one after another, so
      a wait would only add latency); keeping short values without their field (a bare name or
      place is too open to context, decision 16).
19. **Short texts with no field rule go as one text too (v19).** The model runs once per text, so
    many short texts take several times the work the same characters take together. In a
    single call, texts no field rule lists are packed first fit into model texts of at most 1,000
    characters, a line `---` between two of them. Listed values keep packs of their own.
    - **Alone, as before.** A text over 1,000 characters, one with none to share with, JSON the
      model would unfold, and every text of a split call.
    - **No name crosses over.** The model's name rule repeats a found name in the whole model text
      ("Grace period" beside "Grace Hopper"). Its answer names the rule behind each finding
      (`recognition_metadata.source`): a `name_rule` finding is left
      out of a text only when another rule found that name in another text and not in this one.
      "Last, First" always stays: the rule answers it in place of the first name it found. A
      finding across two texts masks both.
    - **Kept as other lines are.** A line of 40 characters or more in a packed text is kept for a
      day (decision 16) as cut to its own text, so without names of its neighbours. What the model
      misses beside them has decision 16's trade-off: a kept line is not read again in a new text.
    - **Placed or refused.** As in decision 18, the packed answer must rebuild the model's own
      masked text, or the batch goes to Presidio. Billing is unchanged: a span is priced on its own
      texts, never on the dashes.
    - **Tested** on 1,070 synthetic public texts (337 names, 75 places, 91 other identifiers) with
      the model's published image, each text alone against packed:

      | sent as                      | names found | places | other | clean texts masked (of 517) | CPU, about |
      | ---------------------------- | ----------- | ------ | ----- | --------------------------- | ---------- |
      | each alone                   | 337         | 28     | 89    | 110                         | 100%       |
      | 1,000 characters, `---`      | 337         | 33     | 89    | 63                          | 45%        |
      | 1,000 characters, blank line | 336         | 31     | 89    | 63                          | 40%        |
      | 1,000 characters, line break | 335         | 31     | 89    | 61                          | 43%        |
      | 4,000 characters, blank line | 336         | 26     | 89    | 40                          | 48%        |
      | 4,000 characters, line break | 336         | 26     | 89    | 40                          | 51%        |

      With dashes one text lost a finding (a town the model had taken for a person) and five
      gained one. Texts change which false alarms they get: 47 fewer clean texts are masked, and 42
      get a mask they did not have. A rerun of every fourth batch, alone and packed in turn, used
      324 CPU seconds against 720, and all 22 packed answers rebuilt the model's masked text.

    - Rejected: 4,000 characters (loses places and an address), and a line break or blank line
      alone (the model reads neighbours as one sentence and loses a surname).

## The span deadline

15 minutes, from what was read in code and 2.5 ms per character, an estimate R3 found slightly low
(a 4,000-character call takes 10 to 12 s):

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
- **Batches of spans.** A job can carry up to 64 spans of one trace, storing at the end. Spans
  under 8,000 characters share calls (decision 17); a longer span is still sent alone, one after
  another, so their deadlines add up: the 15 minutes bound a span, not a job.

The last three are why the deadline is not hours. A backlog over 15 minutes means the process is
short of capacity, which a longer wait hides and more slots or pods fix.

## The load test on the real model

R3 ran on 2026-12-07 against a copy of the model on a dev Lambda (arm64, 7,168 MB).

With the concurrency cap at 300, 25 processes sent 608 short batches at 1.5 a second together with
355 long spans of 25.0 million characters:

| measure                            | result                                    |
| ---------------------------------- | ----------------------------------------- |
| most calls at once                 | 227, of which 200 split                   |
| short batches, p95                 | 21.1 s, against 20.6 s without long spans |
| short batches, p99                 | 25.0 s, against 22.0 s without long spans |
| throttles and fallbacks            | none                                      |
| longest span                       | 376 s                                     |
| characters a second, per process   | 2,866 (median)                            |
| one call of 4,000 characters, warm | about 10 to 12 s                          |

With the cap lowered to 30, all 27 long spans were answered but 58 of 178 short batches fell back
to Presidio: 54 as `breaker_open` and 4 as `throttled`. One throttle opened the single-call breaker,
its retry went out at once and was throttled too, and the process then skipped the model for 2
minutes. v9's rule for short batches is the answer to this, and it ran on the real model the same
day, with the old rule for long spans (a throttle was one of a piece's 3 tries):

| run                                                      | short batches                                              | long spans                                                  |
| -------------------------------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------------- |
| cap 30, 5 processes, the same demand as above            | 0 of 178 fell back (58 before)                             | 27 of 27 answered                                           |
| cap 30, 15 processes, 2.5 short batches a second         | 0 of 749 fell back; p95 27.6 s, p99 53.7 s, slowest 69.0 s | 30 of 81 fell back, all `throttled`; longest answered 810 s |
| cap 15, short batches only, about 1.8 times its capacity | 81 of 497 fell back after the full 2 minutes               | none sent                                                   |

In the second run one further long span had no result, because the test's spending guard stopped its
process. The 30 fallbacks of that run are the reason a throttle no longer uses up a piece's tries.
The split breaker opened 67 times in it, and once the short batches had ended the model often ran
fewer than 10 calls at once.

The second run was then repeated with the rule for long spans and the 1 minute cool-down:

| measure                      | old rule for long spans         | v9                  |
| ---------------------------- | ------------------------------- | ------------------- |
| long spans answered          | 50 of 81 (30 fell back, 1 lost) | 81 of 81            |
| longest long span            | 810 s                           | 702 s               |
| short batches that fell back | 0 of 749                        | 0 of 749            |
| short batches, p95 and p99   | 27.6 s and 53.7 s               | 31.7 s and 63.7 s   |
| slowest short batch          | 69.0 s                          | 97.4 s              |
| most one short batch waited  | 63.0 s of its 120 s             | 88.5 s of its 120 s |
| refused calls, short / split | 482 / 601                       | 700 / 890           |

Long spans no longer give up, so they compete with short batches for longer. Each rule ran once, so
small differences may be chance.

A longest wait of 4 s before jitter was run against 15 s. Fallbacks were the same within one batch,
with up to 2.2 times as many refused calls. Each setting ran once. 15 s stays.

What it does not show: the text was synthetic, the runs took 6 to 14 minutes, the callers were
outside AWS, and the rate of short batches in production is unknown. Before the split flag leaves one
organisation, compare production's most calls at once and its throttles with the cap of 300.

## The split breaker at the cap

Whether a throttle should still count towards the split breaker was decided by simulation: the real
services under a fake clock, the demand of the second run above (15 processes, cap 30), 8 random
seeds, and a model that takes 2.55 ms a character and frees a place 1 ms or 50 ms after its answer.
With the old rule, its 2 minute cool-down and 1 ms it gives what the real run gave: 26 to 38 of 81
long spans fall back and the breaker opens 65 to 81 times. Fallbacks are over all seeds, the rest is
the range of the seeds:

| rules                                                        | place freed after | short fallbacks | short p95    | short p99    | long fallbacks | longest span | refused calls, short and long  |
| ------------------------------------------------------------ | ----------------- | --------------- | ------------ | ------------ | -------------- | ------------ | ------------------------------ |
| old: a throttle uses up a try, breaker open for 2 minutes    | 1 ms              | 4 of 5,859      | 23 to 55 s   | 40 to 111 s  | 239 of 648     | 900 s        | 399 to 953, 586 to 704         |
|                                                              | 50 ms             | 1 of 5,859      | 24 to 54 s   | 52 to 111 s  | 313 of 648     | 900 s        | 415 to 912, 625 to 772         |
| no try used, throttles open the breaker for 2 minutes        | 1 ms              | 4 of 5,859      | 23 to 45 s   | 45 to 120 s  | 188 of 648     | 900 s        | 386 to 819, 670 to 834         |
|                                                              | 50 ms             | 1 of 5,859      | 24 to 57 s   | 41 to 110 s  | 289 of 648     | 900 s        | 405 to 984, 661 to 904         |
| no try used, throttles never open the breaker                | 1 ms              | 2,043 of 5,859  | 124 to 129 s | 134 to 139 s | 0 of 648       | 469 s        | 4,209 to 4,622, 6,760 to 7,247 |
|                                                              | 50 ms             | 2,037 of 5,859  | 126 to 130 s | 136 to 139 s | 0 of 648       | 472 s        | 4,089 to 4,764, 6,775 to 7,128 |
| **v9: no try used, throttles open the breaker for 1 minute** | 1 ms              | 14 of 5,859     | 25 to 60 s   | 44 to 120 s  | 0 of 648       | 853 s        | 523 to 1,034, 798 to 1,102     |
|                                                              | 50 ms             | 8 of 5,859      | 26 to 58 s   | 54 to 120 s  | 0 of 648       | 791 s        | 518 to 1,033, 885 to 942       |

With the cap at 300 and 25 processes nothing was throttled, so every setting gave the same: no
fallback, short p95 20 s, longest span 347 s.

Without the breaker, long pieces take the places short batches wait for, and a third of the short
batches fall back. So a throttle still counts. With the 2 minutes the breaker had, its cool-downs
kept pieces waiting while the model had room: 477 of 1,296 long spans fell back in both timings
together. **With 1 minute none did, and 22 of 11,718 short batches fell back instead of 5.** 1 minute
was chosen for the fewest fallbacks overall in a case this overloaded.

No call times out in that simulation. A second one has a single process, a model that answers no
split call for 10 minutes and then works, and long spans of 10,000 to 80,000 characters arriving
through the outage and 5 minutes after it, 8 seeds each:

- **Probes.** Once the breaker had opened, probes went out 110 s apart (the 50 s cap and the minute),
  5 at most in an outage. With 2 minutes they were 170 s apart, 3 at most.
- **Recovery.** The first span was answered within 2 and a half minutes of the outage's end. Nearly
  every span that arrived after it was answered: 2 of 346 fell back, both in the busiest case, where
  one process is given as much text as it can clear.
- **Spans of the outage.** Some still fall back as `timeout`, because a timed-out probe uses up one
  of its piece's 3 tries, and the same piece takes every probe until it has none left, whatever its
  span's length. So about every third probe costs a span, with either cool-down, and the shorter one
  sends more probes:

| one span every, on average | fell back with 1 minute | fell back with 2 minutes |
| -------------------------- | ----------------------- | ------------------------ |
| 10 s                       | 169 of 482              | 181 of 482               |
| 30 s                       | 20 of 169               | 24 of 169                |
| 120 s                      | 16 of 46                | 10 of 46                 |

## Constants

| name                                       | value                                                                                                                                                                                                                                                                                                                                                                                                    | purpose                                                                       |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS` | 8,000                                                                                                                                                                                                                                                                                                                                                                                                    | most characters a span sends in one call (unchanged)                          |
| `PII_REDACTION_MODEL_MS_PER_CHARACTER`     | 2.5 ms (v14)                                                                                                                                                                                                                                                                                                                                                                                             | the estimate a span is shed by when it cannot finish                          |
| `PII_REDACTION_SPLIT_ORGANIZATION_RESERVE` | 100,000 characters (v14)                                                                                                                                                                                                                                                                                                                                                                                 | the most room kept, past what it holds, for each organization that holds less |
| `PII_REDACTION_SPLIT_RESERVES_SHARE`       | 0.5 (v14)                                                                                                                                                                                                                                                                                                                                                                                                | the most of the backlog, less larger holders' spans, those reserves may keep  |
| `PII_REDACTION_SPLIT_BACKLOG_SHARE`        | 0.85 (v14)                                                                                                                                                                                                                                                                                                                                                                                               | the share of a span's time left its estimate may fill                         |
| `PII_REDACTION_MODEL_SPAN_DEADLINE_MS`     | 900,000 ms                                                                                                                                                                                                                                                                                                                                                                                               | a redaction span's waits and calls, then Presidio                             |
| `SPLIT_RUN_RULES`                          | redaction: 3 tries a piece, throttles not counted, 1 s throttle wait doubling to 15 s before jitter until the span's deadline, waits for the breaker; evaluation: 2 tries, throttles not counted, 250 ms throttle wait doubling to 4 s before jitter until the caller's deadline, never waits for the breaker, 10 calls at once for one text, a call its caller cut holds its slot for 5 s after the cut | what differs between the two callers of split calls                           |
| `SINGLE_CALL_RULES`                        | redaction: 1 s throttle wait doubling to 15 s before jitter, 2 minutes in all; evaluation: 250 ms doubling to 4 s before jitter, until the caller's deadline                                                                                                                                                                                                                                             | what differs between the two callers of single calls                          |
| `PII_REDACTION_MODEL_PIECE_CHARACTERS`     | 4,000                                                                                                                                                                                                                                                                                                                                                                                                    | most in a split call; a whole text gets up to 8,000 (v12)                     |
| `PII_EVALUATION_PIECE_CHARACTERS`          | 1,000                                                                                                                                                                                                                                                                                                                                                                                                    | most characters in one call of an evaluator check (ADR-213)                   |
| piece overlap                              | 200                                                                                                                                                                                                                                                                                                                                                                                                      | after a cut; a span's 500 inside a run (v15)                                  |
| aborted call slot hold                     | 60,000 ms from start                                                                                                                                                                                                                                                                                                                                                                                     | the model's 55 s deadline + 5 s stop grace                                    |
| `PII_LINE_ANSWER_MIN_CHARACTERS`           | 40                                                                                                                                                                                                                                                                                                                                                                                                       | shortest trimmed line whose answer is kept (v13)                              |
| `PII_LINE_ANSWER_TTL_MS`                   | 86,400,000 ms                                                                                                                                                                                                                                                                                                                                                                                            | how long a line's answer is kept in Redis (v13)                               |
| skipped tokens                             | hex 32, token 64, entropy 4.5, vowels under 0.3                                                                                                                                                                                                                                                                                                                                                          | never sent, never masked (v13)                                                |
| `MODEL_CALL_RULES`                         | `single`: 50 s a call, unlimited, 3 timeouts in a row open its breaker for 1 minute (v11); `split`: 50 s a call, 8 slots per process, queued, 8 timeouts or throttles in a row open its breaker for 1 minute; `check`: as `split`, with 40 slots, and throttles do not count                                                                                                                             | the time, slots and breaker of each context, in one table                     |

## Invariants

| invariant                         | meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | how, and its test                                                                                                  |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| never raw                         | no text is stored with a finding the model reported left unmasked                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | all-or-nothing fallback; seam fixture asserts zero unmasked tokens                                                 |
| offsets index the raw piece       | a mask lands on the characters the model found                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | decision 5 guard; fixtures: JSON lines, `NaN` JSON, U+0085 edge, emoji before a name                               |
| no worse than today               | a span under 8,000 and a span that falls back get exactly today's result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | single-call result unchanged (its event only gains the context header); existing tests stay green                  |
| no caller waits for ever          | a redaction span reaches Presidio within 15 minutes, its waits included; a short batch waits at most 2 minutes for a full model and never for the breaker; an evaluator check ends at its caller's deadline and never waits for the breaker                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | span deadline; fake-clock unit tests                                                                               |
| a long span starves none          | an admitted span waits only for the spans admitted before it, so a span admitted later never delays it, and it goes to Presidio before any call when it cannot finish behind them (by the estimate; a slower model can still make it miss at its deadline). While other organizations have spans on the slots, a span that would leave one holding less no room to catch up with it (by up to 100,000 characters as sent, all that room at most half the backlog less what larger holders have) is shed, and no room is kept for a larger holder, so each smaller one can still add a span of up to that room (at least half of what the larger one holds, when many share it) unless another organization's single long span, or the spans of one that holds less still, used it first; an organization with no span on the slots can still find the backlog full, and idle slots never shed a span that fits. All of it is per process: throttles caused by other pods on the same model are not in the estimate (v14) | oldest first, organization share; fake-clock unit tests and the load test                                          |
| HTTP targets unchanged            | self-hosted and Kubernetes keep today's 8,000 cap                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | target check; unit test on an HTTP target                                                                          |
| billed once                       | one spend record per span, its characters counted once, overlap never                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | ADR-201 rev; 20,000-char span bills 20,000                                                                         |
| short spans unharmed by long ones | a split call's throttle never opens the single-call breaker                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | split-only breaker; unit test                                                                                      |
| a full model is not a down model  | a throttle never makes another short batch skip the model, nor opens or extends a cool-down of the single-call breaker or of the checks' breaker; it never uses up a try of a piece, so a check throttled to the end fails at its caller's deadline, and a redaction span waits on, so such a span leaves the model for its throttles only at its 15 minutes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | decisions 11 and 15; unit tests, and a simulated model with a hard concurrency cap                                 |
| matches the unsplit call          | a name found in one piece is masked wherever one unsplit call would mask it in that text, but for the differences decision 7 lists                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | decision 7; the cases of the model's own name rule tests, and unit tests of each listed difference that has a rule |

| markers stay markers | a mask never lands inside, over or around a known redaction marker (v13) | decision 16; marker range unit tests |
| a held line is no less masked | a line cleared from its kept answer gets every mask a kept answer for it gave, plus any name its new text names elsewhere; the context loss is decision 16's trade-off | decision 16; line reuse unit tests |
| a packed value is no less masked | each value of a packed text gets every finding of the packed answer that touches it; an answer that does not rebuild the model's masked text goes to Presidio | decision 18; pack rules and span unit tests |
| a packed text masks no neighbour | a name repeated by the model's name rule stays in the texts another rule found it in | decision 19; loose text pack unit tests |

## Assumptions

| assumption                                                                                                | what breaks if false                                                                                                                                                                                                                                       |
| --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| a 4,000-character call takes about 10 to 12 s warm (measured by R3 on a dev Lambda copy, arm64, 7,168 MB) | a slower model clears fewer characters in a deadline; R3 measured 2,866 characters a second per process (median)                                                                                                                                           |
| at most 25 pods call the model at once on Cloud                                                           | the reserve of 300 is shared thinner and throttles rise. Once the processes' split slots together reach the reserve (38 processes at 8; checks add up to 40 a process since v10), long spans can hold all of it and a short batch can use up its 2 minutes |
| a cut of escaped JSON rarely reads as JSON on its own (v4: every long text sampled was escaped JSON)      | such pieces send the span to Presidio; counted as `unplaceable`                                                                                                                                                                                            |
| the model's prep stays as read on 2026-11-25 and its name rule and escapes as read on 2026-12-07          | the guard keeps offsets safe (it falls back), but the copy of the name rule drifts without a failing test here: its cases are copied, so a change to `namerule.go` or `escapes.go` must bring its cases to this copy                                       |

## Gates

| path                                         | reversible?                            | blast radius                            | gate                                                                                                                                                                                                                                                                                                                                                                                                                              |
| -------------------------------------------- | -------------------------------------- | --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| masking of split spans (decisions 3-7, 10)   | no: a missed mask stores customer text | large                                   | human review of the PR, plus the seam fixture, the guard fixtures and the name rule cases in CI; ships behind the existing model flag, so one org first                                                                                                                                                                                                                                                                           |
| billing of split spans (ADR-201 rev)         | no: money                              | large                                   | human review; unit test of the fact; the Cloud price ADR stays as is                                                                                                                                                                                                                                                                                                                                                              |
| concurrency, budget, breaker (8, 9, 11)      | yes                                    | large (every Strict org on a pod)       | automated: unit tests with a fake clock; R3 load test on the dev Lambda before the flag widens                                                                                                                                                                                                                                                                                                                                    |
| shared reserve of 300 (decision 9 trade-off) | yes                                    | large (short spans of every Strict org) | R3 load test on the Cloud dev Lambda, before the split flag leaves one organisation. Pass: short-span p95 unchanged with split on, and long spans of mixed sizes answered with no fallback at the expected rate. Run once on 2026-12-07 (see "The load test on the real model"); v9 also ran at a cap of 30 with no fallback. Before the flag widens, production's most calls at once and its throttles are compared with the cap |
| split on for one organisation                | yes                                    | small (one organisation)                | the existing per-organisation flag (`feature-flag.ts:55`, new key `release_pii_redaction_model_split_enabled`, off by default); no env var, column or allowlist                                                                                                                                                                                                                                                                   |
| held texts (decision 14)                     | yes                                    | large (every Strict org on the model)   | unit tests: size ranges on the whole span before holding (8,001 held with split off goes to Presidio, priced for nobody), every long text of a split span sent whole and held (v12), scope keys, ten minutes and 256 entries; human review of the PR                                                                                                                                                                              |
| line answers (decision 16)                   | no: a missed mask stores customer text | large (every Strict org on the model)   | human review of the PR; unit tests of layout, plan, markers, skipped tokens, held-line names, Redis down and slow, failed spans; Redis integration test of the day TTL                                                                                                                                                                                                                                                            |
| field packing and keeping (decision 18)      | no: a missed mask stores customer text | the organisations with a field rule     | human review of the PR; unit tests of packing, cut findings, refused answers, keys per field; Redis integration test across two processes                                                                                                                                                                                                                                                                                         |
| G1 one channel, no new setting               | yes                                    | small                                   | review: `PII_REDACTION_MODEL_ENDPOINT` is read once; no second channel; split calls use `detect(request, { context })`                                                                                                                                                                                                                                                                                                            |
| G2 context rules in one table                | yes                                    | small                                   | typecheck: `MODEL_CALL_RULES` is a `Record<ModelCallContext, ModelCallRules>`; grep: no `context === "split"` outside it                                                                                                                                                                                                                                                                                                          |
| G3 "can split" is the channel's              | yes                                    | small                                   | typecheck: only `SplittingPresidioChannel` (the Lambda channel) accepts `split`; a split call on the HTTP channel fails to compile                                                                                                                                                                                                                                                                                                |
| G4 the diff stays small                      | yes                                    | small                                   | review: nothing v2 added that v3 does not need (split setting, split target, second channel and its tests) is in the PR                                                                                                                                                                                                                                                                                                           |
| docs, picker note                            | yes                                    | small                                   | none beyond the PR                                                                                                                                                                                                                                                                                                                                                                                                                |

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
- The 4,000 comes from the issue. R3 ran with it and compared no other size.
- v9's rules for long spans, the piece's waits and the 1 minute cool-down, have not run on the real
  model.
- In an outage the same piece takes every probe until its 3 tries are used up, so a span falls back
  although its 15 minutes are not over (see "The split breaker at the cap"). Not counting a probe's
  timeout as a try, or giving each probe to another piece, would avoid it; neither is built or
  simulated.
- A throttled short batch holds its ingestion job for up to 2 minutes more. A model full for long
  can so hold a worker's job slots, as waiting long spans do (see "The span deadline").
- The load test of v7 (`pii-redaction-model.load.unit.test.ts`) runs the real services over a fake
  model with a fake clock, at 2.5 ms a character, 2% of calls throttled and 0.5% never answered.
  One process cleared 31 spans of 2,200,000 characters in 757 s, about 2,900 characters a second.
  Spans arriving for an hour had no fallback up to 3,200 a second and some at 3,400; over about
  2,900 the backlog grows, and the 15 minutes absorb it for a while. It says nothing about the real
  Lambda's speed, throttling or cold starts.
- A cut depends only on the text before it, so a conversation sent again with more messages at its
  end repeats its leading pieces exactly. Decision 14 holds whole texts, so it misses these. In a
  made-up conversation growing to 200,000 characters, 89% (10,000 a turn) to 97% (1,500 a turn) of
  the characters sent were in pieces already answered. Holding answers by piece would save those
  calls where the turns reach one process within the ten minutes; real traffic is not measured.
- A guardrail check keeps the 200-character overlap (decision 3, ADR-213), so a whitespace-free
  value of over 201 units across one of its hard cuts is held whole by no piece, and the request
  goes through to the provider with it. Repeating 500 there takes 15 pieces instead of 10 at
  8,000 characters, two waves of 10 calls, against a gateway guardrail's 15 s. Not decided;
  follow-up.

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
- v9, 2026-12-07: R3 ran on a dev Lambda copy. At the cap of 300 nothing fell back; at 30, a third
  of the short batches did. A throttle no longer opens the single-call breaker, and a throttled
  short batch waits up to 2 minutes for room before it falls back (decisions 11 and 15). An
  evaluator check keeps its one immediate retry. The estimate of a 4,000-character call goes from 9
  to 10 s to 10 to 12 s. Run again at 30 with these rules, no short batch fell back, but 30 of 81
  long spans did under the heavier demand. So a throttle no longer uses up one of a redaction
  piece's 3 tries, and a span still throttled at its 15 minutes falls back as `throttled` (decisions
  9 and 15). It still counts towards the split breaker, whose cool-down goes from 2 minutes to 1
  (decision 11): in simulation 0 of 1,296 long spans fell back instead of 477, for 22 of 11,718
  short batches instead of 5. On the real model at 30, all 81 long spans and all 749 short batches
  were then answered. The split flag waits for production's own numbers.
- v10, 2026-12-08: the pieces of evaluator checks leave the split slots and the split breaker for a
  context of their own, `check`, and are 1,000 characters long (decisions 9 and 11, ADR-213). A throttled
  check waits for room until its caller's deadline, and throttles do not open the checks' breaker
  (decisions 11 and 15). Redaction is unchanged.
- v11, 2026-12-08: the single-call breaker opened on one timeout for 2 minutes, so one cold start
  of the model Lambda (about 70 s, over the 50 s cap) sent every organization's short batches on
  that process to Presidio for 2 minutes. It now opens after 3 timeouts in a row, as the split and
  check breakers count theirs, and stays open for 1 minute: the shortest round value longer than
  the 50 s cap of its probe (decision 11). A timeout below the count is not retried and its batch
  or check falls back as `timeout`, as before; the one that opens it is still retried as its probe
  (decision 15). So a batch that is not throttled reaches Google DLP after 110 s, or 160 s when its
  timeout opened the breaker. A refusal in time between timeouts starts the count again, and the
  retry's send after throttle waits holds off the next probe until it ends (decision 11).
- v12, 2026-12-08: a local load test found an agent's system prompt of 4,000 to 8,000 characters,
  repeated on every span as its own attribute and in the message list, sent to the model on every
  split span: it was cut there, and a cut answer differs from the one it gets alone, so decision
  14 never held it. A text of 4,001 to 8,000 characters in a split span now goes whole in a call of
  its own (decision 3): its answer is the one it gets alone, held for ten minutes and reused for
  the exact same text only. Masking of such a text is now exactly its unsplit answer, with no cut
  to place, and pricing is unchanged (the whole span, ADR-201). Ten spans of 30,000 characters
  sharing a 6,000-character prompt send 258,170 characters instead of 314,190 (the prompt once
  instead of 20 pieces). A whole call of up to 8,000 takes up to about twice a piece's 10 to 12 s,
  as a single call of that size does today, within the 50 s timeout.

- v13, 2026-12-12: one paid organisation sent about 157 MB of span text a day of which 3.6% was
  distinct lines: the same system prompt in its own attribute and inside the message list, at a
  new offset every span. Decision 14 held only whole texts in one process, so most of it was sent
  again. Decision 16 keeps answers per line in Redis for a day and sends only unanswered lines,
  for every batch size; decision 14 is removed. Markers already in a text are never masked again,
  and base64, long hex and random tokens are skipped. In the fixture of
  `pii-line-answers.reuse.unit.test.ts` (a 150-line prompt, 25,139 characters a span) the second
  span sends 157 characters instead of the whole span. The masking change needs human review.

- v16, 2026-12-15: with a field rule on, the organisation it was made for made 73,000 model calls
  on 15 Dec of about 74 characters each (3.8 texts a call), at about the compute it cost before
  the rule, and no span was held since the rule: its values are under 40 characters.
  Decision 18 packs a span's listed values into one model text and keeps short values per field.

- v15, 2026-12-14: a load test planted a 262-character whitespace-free address (a long token,
  as in base64 or minified JSON) across a cut. With no whitespace near the cut the cut is hard,
  the next piece repeated only 200 characters, and no piece held the value whole: the model found
  it in neither and it was stored unmasked. In a span, a cut inside a run of non-whitespace
  characters now starts the next piece at the later of the run's start and 500 characters back,
  never later than before, so no cut repeats less than 200 but where a start moves for
  placement (decision 3), and any whitespace-free value of up to 501 UTF-16 units across a cut
  (a long address, a URL) is whole in one piece. Base64, long hex and random tokens are not sent
  at all since v13.
  Pieces stay within the cap, each starts and ends later than the one before, so planning ends,
  and the placement guards and the widest-range merge are unchanged: a wider overlap only
  repeats findings the merge already joins. A piece from that start can be a whole JSON value
  the model would unfold, which would send the span to Presidio where the 200-character start
  did not; such a start moves up to 8 units on (repeating 492 to 500). A cut at whitespace
  after a moved piece can leave such a piece too, so its start moves the same way. The fallback
  to the 200-character start after that is a defensive guard that a hard cut does not reach. Cost, at hard
  cuts only: a piece moves 3,500 instead of 3,800. 1,000,000 characters with no whitespace take
  286 pieces instead of 264 (+8%); about 200,000 characters of one-line records take 61 instead
  of 54 for records of 3,800 (+13%), 60 instead of 56 for 3,999, and 57 as before for 5,300; a
  sweep of record lengths from 2,000 to 20,000 stays within +20%, the most at about 9,300. Per
  span the step is coarser: at most one extra call per hard cut, so a whitespace-free span of 11,001 to 11,600 characters
  goes from 3 calls to 4 (+33%), and about 44% of whitespace-free lengths from 8,000 to 40,000
  take one call more. These counts are for text seen for the first time: once its lines are held
  (decision 16), only the unanswered runs are sent, and one longer than a piece is cut the same way,
  repeat included. Rejected on cost: repeating
  half a piece, or the whole run where it fits a piece (each about twice the calls on such text,
  so a whitespace-free span that fits in 15 minutes today could miss its deadline and go whole
  to Presidio, which masks less). Evaluator checks keep the 200-character overlap at every cut:
  more would take more calls on text with no whitespace, two waves of 10 instead of one at
  8,000 characters, past a gateway guardrail's 15 s. A guardrail can so miss such a value
  (Open questions).
- v14, 2026-12-14: a local load test showed long spans missing their deadline together. Spans of
  the same size took the 8 slots call by call, so in a burst all of them progressed together and
  all reached their 15 minutes unfinished, each falling back whole after every call it had cost:
  20 spans of 300,000 characters and one of 1,000,000 sent 21 of 21 to Presidio; 30 of 100,000
  (29 at once, one 10 minutes later) sent 21 of 30, the rest ending at 887 to 899 s. Now a
  redaction span's calls take the slots oldest first, whatever the organization, and a worker
  keeps its turn from an answered call until its next call waits, so the turn never slips to a
  newer span. A span that cannot finish behind the spans before it, at 2.5 ms a character within
  85% of its time left, goes to Presidio at once as `busy` with the detail `backlog`, or at its
  first turn while it has sent nothing and the spans before it ran slower than estimated; a span
  that sent a call runs on to its deadline (decision 9). Billing, masking and the all-or-nothing
  rule are unchanged. On the same simulation: 5 of 21 on the model and 16 shed with about 7,000
  characters of calls wasted instead of 2,851,366 (7,000,000 characters need 40 minutes, so about
  a third can fit); 24 of 30 on the model, 6 shed before any call, instead of 9. Oldest first was
  chosen over shortest first because only it lets admission count exactly what a span waits for:
  under shortest first, every shorter span arriving later goes ahead, so a long span admitted in
  time can still miss and fall back after spending its calls, and under sustained load it never
  runs. Taking turns by organization was tried and dropped for the same reason: each organization
  arriving later takes a share of an older span's turns for as long as it keeps sending, which
  admission cannot bound, so a partly answered span could still miss. Trade-off: no organization
  is favoured; a short span behind a long backlog, its own organization's or another's, is shed to
  Presidio as `busy`, detail `backlog`, when it cannot fit, where before it took turns and every
  span risked the deadline. Evaluator checks keep their queue. A second review found three gaps,
  closed in the same revision: a failure retried at once now keeps its worker's turn, so the
  retry is not queued behind a newer span; a call whose slot is held after an abort keeps its
  turn until the hold ends, and the estimate counts held slot time, so turns and slots stay in
  step; and while other organizations have spans on the slots, a span that would eat into the
  room kept for them (what each holds and a reserve of up to 100,000 characters, the reserves
  together at most half the backlog, so many organizations with small spans do not shed every
  second span on empty slots) is shed, so a flood of one does not shed every other
  organization's spans. An organization's only span is never
  capped, since shedding every long span cost more than the noisy neighbour. A reserve rather
  than taking turns keeps the oldest-first order, so admission still counts exactly what a span
  waits for. Review
  of the PR found the share first counted every organization that sent a span in the last 15
  minutes, so after three organizations' short spans a fourth organization's second span above
  a quarter of the backlog was shed on idle slots; the share then counted only organizations
  with spans on the slots, so an organization with none can still find the backlog full, but idle slots never
  shed a span that fits. A share of 1/N of the backlog per organization with spans on the slots
  was then dropped too: one small span of another organization halved a flooding organization's
  room, shedding spans the backlog had room for, and the fix suggested in review,
  max(backlog/N, backlog less what the others hold), sheds nothing the backlog check does not, so
  it is no protection at all; a bounded reserve per other organization is. A later review found
  that reserve kept for every other organization alike, the flooding one included, so once a flood
  had filled its room the others' next spans were shed beside the empty reserve. Now a reserve is
  kept only for organizations that hold less, and only as far as they need to catch up, so
  organizations that hold about the same do not block each other at half the backlog; and the half
  is taken from what larger holders leave, or twenty small organizations could not use the half
  kept for them. The sum admitted is still bounded by the backlog check alone. Shedding at admission means sheds reach Presidio as spans arrive, where
  before they reached it together at 15 minutes. All of this holds per process: with many pods
  on one model, 30 of 120 long spans in the four-process load test still spent calls and fell
  back (60 before), as other pods' throttles are not in the estimate.
- v17, 2026-12-20: decision 17. On 15 Dec the organisation with a field rule made 73,000 model
  calls of about 70 characters, about five per trace, one per span. A coalesced job now sends its
  short spans together: 1,000 five-span traces made 5,000 calls before and 1,000 after, same
  characters and texts, same spend facts.
- v18, 2026-12-20: every kept answer, line or piece, is written by one Redis script that unites
  the held findings with the new ones. The read before the write left a race: three spans keeping
  the same line at once, two with different names, kept only the last name written, so the other
  was reused unmasked. A clean answer over a held one writes nothing, so it never renews it; a
  held value the reader would refuse counts as none; scores keep their shortest exact form. The
  value is still `[[entity, start, end, score]]`.
- v19, 2026-12-27: decision 19. Short texts with no field rule are packed as the listed values are,
  in packs of 1,000 characters, so the model's work follows characters.

## References

- ADR-201 (revised alongside), langwatch/tasks#1226, `modules/data-privacy/specs/span-pii-redaction.feature`,
  `modules/data-privacy/specs/pii-redaction-billing.feature`.
