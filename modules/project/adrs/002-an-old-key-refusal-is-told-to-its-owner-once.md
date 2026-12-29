# ADR-002: An old key refusal is told to its owner once

**Date:** 2026-12-29

**Status:** Accepted

**Behavioural contract:** [Old key refusal notice](../specs/legacy-key-refusal-notice.feature)

> One line: the first time a personal project's **own old project key** is refused, the project
> remembers **when**, and its **owner** sees one notice on the project home and on the API keys page
> until they **close it** or **revoke the old key**.

## Context

- A personal project's own old key only sends traces, logs, metrics and tracked events
  (`modules/auth/process/src/services/legacy-project-key-scope.service.ts`). Since that rule went live,
  scenario runs, experiments and prompts sent with it are refused with 403. The refusal says why, but
  only to whoever reads the program's output, and the published scenario libraries hid it.
- The refusal is only logged. No state says that a project's key was refused, so no screen can tell
  its owner.
- The project module owns `Project` and already keeps the old key's last use on it, written by
  api-key through `ProjectApi.markLegacyApiKeyUsed` (`modules/project/contract/src/project.api.ts`).
- What is refused does not change here.

## Decision

1. **Two nullable columns on `Project`.** `legacyApiKeyRefusedAt` is written the first time the old key
   of a personal project is refused, and never again (`WHERE "legacyApiKeyRefusedAt" IS NULL`).
   `legacyApiKeyNoticeClosedAt` is written when the owner closes the notice. Precedent:
   `legacyApiKeyLastUsedAt` (migration `20261022130000_project_legacy_api_key_last_used`).
2. **Written from the refusal, off the request.** The auth module, where it refuses a personal
   project's old key, asks `ApiKeyApi.recordLegacyKeyRefusal`. api-key passes it on to
   `ProjectApi.markLegacyApiKeyRefused` once per project per process, the way it stamps the old key's
   last use. The call is not awaited by the request and a failure is only logged, so the refusal is
   never slower and never fails because of it.
3. **Shown to the owner only.** The project's `legacyKeyNotice` query answers `due: true` only to the
   owner of a personal project (`ProjectApi.findPersonalWorkspaceOwner`), and only while the refusal is
   recorded, the notice is not closed and the old key is not revoked. Everyone else, and every shared
   project, gets `due: false`. An overseer looking in (ADR-272) does not see it.
4. **Gone for good when closed or replaced.** Closing writes the closed time. Revoking the old key is
   the replacement (the API keys page calls it "Revoke and replace"); the notice reads the key's state,
   so no second write is needed. A later refusal does not bring it back.
5. **Drawn from the design system where the owner looks.** A `Banner` (status warning, a dismiss
   button, an action to the API keys page) on the project home, and on the API keys page for each
   project whose old key it lists (v2). Precedent: the home already draws other modules' cards
   (`modules/project/browser/src/ui/sections/home/home-screen.tsx`), and the API keys page already
   draws project's legacy key banner from project's procedures.

## Constants

| Name                         | Value                    | Purpose                                           |
| ---------------------------- | ------------------------ | ------------------------------------------------- |
| `legacyApiKeyRefusedAt`      | `TIMESTAMP(3)`, nullable | First refusal of a personal project's own old key |
| `legacyApiKeyNoticeClosedAt` | `TIMESTAMP(3)`, nullable | When the owner closed the notice                  |

## Invariants

| Invariant                                          | How                                                                                      |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| A refusal is written at most once per project      | `updateMany ... where legacyApiKeyRefusedAt: null`; a per-process set stops repeat calls |
| The refusal is never slower or failed by the write | not awaited; errors caught and logged                                                    |
| Only the owner of that personal project sees it    | owner check in the project service; shared projects answer `due: false`                  |
| Closed or revoked stays gone                       | `due` needs closed time null and a live old key                                          |
| What is refused does not change                    | the scope service still returns the same error; only a call is added                     |

## Assumptions

| Assumption                                                     | What breaks if false                  |
| -------------------------------------------------------------- | ------------------------------------- |
| A personal project has one owner (ADR-272)                     | With no owner, nobody sees the notice |
| The old key's revoked state stays readable on `Project.apiKey` | "replaced" would need its own column  |

## Gates

| Path                                  | Reversible?                              | Blast radius                  | Gate                                                            |
| ------------------------------------- | ---------------------------------------- | ----------------------------- | --------------------------------------------------------------- |
| Migration adding two nullable columns | Irreversible (columns are never dropped) | Small                         | Human review of the SQL; re-runnable `ADD COLUMN IF NOT EXISTS` |
| Refusal path calls api-key            | Reversible                               | Large (every refused request) | Test: a failing write leaves the refusal unchanged              |
| Notice query and close                | Reversible                               | Small                         | Tests: owner, other member, shared project, closed, revoked     |

## Schema

```sql
ALTER TABLE "Project"
  ADD COLUMN IF NOT EXISTS "legacyApiKeyRefusedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "legacyApiKeyNoticeClosedAt" TIMESTAMP(3);
```

## Rejected alternatives

- **Read `legacyApiKeyLastUsedAt`.** It records use, and ingestion with the old key still works, so an
  owner who only sends traces would be told something false.
- **Hide the notice when the owner makes any personal key.** A docs session key, an ingest-only CLI
  key or a key for another project would hide it while nothing replaced the old key.
- **Remember the closing in the browser.** It comes back on another browser; it is not gone for good.
- **One column with a closed marker.** A marker value in a timestamp is a state that should not exist.
- **Email or a sweep of all projects.** Ruled out by the owner.

## Consequences

- Two more nullable columns on `Project`.
- One extra update per project per process, only on refused requests of personal projects.

## Open questions

None.

## Revisions

- v1, 2026-12-29: decisions 1, 2 and 5 by precedent (cited above); decision 4 narrowed by the
  challenge, which showed that "made a personal key" hides the notice when nothing was replaced.
- v2, 2026-12-29 (captain: the pre-push review and the local-stack run): a refusal on a route that
  names its project is remembered too, and a reachability probe is not; closing works only on a due
  notice; the API keys page asks the notice for each project whose old key it lists, not the page's
  current project, since the owner reads that page from any project. The two new columns are left
  out of the project value, as the last-used stamp already is.
- v3, 2026-12-29 (captain: the owner's review and the PR review): the old-key list says whether
  each project is personal, and only a personal project, the only kind that can be due, is asked
  for its notice, on the API keys page and on a home whose team is known; the notice's button opens
  a personal key for its own project; closing sets the closed project's cache. A first refusal
  pushes no live update to an open tab: it would take a new stored lifecycle event, and the owner
  sees the notice on the next page they open.
- v4, 2026-12-29 (captain: the PR review): the hosted MCP, which refuses the same key on its own
  path, records the refusal too, in the same way (not awaited, a failure only logged). The API keys
  page opens the personal key from its address (`?personalKeyFor=`, kept in api-key's client beside `?signingKey=`), so
  the home's button lands on the open drawer; precedent `?new=agent` in the agents page. The notice
  says what the key cannot send, not what was lost, since a refusal may be a listing.
