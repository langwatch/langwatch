# ADR-004: A daily run is Langy reading one board for one person

**Status:** Decided. Amended 2026-12-11, Decided by the product owner: a project schedule belongs
to its project and may write in its own scope, and a personal schedule runs with its person's
full permissions (see "Amendment 2026-12-11" below; [ADR-232](../../../dev/docs/adr/232-team-langy.md)
decisions 13 and 15). ADR-232 proposes narrowing project and personal schedule runs to reads
(decisions 18 and 13), and an Only me board's schedule is Proposed (decision 15); each waits for
the product owner's sign-off. The amendment is not built yet: the code follows the rules in
Decision until it is.

**Behavioural contract:** [The daily insights run](../specs/insight-daily-run.feature),
[The daily insights run before a wider rollout](../specs/insight-daily-run-hardening.feature)
and [Unattended Langy turns](../../langy/specs/langy-unattended-turn.feature).

## Context

ADR-003 left one writer missing: "a scheduled run will file for a named person". This
ADR decides what that run is and what wakes it. A person turns the run on for a board,
and their schedule wakes it once a day; an operator asks for one run with a task. Both
start the same run.

A run reads customer trace text with nobody watching. That text may carry
instructions. So the run is built on two facts that do not depend on Langy behaving:
Langy holds no write permission but sending a trace, and nothing Langy says decides who
an insight is for.

## Amendment 2026-12-11: schedules that may write

Team Langy ([ADR-232](../../../dev/docs/adr/232-team-langy.md)) gives each scope one Langy and
one team feed ([ADR-006](./006-team-feed.md)). A product owner decided that its schedules may
change things in their project, for example fix a broken graph a run notices: "Schedules run at
full project access in their own scope." For project schedules this replaces the rules "One
aggregate per person and board", "The run acts as the person", "Langy only reads", "The run's
conversation is the person's own" and "The setting is the person's own". ADR-232 decision 13
(Decided) also changes personal runs: a personal schedule's run no longer holds the read-only
allowlist ("Langy only reads") but every permission its person holds. The rest of this record
holds.

