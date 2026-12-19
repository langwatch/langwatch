# ADR-210: Credentials record their lineage and stop with the person they descend from

**Date:** 2026-12-02

**Status:** Accepted

> One line: every API key, virtual key and model provider records, once at creation, the
> **person** and the **API key** it descends from; a key whose person is no longer **in standing**
> stops at resolution through authz's one standing record; an organisation with nobody in standing
> creates no credential by any route; and a browser session answers to one session check on every
> door, Better Auth's endpoints included, with every deactivation path clearing its cached copies.

## Context

- `ApiKey` already carries three people-and-parent columns, each with its own job:
  - `userId`: the owner, the person a key acts as. `findByLookupId` refuses a key whose owner is
    deactivated; authz caps every key decision at the owner's own grants (the ADR-092 §9 ceiling),
    so a disabled owner membership denies every permission.
  - `createdByUserId`: the person who asked. It feeds the creation actor and is one of the
    principals the binding ceiling is checked against at creation.
  - `parentApiKeyId`: CLI login keys, run keys and docs session keys. Revoking the parent revokes
    the child, and resolution refuses a child whose parent is dead, walking up to
    `MAX_KEY_ANCESTRY`.
- A key nobody owns (a service key) answers to nobody: only revocation ends it. A key made by a
  service key records no person at all (`createdByUserId` is the requesting key's owner, null for a
  service key), so a chain of service keys loses its person after one step.
- `VirtualKey.createdById` holds a synthetic `svc_<id>` when a key created it; `ModelProvider`
  records no creator.
- Authz keeps the one standing record, `AuthzUserStanding`, folded from user's and identity's facts
  and never from the User table (ARCHITECTURE.md, "Platform operators are a grant"), and it reads
  every membership, a disabled one included, for every decision.
- ADR-209 suspends a person in one step: retires the account, revokes their own keys and, in
  organisations only they belong to, every key and virtual key. A service key the person made in a
  shared organisation keeps working, and nothing stops a credential being created afterwards by
  one the run did not see.
- Browser session resolution reads the stored person on every request (held 30 s) but refuses only
  a retired impersonation subject, never a retired signed-in person whose session row survived.
- Better Auth keeps a copy of each session in its secondary storage (Redis) and reads that copy
  first. The app's own doors also read the session row, so a deleted row signs nobody in there;
  Better Auth's own endpoints (`/api/auth/*`, such as linking a social account) read only the copy.
- Ending all of a person's sessions (`revokeAllBrowserSessions`) deletes the rows, then the copies,
  but logged and swallowed a failed copy delete, so a copy could outlive a deactivation unreported.

## Map

### Glossary

| Word                   | Meaning here                                                                                                                                                                                                                    |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Lineage                | The person and the API key a credential descends from, written once at creation and never edited                                                                                                                                |
| Person of a credential | For an API key: its owner when it has one, otherwise the person of the credential that created it. For a virtual key: its principal when it has one, otherwise the same. For a model provider: the creating credential's person |
| Requesting key         | The API key a create request came in on (`callerApiKeyId`, the gateway's key caller, the model provider door's key principal)                                                                                                   |
| In standing (a person) | Authz's standing record does not hold them deactivated or erased, their membership of the organisation is not disabled, and they have not been removed from it (decision 4)                                                     |
| In standing (an org)   | The organisation has never had a member, or at least one enabled member is in standing                                                                                                                                          |
| Suspended organisation | An organisation not in standing: what a suspension leaves in an organisation only that person belonged to (ADR-209 decisions 3 and 17), or what is left when every member was retired, removed or erased another way            |

### Data shape

Six nullable columns, no foreign key, no index, no `@relation`; one migration per owning module.

| Table           | Columns                            | Written by                                                 | Read by                                                                   |
| --------------- | ---------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------- |
| `ApiKey`        | `lineageUserId`, `lineageApiKeyId` | `ApiKeyLifecycleService.prepare` (every key passes it)     | `ApiKeyTokenResolutionService.readVerifiedToken`, the next key it creates |
| `VirtualKey`    | `lineageUserId`, `lineageApiKeyId` | `VirtualKeyProvisioningService.create` (every virtual key) | `GatewayInternalKeyResolutionService.resolveVirtualKey`                   |
| `ModelProvider` | `lineageUserId`, `lineageApiKeyId` | `ModelProviderCommandService.upsert`, only when it creates | nothing at request time (decision 8)                                      |

