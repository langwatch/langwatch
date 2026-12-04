# ADR-202: Ops agent access through passkey-approved, one-hour keys

**Date:** 2026-11-02

**Status:** Accepted

## Context

Operators answer production questions with standing database access (`tools/prod/pg.sh`,
`ch.sh`, kubectl exec). That access is broad, reads are not audited, and customers cannot see
it. Coding agents now do much of this work, and they follow instructions from whatever they read,
including trace content written by a customer's end users.

## Decision

We will give an operator's coding agent access only through the public REST API and the
`langwatch` CLI, approved per use:

- An operator with a passkey enrols an agent on `/ops/agents` and gets a 90-day requester key.
  The requester key can create approval requests, poll their status, redeem them and end its own
  sessions, and nothing else. Revoking the agent ends its live sessions and undecided requests.
- The agent asks for scopes, at most one organization and a reason, binding a PKCE S256
  challenge. A request lasts 10 minutes; a requester may make 5 an hour.
- Only the requester's owner can open the approval page. The page shows organization, scopes,
  reason, machine and IP. The WebAuthn challenge is the SHA-256 of exactly those fields plus the
  spend tick and expiry, verified with user verification required. `org:content` and
  `org:support` need the organization name typed, with or without spend.
- The agent redeems once with the verifier and its requester key, from the same address the
  request came from and the operator saw. A request or redeem with no address is refused. That
  address is pinned. The agent gets a 1-hour key with no refresh.
- Organization reach is an ownerless, system-managed, restricted API key: "LangWatch Staff Read"
  (`staff-reader`) or "LangWatch Support" (`staff-support`). The bags exclude credentials,
  members, SSO, roles, keys, billing and every delete or manage permission. Prompt text
  (`prompts:view`) is in the content bag. The support bag writes prompts and triggers too
  (amendment 2026-11-25). No
  impersonation and no fake user.
- Cross-organization reads are an allowlist on a separate `staff_access` door answering the new
  platform-tier permission `opsRead:view`, never `ops:view`.
- Every request by such a key passes a staff access gate in the REST runtime, bound by the
  `staff-access` module the way Langy binds its confirmation gate. The gate writes a trail row
  before the handler and refuses the request when that write fails. Writes also land in the
  customer's audit log with the approver and the reason.
- The gate fails closed. A route's kind comes from its declaration (`routeWrites`): GET, HEAD and
  OPTIONS are reads, and so is a POST declared `withoutAudit("read sent as a POST")`; every other
  route is a write, whatever permissions it asks.
- A write passes only when the session was approved with the spend tick, or when every
  permission it asks is in `STAFF_WRITES_WITHOUT_SPEND` (`datasets:create`, `datasets:update`).
  Otherwise it is refused with `staff_spend_not_approved`, including a write that asks no
  permission. A route with a confirmation (`.withConfirmation`) is always refused with
  `staff_write_not_allowed`, even with spend.
- A route that starts a run (`withoutAudit("run, not a change")`) must declare `.spends()` or
  `.withoutSpend("<reason>")`; the declaration throws otherwise. A `.spends()` route is refused
  without the spend tick.
- A route that serves customer content under a metadata permission declares `.servesContent()`
  and is refused with `staff_content_not_approved` unless the session has `org:content`.
- Every refusal of a staff key with a known session writes a trail row with its status and error
  code: the gate's own refusals, and those before it (door permission, scope, plan, second
  factor), which the runtime reports through `gate.refused`. An ops token's refusals are
  trailed too: one runtime reporter wraps the door and tells the `staff_access` door's `refused`,
  which writes one row for the session its token matched, with the answer sent, unless the
  service that refused it already finished its own row. A token that matches no row writes none.
  Trade-off: a refusal's row is written once, not retried or queued. The call is already refused,
  so a failed write is logged at error level and the refusal stands; retrying would only hold a
  refusal open while the trail store is down. An admitted call still fails closed without its row.
- LangWatchQL `eval()` functions are off for a staff key whose session has no spend approval.
  Public health probes treat a staff key as no key.
- An approval is claimed as `approving`, written to the customer's audit log, and only then
  confirmed as `approved`. An `approving` request is never redeemable, so a failed write or a
  crash leaves no approval without its row.
- Approval, revoke and natural expiry each write a customer audit row, naming the approver and,
  on a revoke, the operator who revoked. An end is marked audited only after its row is written;
  a scheduled sweep retries every end not yet written, including a key revoke that failed.
- Every enrolment, approval, redeem and agent revoke emails the other platform operators. The
  emails inform; they do not hold anything back.
- A kill switch ends every live session and undecided request, and answers how many ended and
  how many failed.