**Proposed narrowing (ADR-232, decisions 18 and 13; security review, waits for the product
owner's sign-off).** Every schedule run would keep "Langy only reads": a project schedule's
allowlist drawn from the team key (decision 18), a personal schedule's from its person (decision
13's read-only limit). A change a project schedule's run finds would be offered as a button on
its card and made in the team turn that a team member's press starts; a change a personal
schedule's run finds would be made in a new conversation its person starts. Until the product
owner signs them off, the rules above stand.

**This amendment depends on decisions of ADR-232:** 4 (a dashboard follows its data scope), 6
(team membership), 8 (the team key), 13 (a personal schedule's full permissions), 15 and 16 (a
schedule on a dashboard, and a board moved to Only me) and 18 (the proposed narrowing). Of these,
4, 13's part on personal schedules, 15 and 16 are Decided; 6 and 8 are ADR-232's design; 13's
limits, the Only me part of 15, and 18 are Proposed. If any of them changes at sign-off, this
amendment changes with it.

**A project schedule belongs to its project.** It holds plain instructions and a time, and owns
one team conversation, which every run continues (ADR-005, D1). No person owns it, so a person
leaving the organisation does not turn it off.

**A project schedule's run has full project access, in its own scope only.** The scope is an LLM
Ops project, a gateway project or a governance project. The run's turn uses the scope's team key
(ADR-232, decision 8), which may read and write in that scope and nowhere else. Langy never
reaches another project from a project schedule: cross-project access comes from Braids
([ADR-201](../../../dev/docs/adr/201-braids-show-matching-spans-in-another-projects-traces.md)).
The team key reads no Only me board and no member's private conversation (ADR-232, decision 8).

**Only people with full access set one up.** A run can do whatever the scope's key can, so a
person with less access than that cannot create, change or turn off a project schedule. This is
the same check as team membership (ADR-232, decision 6).

**Personal schedules use the person's own full permissions** (Decided, ADR-232 decision 13). A
personal schedule (in a personal project, where coding agents live, or on a board above Project
scope; an Only me board's schedule is Proposed, ADR-232 decision 15) runs as its person with
every permission they hold at the time of the run, in every project they hold it in, and files
into their personal feed. Decision 13 proposes limits with it, one of which is that the run only
reads. Until the product owner signs them off, the run holds its person's full permissions.

**A schedule on a dashboard follows the dashboard's scope**, as its chat does. The rules live in
ADR-232, decisions 15 and 16: a Project board gets a project schedule that names the board; a
board above Project scope gets a personal schedule (an Only me board's is Proposed); a project
schedule whose board moves higher or to Only me stops, and a run under way when the board turns
Only me files nothing.

**The answer is still untrusted.** Trace text may still carry instructions, the customer's own
end users write part of it, and a run now holds write permissions. For a project schedule, what
bounds it is the key: it cannot act outside its scope, but inside it a planted instruction can
reach any write the team key holds. A personal schedule under decision 13 has no such bound: it
acts with its person's full permissions, so a planted instruction could reach anything that
person can write, in any project. Even under decision 13's proposed read-only limit, its key
holds trace ingest in every project it spans, and ingest cannot be held to the run's own trace
("Langy only reads", below), so a steered run could add a trace to any of them. A planted
instruction can also reach a later team turn through the scope's one saved session (ADR-232,
decision 18). Decisions 18 and 13 propose the structural limit: runs that only read. Filing is still done by the insight module from the stamped card only,
never from prose. Scenario tests check that a run does not follow instructions planted in trace
text and that a project schedule cannot act outside its project; the first is a check on the
model, not a gate.

Open questions:

1. What a scenario counts as a pass for a write inside the project.
2. Should a personal schedule's key be limited to its board's scope? (ADR-232, question 3.)

## Decision

For project schedules, the amendment above replaces some of these rules; it names which.

**One aggregate per person and board.** `insight_daily_schedule`, in the pipeline
`insight_daily_run`. Its id is derived from the project, the person and the board
pointer, so there is one by construction. Its stream holds the schedule's setting
(`configured`, `turned_off`), each run (`run_requested`, `run_started`, `run_settled`)
and a reconcile pass's request to arm (`rearm_requested`).

**The board is a pointer.** `{ kind: "dashboard" | "template", id, name }`. A stored
board is read through the dashboard module, as the person: every read names the board
and the viewer, so the dashboard module's own scope rules answer it. An Only me board
is its author's alone, and to anyone else it reads as a board that was deleted. A From LangWatch board is
named by its template id, and its widgets are read from `@langwatch/analytics-catalogue`,
the one copy of the catalogue the browser and the server both import. Each widget is named
`template:<templateId>:<key>`, which the dashboard widget API answers read-only. Only
the check that dashboards and custom charts are on for the project goes through the
dashboard module; the run reads the catalogue itself, as no person. Moving template reads
behind the dashboard module is pending. A finding filed from a template board keeps it as
`curated/<templateId>` and the widget by its key, as a chat on that board files it. A
template id the catalogue no longer offers reads as `board_unreadable`, not `board_deleted`:
a renamed or retired template turns its schedules off only after the skipped days, so a
release that brings it back before `INSIGHT_SCHEDULE_SKIPPED_DAYS_BEFORE_OFF` (7) days finds
them still on. After that, the person must turn each schedule on again.

**The run acts as the person, as they are when it runs.** Nothing about access is
stored. A gate asks, in this order: the project exists and takes writes, the
`release_insights` flag is on, the person exists and is active, they hold
`analytics:view`, the board exists and has widgets. Any "no" records `skipped` with
its reason and Langy is never called. Langy then asks again on its own side: its
unattended turn mints a key from the permissions the person holds at that moment. The
gate is asked a second time when Langy has answered, before anything is filed: a person
who lost access during the turn files nothing and the run ends `skipped`.

**Langy only reads.** The run starts a turn with `LangyApi.startUnattendedTurn`. That
turn's key holds only the short list of `view` permissions a board read needs, and
`traces:create` so the run's own turn reaches the person's project as a trace. Trace
ingest asks only the project and the permission, so the key cannot be held to the run's
own trace; a steered run could at most add a trace to that project. The key is never
borrowed from a running worker, and it carries no GitHub token. Every later turn
in the run's conversation keeps the same key ceiling. Filing is the
one write of a run, and the insight module does it.

**The method is Langy's own skill.** How a board is read and how the answer is shaped
lives in the skill `daily-insights` (`skills/daily-insights/SKILL.mdx`): the commands,
one query per command and on one line, the hourly steps before a total, what counts as
a finding, the key, when to use `renews`, no link, no file, ask nothing, write nothing.
The brief names the skill in one line and holds the facts of one run. The skill is
listed in `NATIVE_ONLY_SKILLS`, so it ships in the Langy image and never in the public
skills package, and its front matter says `internal: true`, so the composer's palette
never offers it. No skill chip can name it. An unattended turn withholds only the
flag-gated chart skills, so the skill reaches a run.

**The ask for actions is the brief's.** A card's actions and draft sit behind
`release_insight_actions`, and the skill ships in the image, so no flag can gate its text.
The skill only defines the two fields and says to propose them when the brief asks. The
brief carries the ask while the flag is on for the project. The run asks the flag again
before it writes: while it is off a filing stores no action and no draft, whatever the
answer held, and a renewal passes `actions: null`, so the card a renewed insight already
holds is kept rather than wiped by a flag flip.

**The ask for a new card field is the brief's too.** The Langy image and the app deploy
separately, Langy usually first, and an app refuses a whole card for one field its schema does
not list. So the skill asks on its own only for the fields every running app reads. A newer
field, such as a chart's axis titles (`yLabel`, `xLabel`), is asked for by the brief of the app
that reads it, on every run. Either side can then go live or be rolled back first, with one
exception: a turn already in flight, asked by the new app and read by an old one during a
rolling deploy or after an app rollback, can still have its card refused.

**The answer is untrusted.** Langy ends its answer with one insights card: a fenced
`langy-card` block of kind `insights` in its reply, which Langy's relay validates
against the card's schema and stamps as a typed part of the turn (Langy's ADR-060). The
card's schema is Langy's and the run maps it to its own finding schema, so Langy never
imports insight. The run reads the stamped part of the settled turn
(`LangyTurnSettlement.parts`) and never the prose. Writing a card is no command, so it
needs no permission the read-only key lacks. The module refuses the whole answer when
the turn holds no insights card, holds two, holds a card the relay had to repair from
JSON that was cut off, holds a key the card's strict schema does not list (the relay
then stamps no card), or hands back the example finding the skill shows. So an answer
cannot name an owner, a project or a board. A board and a window the card itself names
are for a person who saves a finding by hand; a run takes neither. For one release an
answer that carries no insights card at all may still end with the fenced block tagged
`langwatch-insights` holding `{ "findings": [...] }`, held to the same checks. The card
is read first: an answer with a card is never read for a block, and a card that fails a
check is not rescued by a block beside it.
A finding's title is at most 120 characters and its body 4,000,
and a finding that holds a web address refuses the answer with the reason
`finding_has_url`. What passes is cut to the run's maximum, and a widget id that is not
on the board is dropped. A finding's query is never Langy's own text. It is kept only when it
is a stored query of the widget the finding names, compared with white space aside and with
the run's step read as the step parameter (the brief has Langy write the step into the copy
it runs), and the board's copy is what is filed: the text the widget itself runs, with its window as the reserved
`dashboard_context_*` parameters where its author used them
([ADR-002](./002-pointer-and-fixed-date-evidence.md)). A query Langy wrote may name a database
or a date, and such an insight replays on one deployment or for one day only. The board's copy
is kept only when the analytics module's validation door admits it for the person. A query
that fails either check is dropped and its finding is filed without it. The owner is the run's
person, the board is the run's board, and the window of a finding's query is the run's own
window.