### Creation routes

Every route reaches exactly one choke point per owner, so the lineage write and the organisation
guard sit there once.

| Route or caller                                                                  | Choke point                                           |
| -------------------------------------------------------------------------------- | ----------------------------------------------------- |
| `POST /api/api-keys` (organisation key)                                          | `ApiKeyLifecycleService.prepare`                      |
| `POST /api/api-keys/ingestion`, `POST /api/api-keys/full-access`                 | same                                                  |
| tRPC `apiKey.create`                                                             | same                                                  |
| `POST /api/projects` (project provisioning key; requesting key for lineage only) | same                                                  |
| `POST /api/organizations` (self-hosted bootstrap key, no members yet)            | same; an organisation that never had a member stands  |
| CLI login and ingestion keys, docs session keys, run and sandbox keys            | same                                                  |
| Langy session keys, the gateway's trace export key                               | same                                                  |
| Staff access keys (ADR-202)                                                      | same; exempt from the organisation guard (decision 5) |
| `POST /api/gateway/v1/virtual-keys`                                              | `VirtualKeyProvisioningService.create`                |
| tRPC `virtualKey.create`                                                         | same                                                  |
| Langy virtual keys, personal virtual keys (`langwatch login --device`)           | same                                                  |
| CONNECT managed keys for a self-hosted licence                                   | same                                                  |
| `PUT /api/model-providers/:provider`                                             | `ModelProviderCommandService.upsert`                  |
| tRPC `modelProvider.update`, Codex device sign-in completion                     | same                                                  |

Rotation rewrites a key's secret in place and creates no row. `apps/tasks` storage seeding writes
rows directly; it is a development seed, not a route.

### Verification routes

| Credential                       | Where it is resolved                                                                                      | Held for                                                                                       |
| -------------------------------- | --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| API key                          | `readVerifiedToken`, behind `findResolvedToken`, `resolveOrganizationToken`, `findVerifiedToken`          | the 5 s shared answer cache                                                                    |
| Virtual key                      | `POST /api/internal/gateway/resolve-key`                                                                  | the gateway's JWT, 15 min; up to 6 h more while the control plane is unreachable (`HardGrace`) |
| Session, app doors               | `BrowserSessionService.resolveBrowserSession`, behind every session door                                  | the stored person, 30 s; the poll and the auth door read it fresh                              |
| Session, Better Auth's endpoints | `AuthDoorService.betterAuthHandshake`, through the same `resolveBrowserSession`                           | read fresh on every call                                                                       |
| CLI access token (`lw_at_`)      | `cli-device-access.service.ts:46`, `hasActiveMembership`: `User.deactivatedAt` and membership, every call | not held; deactivation also revokes the token                                                  |
| Staff access requester (`lwsr_`) | `staff-access-requester.service.ts:186`: the owner's platform-operator grant                              | not held; follow-up below                                                                      |

## Decision

1. **Lineage columns.** `ApiKey`, `VirtualKey` and `ModelProvider` each gain `lineageUserId` and
   `lineageApiKeyId`, nullable, no index. They are written once, in the owner's choke point, and an
   update never touches them.