- The feature is off unless cloud ops and the `ops_agent_access_enabled` flag are both on.

## Rationale / Trade-offs

Impersonation was rejected: it is always one person's full reach, writes included, and
browser-only by design. A fake support member would count as a seat and hide who acted. An
API key already has hashing, expiry, grants, revocation and CLI support.

The approval is a signature over one request, not a fresher session, so it does not reopen the
no-step-up rule of `specs/identity/mfa-and-session-shape.feature`.

The `opsRead:view` answer for the `staff_access` door comes from the approved session row rather
than an authz grant, because authz platform grants are per person. Moving it into authz would let
platform grants name a key principal; that is a larger change left open.

The request, status, redeem and end routes use the `staff_access` door, which accepts only a
requester key or an ops token and nothing else. No other door accepts a requester key, so it
cannot reach any customer route.

## Consequences

- What a customer's audit log shows depends on the scope. `ops:read` reaches no single
  organization and writes no customer row. `org:metadata` and `org:content` write the approval and
  the end; their reads stay in our own trail, not in the customer's log. `org:support` also writes
  a `staffAccess.write` row for each change. The audit log page is an Enterprise feature, so other
  plans do not see these rows in the product.
- Spend control on run routes is enforced at declaration. Content control depends on routes
  declaring `.servesContent()`; a new content route under a metadata permission without it is
  open to an `org:metadata` key. Route review must check this. A missed write is refused, not
  let through.
- Customer-facing creator fields on evaluators, monitors, datasets and triggers do not exist, so
  "LangWatch Support" shows in the audit log rather than on every object.
- The standing database paths are closed. AWS root keys were removed on 2026-11-10; production
  AWS access now goes through SSO or the Laze vault, and each use needs an approval. Production
  reads go through the staff access API or the audited ops functions. The
  `ops_agent_access_enabled` flag is on in production, and `org:content` and `org:support` are in
  use there since 2026-11-27.
- Break-glass access still needs only one approver. A second-person approval has its own
  follow-up issue.

## References

- Specs: `modules/staff-access/specs/`
- ADR-161 (impersonation scope), ADR-185 (docs session keys)

## Amendment 2026-11-25: ops functions, longer asks, withdraw

**Status:** Accepted

### Context