**Delivery is at least once.** The outbox may carry a run out twice. Every id and
instant is derived from the run: the Langy idempotency key is the schedule and run
id, each insight id is a digest of the schedule, the run and the finding's position,
and each filing is stamped with the run's slot. The brief is built only from what is
fixed for the run, so a repeat sends the same words and Langy answers with the same
turn. It lists at most 40 widgets, stays within 12,000 characters, and holds every name
a person wrote inside one marked block that it calls data. A renewal is stamped with
the slot too, and keeps an open insight open at that slot, so a repeat reads the same
open insights, writes the same brief and renews or files the same things. A new
insight's id is named by its finding's place in the answer, whatever the findings
before it did. The brief gives each window as the two flags a query is run with, the
step in seconds and the maximum, and beside its asks names no command and no field of a
finding.
A repeat whose brief differs is refused by Langy and recorded as `failed` with
`brief_changed`. The row keeps the first outcome a run recorded.

**A finding that repeats an insight renews it.** A finding may carry a `key`, a short
name for what was found that stays the same on a later day, and `renews`, the id of
the open insight it repeats. The brief lists the person's open insights for the board
by id, title and key, and the skill tells Langy to report a repeat with `renews`, not as new. The
key is kept in one spelling (lower case, words joined by hyphens) on the `filed` event
and the row, as `findingKey`. The run reads the person's insights again when Langy has
answered and matches each finding in this order: the insight `renews` names, then the
newest insight with the finding's key. Never by title. Only the person's own insights
for this board are candidates, filed before the run, and open at the run's slot or
marked done; so an id of another person, another board or no insight is ignored and the
finding is filed as new. A match that is open is renewed: one `renewed` event on the
insight's own stream with the run's body, tone, validity, window and source, stamped with
the run's slot. The insight keeps its id, title, pointer and query; a query it keeps
replays over the run's window with the values it was filed with. A match the person
marked done makes the run quiet for that finding: no renewal and no new insight. An
expired insight is no match, so finding it again is filed as news, unread. A second
finding for the same insight or the same key in one answer is dropped. Renewal changes
nobody's seen, done or kept state.

**Every run records an outcome.** `filed`, `nothing`, `failed` or `skipped`, each
with a reason where one applies. The outcome counts what was filed and what was renewed
apart; a run that only renewed is `nothing`, since seen again is not news. What was filed is
counted as the outcome is recorded, whatever the end, for a run a newer one replaced too: the
person's stored insights whose ids the run derives, from any attempt, and the ones this attempt
just filed, which may not be stored yet, each once. When the stored ones cannot be read, the
outcome says so (`isFiledCountUnknown`), its `filedCount` is only what is sure, both rows hold no
count, and no line its person reads claims a number or that nothing was filed. The operator's
list is the exception: its contract carries the outcome and no count, so such a run that found
nothing new still reads `nothing` there. A failure is thrown for the outbox to retry; the
last (fourth) attempt records `failed` first. One run is in flight per person and board. A
run that recorded no outcome within `INSIGHT_DAILY_RUN_EXPIRY_MS` of its start stops holding
the board. A request is answered with a request id, never a run id: whether it starts a run
is the worker's call, made after the answer. An event is taken only on the schedule its own
project, person and board derive.

**A run's limits keep an order.** A run waits 25 minutes for Langy's turn
(`INSIGHT_DAILY_RUN_TURN_TIMEOUT_MS` changes it, capped five minutes inside the lease), its
outbox lease is 35 minutes, and Langy's own turn ceiling is 4 hours (`LANGY_MAX_TURN_MS`),
so a run stops its own turn first and is never handed to a second pod while it waits. A run
with no outcome 80 minutes after it started is lost: room for two full turns and the retries'
waits rather than every attempt's whole lease, since a later attempt of a lost run finds
itself handed on and files nothing. The held key outlives the lease by five minutes.

**A run that failed says why.** The board's last run line names a failed run's cause
("Timed out 09:37 after 25 min · nothing was filed, the next run tries again"), and keeps
"nothing new" for a run that read the board and found nothing. The Insights inbox shows one
quiet notice per board whose run is on and whose newest run failed or never finished, gone
once a later run ends well. The notice is only for proven failures: a later run none of whose
queries could be confirmed clears it, and the board's own line says so, since keeping the
earlier failure would need a new column; we revisit this after a week of counts. The skill ends its answer with no card when its commands fail
and it read nothing, which the answer check refuses as `bad_output`. An empty card is a
quiet day unless its queries say otherwise. How they ended comes from the server's record of the
queries the turn's Langy keys ran (`LangyApi.findTurnKeyIds`, then
`AnalyticsApi.countLangyKeyQueries` for those keys between the run's start and the turn's
settlement, its `endedAt` from `LangyApi.awaitTurnSettlement`, or the time of reading when Langy
holds none, so a retry read later counts no later turn's queries); the turn's shell commands are never read to judge them. When
every recorded query failed, the card is refused as `bad_output`. A query still running at
settlement is unconfirmed. A record that holds none while the turn made a tool call on a board
that stores a query, or that cannot be read, leaves the run's queries tried but unconfirmed. A card with findings is not held
to this. A run none of whose queries is known to have worked says "couldn't confirm that any
query worked", and one that ran none "no query was run", never "nothing new"; a board none of
whose widgets stores a query, read by a record that holds none, keeps no counts and reads as
before. A run past its expiry with no outcome
reads as `lostRun` on the board's read until the next run records it as `failed` with
`timeout`; until then the board and the inbox say nothing of what it filed. A run whose last
attempt dies before it records anything is not recorded sooner than that: the lost run notice
covers it.

