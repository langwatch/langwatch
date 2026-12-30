# ADR-220: An unconfirmed email is refused every costly or outbound door

**Date:** 2026-12-02

**Status:** Proposed

> One line: the **door** asks `assertEmailConfirmed` for every declaration marked **`spends`,
> `sendsToUrl` or `mintsCredential`** (and **`createsTenant`**: a second organization or project),
> so an account whose address is not confirmed can read but cannot cost us money, mint a credential
> or reach outside, until a mailed link confirms it. It is asked before ADR-223's review hold.

## Context

- Sign-up can leave `User.emailVerified = false`, and nothing that grants product access reads
  it. One person can script unlimited throwaway accounts, and each reaches the image proxy,
  custom provider URLs, evaluators and keys the moment it is created. Refusing known throwaway
  domains (organization's rule, not touched here) does not stop a fresh address on a real provider.
- The door (`packages/api/src/access`) is where access is decided for REST and tRPC. It already
  runs a second-factor step after the permit and reads per-declaration marks (`.spends()`,
  `.sendsToUrl()`, `.mintsCredential()`) for staff access and impersonation.
- Features borrow generic permissions (`organization:manage`, `project:update`), so a list of
  permissions would also block harmless writes. The marks already say what costs or reaches out.
- Every project has a legacy project key that belongs to no user; it reaches spending routes.

## Decision

1. **One check in the door, driven by the marks.** After the decision and the second-factor
   step, for every declaration kind (permission, no-permission, service-authorized), a
   declaration carrying a gating mark asks `authorize.assertEmailConfirmed`. Rejected: a check
   per route, and a permission list.
2. **tRPC gets the marks REST has** (`spends`, `sendsToUrl`), so one rule covers both runtimes.
3. **The check is the caller's owner.** A `user` actor, including an api key, project key or CLI
   token that resolves to an owner, is checked on `emailVerified`. `system` and `internal`
   actors are not people and pass. Rejected: exempting ownerless keys, because every project
   key is ownerless (the first draft's hole).
4. **An ownerless key is judged by its project's organization**, or by its own organization when
   it names no project: refused unless that organization holds at least one confirmed member. A
   caller known by no person, project or organization is refused.
5. **Creating a second organization or project is gated (`createsTenant`, v10); onboarding's
   first organization and project are not.** The first project's key spends only once its organization holds a confirmed
   member (decision 4), or on an installation with no email configured (decision 8).
6. **Confirmed by construction:** a password reset completed, an SSO sign-in on a domain the
   organization proved, SCIM creation of a person on a domain the organization proved (a SCIM
   creation off those domains stays unconfirmed), a social provider's verified flag, passkey
   sign-up, and the sign-up link mailed to an invited new account. The mailbox or the directory
   is the proof. Accepting an invitation confirms nothing: the inviter holds the invite link too.
   A proof that confirms an unconfirmed account adopts it, and **confirms it last** (v13). The
   adoption is one transaction that removes and confirms nothing: a reset
   (`UserApi.adoptByPasswordReset`) keeps only the password it set; an SSO sign-in
   (`adoptByFederatedSignIn`) keeps only the link that vouched, matched by provider and account
   id. Every other password, passkey and provider link goes, and so does any two-step enrolment.
   For a person identity has taken on, Better Auth reads the ways in from identity's tables, so
   the caller then asks `IdentityApi.retireWaysInAfterAdoption` with the way the proof keeps:
   identity detaches every live identifier with an account but the kept one, whatever the
   `Account` rows say, and drops their carried secrets (v14). A detach the strand guard refuses
   (on an SSO link not yet written, the stranger's last verified way) is left. The retirement is
   incomplete while a removed way may still be live: a refused detach, a detach the projection
   does not show yet, or an id the adoption removed, or an account whose credential identity wrote
   in the last ten minutes, its identifier perhaps queued, that holds no identifier yet; an older
   headless credential (a carry for an account never given an identifier) is dropped. The adoption's
   sessions then end again, whatever it dropped, so a retry after a failed second ending still
   ends them. Only after a complete retirement does the caller take the last step: identity
   verifies the proved address (`verifyProvedAddressAfterAdoption`), then user confirms it
   (`UserApi.markEmailConfirmed`). A failure anywhere leaves the account unconfirmed, so gated
   doors refuse it and the next proof runs the adoption and the retirement again from state
   alone: an unconfirmed account is adopted again, removing any `Account` row identity's fold
   re-created. No record of removed ids is kept. An already confirmed account is neither adopted
   nor retired. An incomplete retirement fails a reset and admits nobody on an arrival; on an SSO
   link it lets the library write the link, unconfirmed, and the arrival that follows finishes it
   with the link as the way back, on a connection not live yet too, admitting nobody. An SSO arrival confirms only the address the provider asserted
   in that very sign-in (compared normalised); a returning sign-in whose account holds another
   address (changed since, which clears its confirmation) is admitted, confirms nothing and
   removes nothing. An arrival adopts only through a link the account still holds: when a
   competing arrival's adoption already removed it, user deletes nothing (`link_gone`) and the
   arrival admits nobody. Sessions end before the adoption commits too: a reset; an SSO link the
   domain proof vouches for, before the link is written; an SSO arrival that would remove a way
   in (`countFederatedAdoptionDrops`). An arrival runs in the library's link hook. The SSO engine
   has committed the sign-in's own session by then and names it, so both endings keep that one
   session and end every other, newer ones included (v16). Any other sign-in creates its session
   after the arrival, so the arrival cannot name it: its endings end only the sessions made up to
   the moment they began. The sign-in waits 8 seconds for the arrival, then goes on without it (v17). The late
   arrival finishes the retirement. If it knows its own session it also ends the earlier ones,
   confirms the address and admits the person. It stops, confirming and admitting nobody, when it
   does not know its own session and has not begun the ending, or when its own session is gone: a
   newer sign-in ended it, and that sign-in's session must stay. A failed
   ending or adoption fails the reset, refuses the link or admits nobody. An arrival whose
   account stops holding the asserted address after the check admits nobody. A session minted
   from a password or passkey an adoption removed between the session guard's check and the
   insert is deleted and refused, and so is one minted from a password a reset replaced after
   the sign-in checked it.
   Whoever made the account before the proof keeps no password, passkey or provider link. A
   confirmed account keeps all.
7. **A way out for someone already signed in:** a mailed link that confirms in place. It does
   not use `adoptUnconfirmed`, which refuses a signed-in account and deletes sign-in methods.
   A signed-in person identity has not taken on yet is taken on by the request (that one
   person's identifier backfill), since only identity completes the link; the backfill's hold
   and an operator's pin still keep them out, and then nothing is mailed.
8. **One exemption:** no email configured (self-hosted). No cutover date: it would leave
   today's unconfirmed accounts ungated; they unlock through decision 7.
9. **One refusal:** `email_confirmation_required` (403), declared in auth's contract with a
   presentation, so the UI says what to do and offers the resend.
10. **Asked with ADR-223's review hold, address first (v10).** Both runtimes make one door call
    (`assertAccountGates`) after the second-factor step: this check, then the review, each with
    its own refusal. The address goes first: it is a plain read its owner clears alone, while the
    review may screen an unscreened account (a model call, a Slack card) that an unconfirmed
    throwaway should not trigger. Both judge one subject: the person, or for an ownerless key the
    organization it acts in, resolved once from the scope access resolved (else the caller's own)
    and handed to both. `runsCode` asks only the review; `createsTenant` asks only this check, as
    ADR-223 leaves creating an organization or project open to an account under review.
11. **A deployment-secret caller is judged by the tenant its signed body names (v15).** The
    gateway's own call to the control plane (a LangWatch models call, a hosted Connect classify)
    carries no person and no scope, so the door had nobody to ask and refused it whenever mail was
    configured (langwatch/langwatch#10598). Such a route declares `withSignedTenant(reader)`: the
    door reads the tenant the call is charged to (the models call's project, the hosted
    classify's organization) from the body the secret's signature covers and judges it as
    decision 4 judges an ownerless key, for both gates. Only an `internal_secret`
    route with a raw text body may declare it; any other caller is judged by itself, and a body
    naming no tenant is still refused. Trade-off: the presented LangWatch key's own person is not
    asked, because the gateway resolves every key to its project's ownerless managed key before
    the call; a personal key whose owner is unconfirmed spends through the gateway while its
    organization holds a confirmed member. Rejected: exempting every internal caller (the gateway
    would spend for an organization with no confirmed member), and the door returning the body's
    scope as its own (a deployment secret names no tenant; the runtime refuses that).

## Constants

| Name                  | Value                                     | Purpose                                                      |
| --------------------- | ----------------------------------------- | ------------------------------------------------------------ |
| refusal code          | `email_confirmation_required`             | the one error, HTTP 403                                      |
| gating marks          | `spends`, `sendsToUrl`, `mintsCredential` | what the door reads, with tRPC's `createsTenant`             |
| confirm link lifetime | 15 minutes                                | identity's ceremony, reused (`IDENTITY_VERIFICATION_TTL_MS`) |

## Invariants

| Invariant                              | Meaning                                                                                                                                                                 | Test anchor                         |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| Gate is in the door only               | no route calls the check itself                                                                                                                                         | door unit test per declaration kind |
| Confirmed passes, unconfirmed refused  | same route, two callers                                                                                                                                                 | door + REST + tRPC integration      |
| Ownerless key follows its organization | an unconfirmed-only organization is refused by its legacy key                                                                                                           | integration with the legacy key     |
| A mark's unread input gates            | a `sendsToUrl` route whose input the door never read is gated                                                                                                           | REST integration                    |
| Signed tenant judged, not the gateway  | a deployment-secret call on a gated route is judged by the tenant its signed body names; none named is refused                                                          | REST unit + gateway integration     |
| System actors pass the door            | `system` and `internal` callers are never refused by the door; the worker still skips work it gates (monitors, evaluators) for an organization with no confirmed member | door unit test; worker skip tests   |
| Confirming unlocks at once             | no restart, no cache                                                                                                                                                    | integration: confirm then retry     |

## Assumptions

| Assumption                                            | What breaks if false                                                    |
| ----------------------------------------------------- | ----------------------------------------------------------------------- |
| Marks cover every costly or outbound declaration      | a route without one stays open; the build lists unmarked outbound doors |
| One `UserApi.findById` read per request is affordable | tRPC memoises per request; REST reads once per gated call               |
| Hosted always has mail configured                     | unconfigured hosted would be exempt                                     |

## Gates

| Path                              | Reversible?  | Blast radius                             | Required gate                                                     |
| --------------------------------- | ------------ | ---------------------------------------- | ----------------------------------------------------------------- |
| the door check                    | yes (revert) | large: every gated route                 | unit + integration tests, red first                               |
| refusing legacy unconfirmed users | yes          | medium: legitimate users see a banner    | confirm-in-place path ships in the same PR; shown on a real stack |
| confirmed-by-construction writes  | yes          | medium: a wrong write unlocks an account | one scenario per path, including a negative one                   |

## Schema

None. `User.emailVerified` already exists.

## Rejected alternatives

- Sign-in refusal until confirmed: breaks reading, onboarding and recovery.
- A permission list: blocks harmless writes, drifts as permissions are added.
- Cutover-date exemption: leaves today's unconfirmed accounts ungated.
- Rate-limiting sign-ups only: slows the attacker, does not stop the cost.

## Consequences

- Positive: one rule, in one place: a throwaway account is refused every door marked `spends`,
  `sendsToUrl` or `mintsCredential`, and creating a second organization or project.
- Limits: not covered here are the hosted MCP door, the trigger test-fire route, `warmupLambda`,
  the codex sign-in and the worker paths that do not skip (only monitors and evaluators do);
  installations with no email configured are exempt (decision 8); and pre-proof sign-in methods
  are dropped only on the proof paths of decision 6, while confirming in place (decision 7) keeps
  every method a signed-in stranger set.
- Negative: legacy unconfirmed people see a refusal until they confirm; a confirmed mailbox the
  attacker controls still unlocks (confirmation proves a mailbox, not a person).
- Negative: a legitimate unconfirmed person who confirms through a reset loses their passkeys,
  provider links and two-step enrolment, and one who confirms through SSO loses their password,
  passkeys, other links and two-step enrolment; their sessions end; each adds them again. An SSO
  arrival that adopts ends every earlier session and keeps the sign-in's own.
- Negative: past 8 seconds the person is signed in while the arrival still runs. Until it is done
  the address is unconfirmed, earlier sessions may be live, and a newcomer with no membership yet is
  sent to the page that creates an organization. An arrival that stopped is finished by the next
  sign-in through the connection. Two sign-ins at once can still end each other's session when one
  ending starts before the other; the person signs in once more.
- Negative: the reset's password is written before the adoption runs, so a failed adoption leaves
  the new password set and the account unconfirmed, other ways in included, until a retry
  succeeds. Only a session a dropped way opens in the moment between the first ending and the
  commit depends on the second ending. If that ending fails, the reset fails, the link is refused
  and nobody is admitted, but that session stays usable until it expires or something else ends
  it (a sign-out, a later reset), or until the next proof: no check refuses it, as the session
  guard checks a way in only when a session is written. The next proof ends it: once its
  adoption answers `adopted`, the second ending runs whether or not it dropped a way in, and
  before the retirement's answer is read.
- Negative: if identity's retirement fails or stops after the adoption committed, identity still
  serves the ways in the adoption removed, but the account stays unconfirmed, so every gated door
  refuses it, and it stays as reachable to the stranger as before the proof, until the next reset
  or SSO sign-in runs the whole adoption again; the failed proof is refused, so the owner retries.
  If the proved address cannot be verified in identity (another person holds it), the retirement
  still completes and user confirms the account; identity's address stays unverified.
- Negative: an SSO link whose adoption leaves the stranger's last verified way (identity refuses
  to strand the person before the link exists) writes the link unconfirmed; that way in works
  until the arrival right after it retires it, or, if that arrival fails, until the next sign-in.
- Negative: an arrival whose connection is being migrated, or any federated sign-in the SSO
  plugin did not resolve itself, carries no asserted address, so it confirms nothing; the person
  confirms by a reset or the mailed link.
- Neutral: read-only product use stays open to an unconfirmed account.
- Staff access and impersonation (ADR-202), read from `packages/api` runtimes: on tRPC the new
  `spends`/`sendsToUrl` marks reach only the account gates (no staff key uses tRPC; impersonation
  still refuses only `mintsCredential`), so an operator impersonating an unconfirmed person is
  refused marked procedures. On REST the marks also reach the staff gate, but no newly marked
  route is reachable by a staff key (its bags hold no project create, API key, webhook or provider
  permission) and the newly marked mints sit on key doors, whose callers never carry an
  impersonator. The email check runs before the staff gate: an approved staff key (ownerless) is
  refused every gated route in an organization with no confirmed member, on a project or an
  organization door alike; the refusal still leaves its trail row.

## Open questions

- Hosted counts of unconfirmed accounts by origin, to size the banner's reach (owner: auth).

## Revisions

- v17 (2026-12-25): decision 6: an arrival has 8 seconds, after which the sign-in goes on without
  it. States what a late arrival still ends and confirms, and when it stops: its own session is
  unknown and no ending began, or its own session is gone because a newer sign-in ended it. An
  ending that does not know the sign-in's own session spares sessions made after it began.
  Proposed in review, for the captain's ruling.
- v16 (2026-12-24): decision 6: an SSO arrival's session endings keep the one session its own
  sign-in minted. The SSO engine runs the account hooks after its transaction, session included,
  has committed, so ending every session signed a new SAML or Entra ID person out of the sign-in
  they had just completed. Every earlier session still ends, twice. Accepted by a maintainer on
  24 December 2026.
- v15 (2026-12-14): decision 11: a deployment-secret route reads the tenant its signed body names,
  so the gateway's LangWatch models and hosted classify calls are judged by the customer's
  organization instead of refused (langwatch/langwatch#10598). Proposed in the fix, for the
  captain's ruling.
- v14 (2026-12-08): decision 6, from review: verifying the proved address is its own last step
  (`verifyProvedAddressAfterAdoption`), after the second session ending; the retirement no longer
  verifies. It retires every live linked identifier but the kept one whatever the `Account` rows
  say, only on an unconfirmed account, and is incomplete on a detach the projection does not show
  or a removed id with no identifier. The second ending is unconditional once the adoption ran.
  An arrival whose vouching link a competing adoption removed deletes nothing (`link_gone`).
  An arrival on a proved domain whose connection is not live finishes the adoption, admitting nobody.
  A credential row under ten minutes old whose account row is gone and whose identifier has not
  landed keeps the retirement unfinished across retries; an older one is dropped; a missing vouching link answers `link_gone` before
  `already_confirmed`.
- v13 (2026-12-08): decision 6: the address is confirmed last. The adoption removes and confirms
  nothing; identity retires, then verifies the proved address; the caller confirms only after a
  complete retirement. A failed or interrupted retirement leaves the account unconfirmed and the
  next proof runs it all again from state, so no removed-id record is kept (open question closed).
  An already confirmed account is not retired. An SSO arrival confirms only the address the
  provider asserted in that sign-in. Proposed in review, for the captain's ruling.
- v12 (2026-12-07): decision 6: for a person identity has taken on, the adoption's callers ask
  `IdentityApi.retireWaysInAfterAdoption` after it, keeping the reset's password or the vouching
  link. Identity verifies the proved address, then detaches each live identifier whose `Account`
  row is gone (bar the kept one), then drops their carried secrets, all with the backfill's own
  command ids; refusals are thrown. Asked on an already confirmed account too, so a retry finishes
  a failed one. Ruled in review r10 (option 1 of r9), for the captain's confirmation.
- v11 (2026-12-07): decision 6: an adoption reports the two-step enrolments it removed, so the
  second ending runs for them too; the second ending runs after the commit, so it is excepted
  from "commits nothing", and the consequence states the session its failure leaves usable.
  Proposed in review, for the captain's ruling.
- v10 (2026-12-07): composed with ADR-223's review hold when main merged in: one door call asks
  the address first, then the review (decision 10), and an ownerless key is judged by one
  organization for both. Creating an organization or project moves from `spends` to its own tRPC
  mark, `createsTenant`, read by this check alone (decision 5), since ADR-223 holds no creation.
  Proposed in the merge, for the captain's ruling.
- v9 (2026-12-04): decision 6: a session minted from a password a reset replaced after the
  sign-in checked it is deleted at insert, through a second factor too (its challenge records the
  credential row's last write, not a digest of the password hash). Captain: Sergio Esteban.
- v8 (2026-12-04): decision 6: an SSO arrival ends sessions before it adopts (asking user what the
  adoption would drop), refuses an account no longer holding the address, and a session minted
  from a way in an adoption removed after the guard checked it is deleted at insert; the
  consequence states the one remaining window. Captain: Sergio Esteban.
- v7 (2026-12-04): renumbered from 219 to 220 (langwatch/langwatch#10279 holds 219). Decision 5
  states when the first project's key spends; decision 6 limits SCIM to proved domains, keeps
  only the vouching link (SSO) or the new password (reset), drops two-step enrolments, ends
  sessions before confirming or admitting, and fails closed on a failed adoption. The system
  invariant and the consequences state the limits. Captain: Sergio Esteban.
- v6 (2026-12-04): decision 6: an SSO sign-in that confirms an unconfirmed account drops the
  password and passkeys set before it, keeping its federated links. Captain: Sergio Esteban.
- v5 (2026-12-04): decision 6: a completed reset of an unconfirmed account drops the passkeys
  and sign-in methods set before it, keeping the new password, before it confirms; being
  signed into does not refuse it. Captain: Sergio Esteban.
- v4 (2026-12-02): decision 4 judges an ownerless key that names no project by its own
  organization; decision 6 drops invitation accept, as v2 ruled. Captain: Sergio Esteban.
- v3 (2026-12-02): decision 7 takes on, on request, a signed-in person identity has not taken on
  yet, so their link works; staff and impersonation consequences recorded. Captain: Sergio Esteban.
- v2 (2026-12-02): decisions 6 and 7 as built: invitation accept does not confirm (the inviter holds the invite link); confirm in place reuses `auth.sendMyAddressConfirmation`, creating the email record on request for a person identity has taken on; link lifetime 15 minutes; monitors and evaluators the worker runs skip for an organization with no confirmed member. Captain: Sergio Esteban.
- v1 (2026-12-02): drafted from the map after three challenger lenses: bypass (ownerless
  key, decisions 3 and 4), smaller cut (reuse the marks, no cutover, decisions 1, 2, 8) and
  rollout (decisions 6 and 7). Captain: Sergio Esteban. Status stays Proposed until locked.