An `org:metadata` key reached every public read route the staff-reader bag allows. Nothing listed
which reads are useful or safe for an investigation, and the questions operators ask most ("are
traces arriving", "why does this evaluator fail", "is the org over its limit", "does this person
have an account") have no public route at all. Operators in meetings missed ten-minute asks, and
an agent that asked twice left two cards with no way to close one.

### Decision

- **Ops functions.** `STAFF_ACCESS_FUNCTIONS` in the staff-access contract is the registry of
  named investigation reads. Each has a title, a scope (`lookup`, `platform` or `org`), a strict
  Zod input and output, and the investigation it answers. Outputs carry ids, counts, states, codes
  and times only. A unit test walks every output schema and fails on a field name that reads as
  content or a secret.
- A request names the functions it wants (at most 12). The passkey signs the sorted list as part
  of `approvalChallengeOf`, and the approval page shows it. `lookup` and `platform` functions need
  `ops:read`; `org` functions need an organization scope and run against the approved
  organization only. No function input names an organization.
- **`org:metadata` is reached only through functions.** A session approved for `org:metadata`
  without `org:content` or `org:support` gets no organization key. It gets the ops token, and the
  ops token calls only the functions its approval signed, through
  `POST /api/staff-access/functions/:name` on the `staff_access` door. An unknown name is refused
  with `staff_function_unknown`, an unsigned one with `staff_function_not_approved`.
- **Support mode is the act-as-customer path.** `org:content` and `org:support` keep the
  organization key and reach the public REST API and the whole `langwatch` CLI in that one
  organization, under the gate rules above (spend tick, content routes, confirmations), prompt
  and trigger writes included. The function registry never narrows them.
- Every function list answer is a page: `{ items, total, truncated, nextCursor }`. The cursor is
  opaque keyset text over the sort key, never an offset. The `ops:read` organization listing
  takes the same shape.
- A function with a time range accepts at most 31 days, ending after it starts.
- Each call writes its trail row before it runs, with the function name and its input, and
  records the row count when it finishes.
- `GET /api/staff-access/functions` lists the registry to a requester key or an ops token, so the
  server, not the CLI build, decides what exists (`langwatch ops functions`).
- The `ops:read` usage answer names API keys by id and kind, never by their names.
- **Asks.** A request waits 2 hours for a decision. Its requester can withdraw it while it is
  undecided. The owner is emailed when a request arrives, through the same notice path as the
  other staff access emails. An owner who turned it on is also pushed in their browsers (ADR-167):
  the agent's name and nothing about the customer, gone when the request lapses. The push names no
  project, so its outbox row is the framework's own and never a customer's. The
  `langwatch ops access request` command answers at once with the request id; `--wait` polls, and
  `langwatch ops access redeem <id>` resumes later.

### Consequences

- A new investigation read is a new function: a spec scenario, an ids-and-counts operation on the
  owning module's `*Api`, a registry entry, and a deploy. The staff-access module never reads
  another module's tables.
- The content guard on outputs is name-based. Review still has to catch content under an
  innocent field name; the registry and the owner's operation are the real guard.
- Support mode writes everything the organization's own members could create or edit in its
  bag, prompts and triggers included: a prompt write can reach production and a trigger can send
  data out, so both rest on the operator's approval and the spend tick like every other write
  outside datasets. The only routes a staff key never reaches are those declared
  `.withConfirmation`, which remove or switch off a record. Every write stays audited as before.

## Amendment 2026-11-27: no webhooks for staff keys

A route that can point a delivery at a URL the caller names declares `.sendsToUrl({ when })`, and
the gate refuses a staff key whose request matches with `staff_webhook_not_allowed`, trailed like
every refusal: trigger create and update to a webhook are refused, email and Slack stay allowed. A
`.withConfirmation({ when })` route is refused only when its `when` holds for the request.

## Amendment 2026-12-02: fleet scans read a bounded page

**Status:** Accepted

`orgs.seat_overage` and `scenarios.runs_by_org` checked every organization on every call, then
cut the page: one call at 30,000 organizations held the request for three minutes, and every next
page paid the walk again.

- A fleet scan checks one page of 500 organization ids after its cursor, in the store's order of
  ids, and answers the matches among them. A page can be short or empty. `truncated` means the
  scan has not finished; `nextCursor` names the last organization counted, so a match later in
  the same batch of eight is read on the next call.
- On these functions `total` counts the page, not the install: an install-wide count is the walk
  this removes.
- A scan's cursor is tagged as one, so a cursor handed out before this change is refused with
  `staff_function_bad_cursor` and the agent starts again, instead of resuming in another order.
- An organization created during a walk can sort before the cursor and be missed: a walk is a
  view of the organizations that existed when it began.

Trade-off: an agent reads more pages, and `total` no longer says how many match in all. A count
of every match would need a query each owning module answers over every organization, which
neither has.

## Amendment 2026-12-04: single-use ceremonies, an approval passkey, no orphan keys

**Status:** Accepted

An internal security review found four gaps. The approval challenge was a pure hash of the
request, so a captured signature stayed valid for the whole two-hour window. Any passkey the
owner held could approve, and a stolen browser session could add one with no step-up. A revoke
racing a redeem could leave a minted organization key nobody revoked. The PKCE check compared
two digests with `!==`.

- **Nonce.** Each approval ceremony stores a random nonce in `StaffAccessChallenge` (purpose
  `approve:<requestId>`, 5 minutes) and the challenge is the hash of the shown fields with that
  nonce. Approve finds the open nonce whose hash the passkey signed, spends it, and records it on
  the request as `approvalNonce`, so the suspend check can recompute what was signed. A
  signature is good for one ceremony and lapses with it.
- **Approval passkey.** An operator marks one passkey for approvals on the agents page
  (`StaffAccessApprovalPasskey`, one per operator). Marking needs a fresh sign-in (auth's
  `assertRecentSignIn`, 10 minutes), a signature by that passkey, and emails the other
  operators. Only the marked passkey is offered and accepted; any other is refused with
  `staff_approval_passkey_not_marked`.
- **Passkey age.** The marked passkey approves only a request made after it was registered,
  and only once it is 24 hours old, read from the passkey's own registration time, not from when
  it was marked. Otherwise `staff_passkey_too_new`, with `meta.usableFrom` and
  `meta.reason` (`too_new` or `newer_than_request`). An operator who marks a passkey held
  for days approves at once.
- **Conditional attach.** Redeem stores the minted credentials only while the request is still
  `redeemed` and unrevoked. When a revoke won, the minted key is revoked, the ops token is never
  stored, and the redeem is refused with `staff_access_revoked`.
- **Constant time.** The PKCE challenge and stored secrets are compared with `timingSafeEqual`.

Adding or removing a passkey now needs a fresh sign-in on the auth side too
(`identity_reauthentication_required`), so a stolen session cannot add a passkey and wait out
the day. Trade-off: an operator whose only passkey is under a day old cannot approve until it
ages, and every operator marks a passkey once before their first approval after this change.