**The run's conversation is the person's own.** It shows in their Langy history
under a title that names the board and the day, with the origin `run`, and it sends
no push notification.

**The setting is the person's own.** Per person and per board: `undecided` until they
choose, then `on` with an hour (0 to 23), an IANA time zone and a maximum (1, 3, 5 or
10), or `off`. Three procedures read it, turn it on or change it, and turn it off. Each
takes `analytics:view` and names no person, so a caller reaches their own setting alone,
an administrator included. The writes are refused on an aggregate, and all three while
`release_insights` is off. Any board may be turned on, a From LangWatch board too. A
stored board is read as the person when they turn it on, so one they cannot open answers
`dashboard_not_found`, like one that does not exist; a template's pointer is kept as
sent, since no server reads the catalogue.
Turning off asks no board, so the run of a board that is gone can still be turned off.
The row keeps what they last chose while the run is off. There is no cap on how many
boards a person turns on.

**The control is lent to the board's header.** Analytics hosts and insight owns, so
analytics never imports insight: analytics' client declares an extension point,
`BoardHeaderActionToken`, with the board's kind, id, name and widget count, and its
board header draws every lender, on a stored board and on a From LangWatch board. Insight
lends "Daily insights" to it. `undecided` and `off` show a quiet switch; `on` shows one
dropdown with the schedule, how the last run ended, the way to Insights, the settings
and the switch that turns it off. The words say "around 09:00", because a slot is a
minute within the hour. The browser's defaults are 09, its own time zone and 3. Nothing
shows while `release_insights` is off, without `analytics:view`, or on an aggregate,
whose read answers `undecided` and whose writes are refused.

**A board never asks by itself, and the answer is the server's.** Opening a board opens
no dialog and writes nothing. A person who is `undecided` sees the quiet switch, and
turning it on sends the browser's defaults. Only the person's own choice stores `on` or
`off`, and the browser stores no answer of its own. Amended 2026-11-02: the board no
longer offers the run in a dialog; the quiet switch is the one way to turn it on.

**A write shows before it is folded.** A write is answered before the worker folds its
event, so the browser writes the new state into the cached read first, and puts the read
back and says so when the write is refused. The read hint then brings the folded row.

**The schedule is a wake per person and board.** The aggregate's process manager,
`dailyInsightsSchedule`, is keyed by the schedule and arms `nextWakeAt` itself, as a
report's schedule does. A slot is the chosen hour and a minute fixed by a digest of the
schedule id, read in the stored zone with `nextCronFireAt`, so "09:00" is "around
09:00" and one hour's schedules spread over it. A schedule runs once per calendar date
in its zone: the state keeps the slot of the last wake that ran, and no slot is armed or
taken on that date again. The cron helper answers the wall clock: an hour the clocks
skip runs at the next valid time that day, and an hour they repeat names its first
occurrence only. Every handler re-derives the wake from the state, so a setting changed
during the day arms from that instant: today when the new hour is ahead and no run
happened today, else tomorrow, and never a run at once. A wake handled six hours or
more after its slot starts nothing and waits for the next day. Off cancels the wake.

**A wake and a request start a run the same way.** Both write the one `runBoard` intent
the outbox carries to the run. While a run for the board is in flight neither starts a
second, and for a wake the run in flight stands for that date. A run that outlived
`INSIGHT_DAILY_RUN_EXPIRY_MS` is superseded: the new run is handed its id, and records it as `failed`
with `timeout` before its own outcome. Before it records its start, before it files and
before it records its outcome, a run asks its schedule's process whether it still waits on
it. An attempt of a superseded run that is still alive records neither and files nothing,
and one whose process cannot be read before it files files nothing either and ends
`failed/error`, so its replacement alone files for the board, and an older run never follows a newer
one onto the schedule's row: live, the row would take it, and a replay, which keeps a
run's first outcome, would not. A scheduled run is named by its slot. An
operator's run is no scheduled run and takes no date from the schedule. A run that ends
`skipped` with `board_deleted` turns the schedule off (`turned_off` by `system`), for a
schedule that is on and no other.

**Run now asks for the same run.** The board's dropdown offers Run now to a person who
holds `analytics:view` and `langy:create`, on a board that is on with no run in flight. A
From LangWatch board and a board with no widgets offer none, since the gate would always
skip the run. `runBoardDailyRunNow` sends the request an operator's task sends, for the
caller alone, so the run files into the same inbox. The server refuses it with
`validation_error` unless the caller's run on the board is on, its sentence in
`meta.formErrors` for the caller to show; an operator's request asks no setting. The
request answers its `requestId`, and the run it starts takes that id as its `runId`, so
the board's read names `runId` on both `runInFlight` and `lastRun`. The browser then waits
for the run with that id to show, with no standing poll: `run_started` and `run_settled`
hint the board's read, which is read again. A hint is published off the committed event,
not after the schedule row is folded, so it can outrun the row: the read it brought back
may show no run. No timer reads again for that. The next hint's read finds the run,
`run_settled` at the latest, so Langy may open late and never early. The only timer is the
one-shot expiry deadline below: it fires one read per request and never repeats, so it is
not one of the timer exceptions in ARCHITECTURE.md's "No timer polling". In flight, it
opens Langy on the run's conversation; settled first, it ends the wait, opening Langy if
the run has a conversation and otherwise telling the person how it ended or why it did not
start, from `lastRun`.