2. **The lineage rule.** The requesting key, when there is one, is `lineageApiKeyId` (for an API
   key, else its parent key, so a CLI, run or docs session key inherits its parent's person). The
   person is the credential's own person first (an API key's owner, a virtual key's principal),
   then the requesting key's person (its `lineageUserId`, else its owner), then the signed-in
   person who asked. The person is denormalised at creation, so a chain of service keys resolves
   to a person with one read and no walk. A route whose own permission already decided what the
   new key may hold (`POST /api/projects`) names its requesting key as `requestingApiKeyId`, which
   only lineage reads; `callerApiKeyId` would also bound the new key's grants by that key.
3. **One standing question, asked of authz.** `AuthzApi.getStanding({ organizationId, userId })`
   answers `{ person, organization }` from authz's existing standing record and the memberships and
   grants it already reads, in one statement. No new standing table, flag or column is added
   anywhere.
4. **A credential stops with its person.** An API key resolves only while its person
   (`lineageUserId ?? userId`) is in standing; a virtual key resolves only while its person
   (`lineageUserId ?? principalUserId`) is, refused as `virtual_key_disabled` (reversible, which
   the gateway already reads). Its descendants carry the same person, so they stop with it, and
   nobody has to find them. Removal from an organisation (by an administrator, by SCIM, or by
   erasure) deletes the membership and revokes the person's grants, which stay as revoked rows; a
   person with a grant row in the organisation and no membership has been removed, so they are out
   of standing there exactly as a disabled member is, and a disable followed by a removal keeps
   them out. Someone who never held a membership or a grant there keeps the standing their account
   has; a person who rejoins stands again, as a re-enabled member does.
5. **A suspended organisation creates nothing.** Each choke point refuses a create in an
   organisation not in standing with `organization_suspended` (403). The one exemption is a staff
   access key, which a platform operator's passkey-approved request mints (ADR-202) and which the
   organisation's own credentials cannot reach. An organisation with no members stands only while
   no person's grant was ever recorded in it, so one whose members were all removed or erased is
   suspended. `POST /api/projects` asks before it writes the project, so a refusal leaves no
   project, and a virtual key create asks again inside its write transaction, just before the
   commit, so only the commit separates the last check from the write. That read runs on authz's
   own connection, so a create holds two pooled connections for its length.
6. **One session check, on every door.** `resolveBrowserSession` answers anonymous when the
   stored person it already reads is deactivated, the same read that refuses a retired
   impersonation subject. The auth door asks that same check before Better Auth's own endpoints:
   a session Better Auth still holds but the check refuses (row gone, or person deactivated)
   reaches Better Auth without its session cookies, so Better Auth answers it as signed out. A
   check that cannot answer counts as a refusal, so a sign-in on that request still works.
   Better Auth's sign-out is let through with the cookie, so it deletes its own copies.
7. **No backfill.** A row written before this change has no lineage and keeps today's behaviour,
   except that an API key's owner stands in for its person (decision 4).
8. **Model providers record lineage, nothing more.** A model provider holds the organisation's own
   upstream credentials and authenticates nobody, so there is nothing to stop at request time; the
   lineage is there for audit and for a later sweep. The organisation guard applies to a create
   only; an update of an existing provider is not guarded (follow-up below).
9. **Every deactivation and suspension path clears the cached copies, loudly.**
   `revokeAllBrowserSessions` attempts the rows, the docs keys and the cached copies, then throws
   the first failure, as a single sign-out already did. Deactivation attempts sessions, CLI tokens
   and the fact whatever the step before did, then throws, so a copy left behind never holds back
   the fact keys stop on, and the caller runs it again. The paths:

   | Path                                                                                   | Reaches                                                                                         | Runs again by                             |
   | -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ----------------------------------------- |
   | `AuthApi.deactivateUser` (ops instance admin, self-service, an operator's back office) | `AccountLifecycleService.deactivate` → `revokeAllBrowserSessions`                               | the caller sees the failure               |
   | ADR-209 suspension, `account` step                                                     | `AuthApi.deactivateUser`, as above                                                              | the run records a failed step and retries |
   | ADR-209 suspension, `memberships` step                                                 | `OrganizationApi.setMemberDisabled` → member-disabled fact                                      | the lane below                            |
   | Membership disabled by an administrator, a seat request rolled back                    | `OrganizationMemberRoleService.setMemberDisabled` → member-disabled fact                        | the lane below                            |
   | auth's `revokeDisabledMemberSessions` lane                                             | `revokeAllBrowserSessions`                                                                      | the eventing redelivers a failed job      |
   | Removal by an administrator, SCIM offboarding, or erasure from a shared organisation   | organization's member-removed fact → auth's `revokeRemovedMemberSessions` lane                  | the eventing redelivers a failed job      |
   | Erasure (`user-data-erase`)                                                            | user's erased fact → auth's `clearErasedPersonSessions` lane, which walks the cache's own index | the eventing redelivers a failed job      |

10. **Each owner keeps the lineage in one small collaborator.** `ApiKeyLineageService`,
    `VirtualKeyLineageService` and `ModelProviderLineageService` hold the organisation guard and the
    lineage read, so each choke point calls one method and stays under the service ceiling.
11. **A deactivation reaches the standing record before it returns.**
    `AccountLifecycleService.deactivate` hands authz the stamp user stored, through
    `AuthzApi.recordUserDeactivated`, straight after the write, so keys and virtual keys stop and
    the organisation guard answers without waiting for the fact to be folded. The fact authz folds
    later carries the same stamp and changes nothing; a reactivation still arrives by its fact.
    Authz still never reads the User table.
12. **A suspension takes what descends from the person, not only what they own.** ADR-209's
    `api_keys` step revokes every key whose person (`lineageUserId`) is the suspended person, in
    every organisation, and its `attributed_virtual_keys` step revokes the virtual keys whose
    person they are in every organisation they belong to. A lift gives back sign-in only, as
    ADR-209 decision 7 says, so none of these come back with it.

## Constants

| Name                      | Value                    | Purpose                                                                                                   |
| ------------------------- | ------------------------ | --------------------------------------------------------------------------------------------------------- |
| Organisation refusal code | `organization_suspended` | A create in an organisation not in standing                                                               |
| Virtual key refusal code  | `virtual_key_disabled`   | Existing reversible code the gateway maps                                                                 |
| Answer cache              | 5 s                      | Longest an API key outlives its person                                                                    |
| Gateway JWT               | 15 min                   | Longest a virtual key outlives its person while the gateway reaches the control plane                     |
| Gateway `HardGrace`       | 6 h                      | Longest beyond that while the control plane is unreachable (existing gateway default)                     |
| Session person read       | 30 s                     | Longest a surviving session row outlives its person on an app door; the poll and the auth door read fresh |

## Invariants

| Invariant                           | Meaning                                                                                                                                                                                                                                               | Test anchor                                                               |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| A chain keeps its person            | A key made by a service key carries that key's person and id                                                                                                                                                                                          | lifecycle unit test, Postgres integration test                            |
| One standing record                 | Credential standing is asked only of authz (`AuthzUserStanding`, memberships and grants); the immediate gates on `User.deactivatedAt` that predate it (the API key owner join, the session read, the CLI access token check) stay and can only refuse | authz service unit test, Postgres integration test                        |
| A key stops with its person         | Deactivated, erased, disabled or removed person: the key does not resolve                                                                                                                                                                             | token resolution unit test, authz standing unit and Postgres tests        |
| A virtual key stops with its person | Same, at resolve-key, as `virtual_key_disabled`                                                                                                                                                                                                       | resolve-key unit test                                                     |
| No create in a suspended org        | Every choke point refuses `organization_suspended`                                                                                                                                                                                                    | api-key, gateway, model-provider unit tests                               |
| A retired person signs nobody in    | A surviving session row of a deactivated person resolves anonymous                                                                                                                                                                                    | browser session unit and Postgres/Redis integration tests                 |
| One session check on every door     | Better Auth's endpoints get no session the check refuses                                                                                                                                                                                              | auth door unit test, Better Auth integration test over Postgres and Redis |
| No silent cached copy               | Ending all sessions throws while a cached copy stays; deactivation still revokes and records                                                                                                                                                          | browser session, lifecycle and lane unit tests                            |
| Standing changes with the act       | A deactivation is in authz's standing record when it returns; a removal is, by the membership it deletes                                                                                                                                              | lifecycle unit test, api installation test, authz Postgres test           |

## Gates

| Path                            | Reversible?            | Blast radius                                               | Required gate                                        |
| ------------------------------- | ---------------------- | ---------------------------------------------------------- | ---------------------------------------------------- |
| Three additive migrations       | Yes (nullable columns) | Small                                                      | Migration safety scanner; Postgres integration tests |
| `AuthzApi.getStanding`          | Yes (code)             | Every key resolution                                       | Service unit test, Postgres integration test         |
| Resolution refusals (keys, VKs) | Yes (code)             | Large (credentials)                                        | Unit tests per owner over peer doubles               |
| Creation guard                  | Yes (code)             | Every create                                               | Unit tests per choke point, error code asserted      |
| Session refusal                 | Yes (code)             | Every signed-in request                                    | Browser session unit test                            |
| Auth door session check         | Yes (code)             | Every `/api/auth/*` call with a session cookie (two reads) | Auth door unit test, Better Auth integration test    |
| Loud cache clear                | Yes (code)             | Every caller of `revokeAllBrowserSessions`                 | Unit tests; callers listed under Consequences        |

## Rejected alternatives

- **Reuse `parentApiKeyId` for the requesting key.** It cascades revocation and refuses a child of
  a dead parent: an automation that rotates or revokes its own key would kill every key it ever
  made. Lineage must outlive its parent key.
- **Reuse `createdByUserId` for the person.** It feeds the creation actor and the binding ceiling;
  setting it to an inherited person would bound a service key's mint by someone who did not ask.
- **Walk the parents at request time.** One read per generation on the hottest path, and a cycle
  or a long chain to guard against; a denormalised person is one read.
- **Let the owner ceiling apply to the lineage person.** Authz caps a key at its owner's grants; a
  service key would silently lose permissions whenever its creator was demoted.
- **A suspension flag on the organisation, set by a new ADR-209 step.** A second standing record
  and a new step inside the suspension's run and lift fences; the derived answer needs neither.
- **Drop the owner join in `findByLookupId`.** It refuses a retired owner the moment the User row
  changes, without waiting for the fact authz folds; it stays.
- **Index the lineage columns.** A plain `CREATE INDEX` on `ApiKey` takes a lock on a hot table
  (see the schema note), and no request reads by lineage.

## Consequences

- A service key, and every key, virtual key and model provider it made, keeps a person; retiring or
  disabling that person stops the keys within 5 s and the virtual keys within 15 min.
- A personal key of a member whose membership is disabled no longer resolves, where before it
  resolved and every permission was denied.
- An organisation whose every member is retired, disabled, removed or erased cannot create keys,
  virtual keys or model providers until an administrator brings a member back; a provisioned
  organisation that never had a member still can.
- Removing a person from an organisation, by any path, ends their sessions as disabling them
  does, and an erasure clears the cached session copies the erased rows leave behind.
- Rows from before this change carry no lineage; a service key made then keeps answering to
  nobody until it is revoked or replaced. A virtual key from before answers to its principal.
- Product-managed virtual keys (Langy, CONNECT) are created with no requester and record no person;
  they stop with their organisation's own lifecycle, not a person's. A CONNECT key refused in a
  suspended organisation leaves the licensing subscriber to retry until the organisation stands.
- `revokeAllBrowserSessions` now throws when a cached copy cannot be deleted, for every caller:
  deactivation, a disabled membership, an address change, a forced password reset, a sign-up that
  adopts an account and identity's end-sessions action. Each still deletes the rows first. A
  self-service password reset then reports a failure after the new password is saved; the person
  signs in with it. A copy any of these leaves is refused by decision 6 until it expires.
- The verified-key answer now carries the lineage fields. During a rolling deploy the previous
  release reads such an answer as a miss and asks Postgres, for at most the 5 s the answer lives.
- Every `/api/auth/*` call that carries a session cookie reads the session twice more (verify, then
  resolve) before Better Auth handles it.

## Challenge, 2026-12-02

Two reviewers challenged the map before implementation, each through one lens. Neither challenge
was independently judged, so both count as not challenged rather than survived.

- **Missing routes: the creation half held; the verification half missed two credentials.** The CLI
  access token checks `User.deactivatedAt` and membership on every call and is revoked on
  deactivation; it is now in the verification table, and it keeps that pre-existing gate. The staff
  access requester key checks only the platform-operator grant; recorded as a follow-up. The
  gateway's 6 h offline grace contradicted "at most 15 min"; the table and constants now say so.
- **Smaller cut and reuse: held, narrowed.** A virtual key from before this change ignored the
  principal it already records. Answered: a virtual key's person is `lineageUserId ??
principalUserId` (decision 4), bound by a resolve-key unit test. The "One standing record"
  invariant overstated itself; it now names the `User.deactivatedAt` gates that predate it. A person
  removed from an organisation after being disabled has no membership row and stood again there;
  decision 4 now holds them out (revision below).

## Revision, 2026-12-03

Decisions 4, 5 and 9 were widened and decisions 11 and 12 added after review of the first
implementation: removal and erasure now stop a person's credentials and sessions, an organisation
whose members were all removed is suspended, `POST /api/projects` asks before it writes, a virtual
key create asks again before its commit, a deactivation reaches authz's standing record before it
returns, and a suspension revokes what descends from the person.

## Limits and follow-ups

- Model provider updates in a suspended organisation are not refused.
- The staff access requester key answers to the operator grant only, not the operator's standing.
- A key refused for its person's standing reads like an unknown key to its caller, and no screen
  shows an administrator a key's lineage person before they disable or remove a member.
- Existing service keys carry no lineage; a later sweep could stamp them from audit history.

## References

- ADR-092 (authorization), ADR-202 (agent access), ADR-209 (one-step account suspension)
- Specs: `modules/api-key/specs/credential-lineage.feature`,
  `modules/gateway/specs/virtual-key-lineage.feature`,
  `modules/model-provider/specs/model-provider-lineage.feature`,
  `modules/authz/specs/credential-standing.feature`,
  `modules/auth/specs/retired-person-session.feature`