While a run is in flight, `runNow` requests nothing and answers that run's id, so the
browser follows it. The read cannot see a run the process holds before `run_started` (a
scheduled wake that fired, or a second tab that asked first), and the process drops a
request while it holds one, so that request's id never runs. The server cannot answer the
held run's id, as the service reads the row and not the process. So the browser also
follows another run that started at or after the request, in flight or settled with a
conversation: per schedule the process takes events in order, so such a run held the
request, and the request started nothing. A settled run is judged by its start, not its
settle: a lost run's last attempt that is still alive can settle itself, with its
conversation, after the request, and it started before it. The read answers the last run's
start on `lastRun.startedAt`. Every read of the last run (the setting, the person's run
list and the operator's list) takes it from the run in flight row once that row has taken
an outcome, and until then from the schedule row's `lastRun*`; that fallback covers boards
from before the row existed. A retried attempt appends its own, later `run_started` under
the run's key; the row keeps the first, as a replay does, so a run is judged by the same
start in flight and settled. A last run with no start kept (one that never reached Langy,
settled before the run in flight table existed, or settled after a third run overlapped
it) names none, and the browser takes it only when its `runId` is the request's: its turn
may have started before the request, so its settle time proves nothing. A lost run is
settled as `failed/timeout` with no conversation just before the run that replaces it
starts, so a settled run without a
conversation is never taken for the held one; a held run that never reached Langy leaves
the wait to its deadline. Run now answers `requestedAt`, the time the server recorded the
request on the clock that stamps a run's start, so the browser's clock never enters the
comparison. A scheduled run that settled before the request is shown as the last run, and
the wait goes on. A run that shows neither within `INSIGHT_DAILY_RUN_EXPIRY_MS` is lost.
The spinner ends at that instant, whatever the board read, and the browser reads the board
once more. That read gives the verdict, and the verdict has no timer of its own: if it
shows the requested run the wait ends as for any other read, opening Langy or telling how
the run ended; if it shows none, or fails, the browser says it could not confirm the run
started, and that a run already going still delivers its insights, since a run the process
held may have taken the request unseen; if it never answers, nothing is said and no panel
opens until a later hint's read, which replaces the stalled one, answers it: a run it
shows then opens as above. The verdict is owed for one more `INSIGHT_DAILY_RUN_EXPIRY_MS`
after the deadline was due, counted from when the page set it: a read that answers later
than that says nothing and opens nothing, since a hint may only have outrun its row or the
page slept past it. Within that time, and for every read while the wait goes on, a run counts only if its
`runId` is the request's, or it started before the deadline, which is `requestedAt` plus
`INSIGHT_DAILY_RUN_EXPIRY_MS`, both on the server's clock, so a browser clock that is off
moves nothing. A run that is neither is one that started after the deadline, and says
nothing of the request: it gives no verdict, not even "Couldn't confirm the run started".
A settled run that names no start is neither, and counts as no run. No run at all still says
the start could not be confirmed. An answer after the page is gone, the request is turned
off or a newer request was made acts on nothing. While a run is in flight the dropdown
offers to open it instead, and opening the dropdown reads the board again, since a run lost
with no hint leaves the board's last read showing it going.

The deadline counts from the answer to the request, and nothing but the end of the wait
moves it: the page's host is rebuilt on each change of the URL's query, and the notice
goes through the host of that moment. Turning the run off ends the wait at once, also when
the write is then refused and when it is sent before Run now has answered, so a board
switched off opens no panel and says nothing more. Losing the last widget does not end the
wait: the offer of Run now goes, "Starting a run." stays.

**A row of its own names the last started run.** The projection `insightRunInFlight` folds
`run_started` and `run_settled` into `InsightRunInFlightProjection`, one row per schedule,
beside the schedule's row and not on it: the schedule's projection table is never altered
(postgres-migration skill), and a new table is added in one release. `run_started` writes
`runId`, `conversationId` and `startedAt`: the last run that started, not only one in
flight. Its `run_settled` keeps them, so they carry the settled run's start, and writes
`lastSettledRunId`; the `run_settled` of a later run clears a start kept for the run
settled before, so a run that never started is not read as the earlier one. A
`run_started` that takes the place of a run still in flight keeps that run's id and start
(`overtakenRunId`, `overtakenRunStartedAt`), and `run_settled` writes the settled run's
own start (`lastSettledRunStartedAt`): a run that settles after a newer one started reads
its own turn's start, not its `since` nor the newer run's. A second `run_started` of the
run it names, or of a run already settled, leaves the row. Runs are ordered by `since`,
the instant the schedule's process started the run: `startRun` takes the later of the
event's instant and the worker's clock and stores it in `pendingRun.since`, a field the
process state has held since before Run now, so a worker of an older release that rewrites
the state keeps it; the next run's `supersedes.since` is read from that `pendingRun`. It
rides the `runBoard` intent, `supersedes`, and optionally `run_started` and `run_settled`,
so a worker of an older release strips it in transit. A run is ordered by `since ?? slot`,
and a tie is broken by `runId`, so every worker orders two runs the same way. A slot is
never after its start: an operator's run has `slot` = `at` and `since` = `max(at, now)`,
and a wake's slot is at or before its start. So a run without `since` is ordered by its
slot: an operator's later run that an older worker carried is still taken after a late
wake's run, and a run is never older than itself, so while it is still the row's newest,
its own outcome without `since` is ordered by the start the row kept for it. The rule is
`modules/insight/process/src/rules/insight-daily-run-order.rules.ts`. The instant is read
from the clock of the worker that started the run, so worker clocks that differ by more
than the time between two starts can misorder them; one run is in flight at a time, so
that time is at least the first run's duration, and a skew greater than a fast run's
duration is the residual. The other residual is a run an older worker carried, in a deploy
window. A late wake with no `since` is ordered by its slot, so it is older than a run that
started between its slot and its real start, and the row drops its start and its outcome.
And a late wake of this release that is lost can be replaced on an older worker, which
strips `supersedes.since` and shares no queue between a start and an outcome: the
replacing run's start can land first, and the lost wake's outcome, then ordered by its
early slot, is dropped when an operator's run settled in between, so the last run reads
that operator's run until the replacing run settles. When the row drops a late wake's
start and outcome, Run now is offered while that wake runs; a click on it starts nothing,
as the process drops a request while the wake holds the schedule, and the wait runs to its
deadline. Only this row guards on order: it keeps `newestRunId`, `newestRunSlot` and
`newestRunSince`, the last settled run's `lastSettledRunSlot` and `lastSettledRunSince`,
and that run's outcome (`lastRunAt`, `outcome`, `reason`, `filed`, `renewed`,
`conversationId`). It drops a start of a run older than its newest, and an outcome of a
run older than the last settled one. An outcome newer than the last settled one is taken
even after a newer run started, and that run stays in flight: a lost run's outcome that
lands after its replacement's start is the last run until the replacement settles.
`recordRunStarted` and `settleRun` share one queue per schedule (`serializeByAggregate`):
the lost run's outcome that a run records first is appended before that run's own start. A
command that exhausts its attempts blocks that queue both ways: an exhausted `settleRun`
holds back that schedule's starts, and an exhausted `recordRunStarted` holds back its
outcomes. The row is fed only as events are appended, to the projections the appending
release registers, and nothing replays it on its own: after a rollback to a release
without it and a roll-forward, the row misses the rollback's runs, and the last run read
from it is the run before the rollback until the next run settles. The schedule row's
guard is `lastRunId === runId`, so an immediate repeat of a run's outcome keeps the first;
its `skipStreakSlot` and `foldSkipStreak` are the one rule the process and the row share,
and `skipStreakSlot` is the slot of the newest run counted. Each read takes both rows
apart, with no join: a second query by schedule id. The setting names that run in flight
only while neither row names it settled, as the two projections fold in their own lanes
and either may take the outcome first, and no run in flight once its start is older than
`INSIGHT_DAILY_RUN_EXPIRY_MS`, a run that is lost.

**Insights runs are exempt from the unattended-turn rate limit.** This is an owner
decision: what is worth running is not known yet. A run starts its turn with
`isExemptFromRateLimit`, so it is not counted against `langyUnattendedTurnsPerMinute`.

**A reconcile pass arms what lost its wake.** `dailyInsightsScheduleReconcile` is a
scheduled singleton on the same pipeline, hourly and once across the fleet, as topic
clustering's schedule seed is. A pass reads every row that is on, in every project, and
asks the process of each one with no wake armed to arm itself (`rearm_requested`). The
process arms from its own setting, takes the row's only when it never had one, and
stays off when the person turned it off since. A pass changes no setting.

**A run checks the board itself before it asks Langy.** After the gate it runs each widget's
stored queries over the run's window, as the person and with no model call. A query that
fails for everyone until it is changed files a card on its widget. An allowlist of error
codes decides that, so a limit or an outage files nothing. Nor does a refusal whose every
reason may be the person's own access: a view or a field they may not see, a wildcard over
withheld fields, or a reason that cannot be read. A refusal only for a missing time range or a
UNION part with no limit says what to add, under the same card key as any other refusal. More
than three newly broken widgets share
one card for the board. A project that took traces before and none in the window, the runs'
own included, gets one card too, unless a widget on the board names another project.
A result with nothing in it is no problem by itself. When
every query of a widget ran and came back empty, on a project with new traces, the run asks
which attributes that no trace has had in the 30 days before the window's end empty those
queries by themselves (`AnalyticsApi.findLangWatchQLUnseenAttributes`), and files a card
that names them. An attribute does so when a filter requires it, or when nothing but such
attributes is shown. One that is only excluded, a fallback, or shown beside other data files
nothing. It does not ask when a query failed or was not run, or reads another project. On a
board that may read more than the run's own project, by its Data from or its home's default,
the check files only what is wrong with a query's own text, since its queries run in the run's
project and that project's data says nothing of the board's. A
query that could call a judge model, or that takes a value with no default, is not run. One
with parameters runs with their defaults, which the widget's code may never pass. So a failure
that a value can cause, one raised as the query runs, files nothing for it, and its empty
result counts only when a missing attribute empties that same query; otherwise its widget gets
no card for being empty. The check runs one query at a time and reads for at most a minute.
It counts against its own limit of 30 queries a minute for each project
(`rateBudget: "insight_board_check"`), apart from the one Langy and members share, and stops
at the first refusal for it. Each card has a key that starts with
`board-check:`, which no key of Langy's can. A problem is not filed while its card is open,
whenever that card was filed, and is filed again by a later run once that card is done or
expired. A run carried out again files nothing its earlier attempt filed, even when the
person has marked that card done. While the card for many widgets is open, no widget gets a
card of its own. The cards are never renewed and are left out of the brief, and they do not
count towards the person's maximum. The run's count includes them however it ends, and a run
that found nothing else is recorded as `filed`. A check that fails is logged, and the run
goes on.

**A project that took no trace costs no model call.** After the gate and before Langy,
a run asks the analytics module once for the project's newest trace since the start of
the run's window (`AnalyticsApi.findLastOccurredAt`). The insight runs' own traces are left
out, by the conversations Langy says runs started since a day before the window
(`LangyApi.findRunConversationIds`); a person's chat with Langy counts. If those cannot be
read, all of Langy's traces are left out. None ends the run as `nothing`
with the reason `no_new_traces`: Langy is never called. This is an assumption the owner
may overrule. It is `nothing` and not `skipped`, because a skipped day counts towards
turning the schedule off (below) and a quiet project is no fault of its person. The
control's last run line says "no new traces, so Langy was not asked". The gate comes
first, so a person without access is still skipped and the project's traces are not
asked for them.

**Seven skipped days in a row turn a schedule off.** A scheduled run that ends
`skipped` is a skipped day. The count is a fold over `run_settled`, one pure rule
(`foldSkipStreak`) that the process state and the row both use: it holds the count and
the slot of the newest run folded, so an outcome folded twice counts once and an
outcome older than the newest changes nothing. `filed`, `nothing` and `failed` start
the count over. An operator's run that is skipped is no skipped day. Runs recorded
before template boards were read keep the retired reason `template_board`: still parsed,
and still no skipped day, so a rebuild counts what the live fold counted.
Turning the run on starts the count over. A wake hands its run the skipped days before it
(`skippedDaysBefore` on the `runBoard` intent), and the run that records the seventh
turns the schedule off, by `system` with the reason `skipped_days`, on the path
`board_deleted` already took. No side counter exists, so a replay rebuilds the count.

**A person who left and a project that was archived turn their schedules off.** Two
peer subscribers on the pipeline hear the organisation's member removed fact and the
project's archived fact. Each reads the rows that are on (a member's in every project of
the organisation they left; every person's in the archived project) and sends the
existing turn-off command by `system`, with the reason `member_removed` or
`project_archived`, stamped with the fact's own instant. A fact delivered twice finds no
row that is on the second time. A schedule its person turned off is not touched and
keeps no reason.

**An off holds a reason only when the system did it.** `turned_off` carries one of
`board_deleted`, `skipped_days`, `member_removed` and `project_archived`, or none. The
row keeps it (`offReason`), the person's read hands it over, and the board's control
then keeps its dropdown: it says "turned off" and why, and its switch turns the run on
again with what they last chose. An off by the person shows the quiet switch.

**An off is never armed again by the reconcile pass.** The process state marks that an
off reached it (`turnedOff`). A request to arm takes the row's setting only for an
instance that never had one and that no off reached, and the pass counts such an
instance as settled. This also closes the same hole for an off by the person that
reached an instance with no setting.

**Every run leaves an audit line and is counted.** A subscriber on `run_settled`, in
its own lane, writes one line through `AuditLogApi`: the action
`insight.dailyRun.settled`, the project, the person the run acted for as its user, the
schedule as its target, and the run, slot, board, outcome, reason and counts filed (null when
not known) and renewed as metadata. Its key is an audit id derived from the schedule and the run and
stamped with the run's slot, so a repeat writes the same line. A run skipped at the
gate settles too, so it has a line. The run itself counts each outcome it records:
`insight_daily_run_total` by `outcome` and `reason` (`none` without one), and
`insight_daily_run_duration_milliseconds` by `outcome`. Neither names a project, a
person or a board.

**An operator reads every schedule.** `InsightApi.findOperatorDailySchedules` answers
the rows a person decided on, the ones that are on first, each with its off reason, its
skipped days, how its last run ended and the wake its process has armed. Ops lists them
on its Schedules page under the report schedules, behind `ops:view`, and adds the
project's and the owner's name. The list is read only. Ops depends on insight's
contract; insight knows nothing of ops.

## Consequences

- The module gains five peers: `LangyApi`, `DashboardApi`, `AuthzApi`, `UserApi` and
  `AnalyticsApi` (the validation door for a finding's query).
- A run on an Only me board passes the gate for its author, and Langy's command line
  reads the board over REST as the author too. The run's key is a Langy session key the
  author owns, and the dashboard doors read a key a person owns as that person
  (dashboards-v2.feature AC196). It is not a key no person owns, which has no viewer.
- `InsightDailyScheduleProjection` was created with the schedule's columns (`state`,
  `hour`, `timezone`, `maxInsights`), which the setting now writes, so the schedule
  needed no migration. `lastRunRenewed` is written by every outcome since renewal;
  an outcome stored before it reads as none renewed. `InsightProjection` gained the
  nullable `findingKey` (migration `20261012210111`).
- `lastRunQueries` (migrations `20261224180001` and `20261224180002`) is nullable JSONB on both
  rows: how a run's queries ended, as tried, failed and unconfirmed. An outcome stored before it
  folds to null and its line reads as before, so neither projection's version changed: no stored
  event carries counts for a rebuild to fill. The JSON holds the id of the run it counts, and a
  row whose last run is another reads no counts: an older worker leaves the column as it was.
- `isFiledCountUnknown` needed no migration: `lastRunFiled` was nullable, and an outcome with a
  known count, or stored before the field, has always written one. A worker of an older release
  drops the field and stores 0 for a run it folds while a deploy rolls out. The board can then say
  "nothing was filed" of that run until its next run records its end, not only until the deploy is
  done.
- A retry counts an earlier attempt's cards as the store holds them. One filed and not yet folded
  when the retry ends is left out.
- A brief written before renewal differs from one written after it, so a run in flight
  across that deploy that is retried ends `failed` with `brief_changed`, once. The same
  holds across the deploy that moved the method into the skill, and for a run retried
  after `release_insight_actions` flipped, since the flag adds or drops the ask. Any
  deploy that changes the brief's text does this to a run in flight that is retried,
  once; the one that added the axis titles to the brief is such a deploy.
- The fenced block is still read for one release. It settles a run whose answer ends
  with the block and carries no card: a model that kept the older shape, or a turn a
  worker of the older release is still waiting on. Remove it, with
  `INSIGHT_RUN_FINDINGS_FENCE_TAG`, in the release after.
- A run names a skill the worker image must hold. An image older than the skill gives
  Langy a brief with no method, and such a run most likely ends `failed` with
  `bad_output`. Roll the Langy image out no later than the app.
- A card cut off mid-stream is repaired by the relay, as every card is, and marked
  `repaired` on its part. A run files nothing from a repaired card.
- The card's limits are Langy's and wider than a run's (a title of 200 characters, a
  body of 20,000). A card within them and over a run's draws in the panel and fails the
  run with `bad_output`.
- An insight saved from a chat holds no key. A run renews it only when Langy names its
  id, and it stays without a key after that.
- A renewed insight keeps the query it was filed with. The later finding's own query is
  validated and then not kept.
- Langy writes the key, so the same finding matches on a later day only as far as Langy
  names it the same way. `renews` does not depend on that.
- A run still reads calendar days in UTC. The schedule's zone decides when a run starts,
  not which day it reads.
- A setting changed while a slot is due replaces that slot: the next one is derived from
  the change, by the same rule as any change of hour.
- A schedule that a missing board turned off stays off when the board comes back, for
  instance when its author makes it Only me and then shares it again.
- A lost wake is armed again within the hour, for the next slot: the slot it missed is
  not run late by the pass.
- The process's state gained the schedule's fields, each with a default, so an instance
  written before them still reads.
- Langy's command line fills the window of a stored query (`langwatch query --start --end`)
  but not its step: `query` has no flag for `dashboard_context_granularity_seconds`, and a
  reserved name passed as `--param` is refused. The brief gives the step and the skill tells
  Langy to write it into the copy it runs. A flag for the step would let Langy run a stored
  query unchanged.
- A finding from a query of Langy's own keeps no query, so its insight shows no evidence
  chart. Only a widget's stored query is evidence.
- A run's brief names custom chart widgets only. Builder graphs and saved charts
  placed on a board are not listed, so a board that holds only those is `board_empty`.
- The browser counts every widget of a board, while a run reads custom chart widgets
  only. A board of builder graphs alone shows the control, and its run ends `board_empty`.
- The control's "N new" tag counts the person's unseen insights whose pointer has the
  board's id. A From LangWatch board's is `curated/<template id>` from a run and from a
  chat alike, so both are counted.
- Hardening adds one peer, `AuditLogApi`, and two fact types of other modules'
  contracts (the organisation's member removed, the project's archived). Ops gains
  `InsightApi` as a peer.
- `InsightDailyScheduleProjection` gained `offReason`, `consecutiveSkips` and
  `skipStreakSlot` (migration `20261012210112`). The projection's version did not
  change: a row folded before the migration reads no reason and no skipped day, and
  counts from its next run. A schedule a missing board turned off before the migration
  reads off with no reason, so its control shows the quiet switch.
- The pre-check asks for a trace since the window's start, with no upper bound. A
  trace that arrived after the window's end lets the run reach Langy, which may then
  find nothing. A project whose traffic stopped gets "no new traces" and never an
  insight about the stop.
- A member removed from an organisation who is added again finds their runs off, with
  the reason. Nothing turns them on again but the person.
- An archived project's schedules stay off when the project is restored.
- The count of skipped days is per schedule and reads scheduled runs only. Seven days
  of `failed` runs never turn a schedule off.
- A run the outbox carries out twice is counted twice by the metrics; its audit line
  and its outcome are written once.
- The operator's list asks the process store once per row for the armed wake, for at
  most 500 rows. It has no filter, no paging and no index of its own.
- The clean-up reads a member's rows per project of the organisation. The row has no
  index on the person; a project's rows that are on are few.
- There is still no cap on how many boards a person turns on.
- `InsightRunInFlightProjection` is a new table (migration `20261201100001`), created
  empty and not replayed: Run now is new, so no earlier run is in flight, and a schedule
  with no row reads no run in flight and no start, the browser reading its last run by its
  settle time, as before. Its first `run_started` writes the row. The schedule's table and
  projection version are unchanged.
- With no rate limit, a person can start Insights runs as fast as they choose Run now; one
  run in flight per board is the only bound. Revisit once what is worth running is known.
- The run events and a pass's request are per-run rows and age with the `traces`
  retention class. `configured` and `turned_off` are a person's setting and never expire.
- The 2026-12-11 amendment is not built yet. Building it changes code that still says a run only
  reads:
  the header of `modules/langy/process/src/features/turn/services/langy-unattended-turn.service.ts`
  ("it only reads") and the doc comment on `LANGY_CONVERSATION_ORIGIN` in
  `modules/langy/contract/src/constants.ts` ("A run conversation only reads"), with the
  unattended allowlist and the scenarios in `langy-unattended-turn.feature` that pin it.
