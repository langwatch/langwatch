# See dev/docs/adr/110-grant-aggregates-are-grants.md
# Rollout and migration behaviour lives in specs/migration/authz-grants-rollout.feature
#
# Scenarios tagged @unimplemented state designed behaviour no test enforces
# yet. Some of it is already true in code; the tag records that nothing pins
# it, which is the honest reading until a binding exists.

@authz @grants
Feature: Authorization grants
  As the LangWatch platform
  I want every access fact stored as an event against the thing it is about,
  and every permission check answered from a projection of those events
  So that access is auditable and replayable without any check ever reading
  the event log

  # Vocabulary, used exactly:
  #   event log   the durable ClickHouse record of what happened
  #   projection  the Postgres tables a check reads (Grant, Role)
  #   pipeline    command -> group queue -> event log + projection
  #   compat head the legacy tables (RoleBinding, ShareLink, CustomRole)
  #               kept in step so unmigrated readers keep answering
  # There is no "ledger" — the word meant all three at once.

  Background:
    Given an organization "org_acme"

  # ═══ Aggregates ═══════════════════════════════════════════════════════
  # The organization is the TENANT of every event — the isolation and
  # routing boundary. It is the aggregate of nothing: each aggregate is the
  # entity the events are about.

  @unit
  Scenario: A grant's aggregate is the grant
    When a grant is attached for a principal at a scope in "org_acme"
    Then the appended event's aggregate type is "authz_grant"
    And the appended event's aggregate id is the grant id
    And the appended event's tenant is "org_acme"

  @unit
  Scenario: A role's aggregate is the role
    When a custom role is defined in "org_acme"
    Then the appended event's aggregate type is "authz_grant"
    And the appended event's aggregate id is the role id
    And the appended event's tenant is "org_acme"

  @unit
  Scenario: Two grants under one action never collide
    Given one operator action attaches two grants
    When the commands are emitted
    Then each grant is its own aggregate with its own idempotency key
    And neither statement dedupes the other

  @unit @unimplemented
  Scenario: No authorization aggregate is keyed by the organization
    When every authorization command type is inspected
    Then none of them derives its aggregate id from the organization
    And rollout state is not stored on an authorization aggregate

  @unit @unimplemented
  Scenario: One command names one aggregate
    When 462 grants are stated
    Then one attach command is sent per grant
    And no command carries facts for more than one aggregate

  @integration @unimplemented
  Scenario: Grants of one organization are written concurrently
    Given 500 grants are attached for "org_acme"
    When the pipeline drains
    Then the grants are processed in parallel rather than one per-organization queue
    And events for any one grant are applied in order

  @unit
  Scenario: One grant's projection write reads only its own row
    Given an organization holding 70000 grants
    When one further grant is attached
    Then a single grant row is written
    And the work done does not grow with the number of grants the organization holds

  # ═══ Identity ═════════════════════════════════════════════════════════
  # The rule is stability across retries, not determinism. The event log
  # sorts by (TenantId, AggregateType, AggregateId, IdempotencyKey), so an id
  # minted per attempt lands on a different aggregate and nothing dedupes.

  @unit @unimplemented
  Scenario Outline: A grant id is stable for the life of the fact it names
    Given a grant that originates from <origin>
    When the same fact is stated twice
    Then both statements carry <id source> as the grant id
    And the second statement appends no second event

    Examples:
      | origin                    | id source                        |
      | a legacy role binding row | the legacy row's own id          |
      | a legacy share link       | the legacy row's own id          |
      | an inferred member floor  | an id derived from the fact      |
      | an operator's live write  | a KSUID minted once per action   |

  @unit @unimplemented
  Scenario: A live write reuses its id when the action is retried
    Given an operator grants a user access and the request times out
    When the client retries the same action
    Then the same grant id is used
    And exactly one grant exists afterwards

  @unit @unimplemented
  Scenario: Re-attaching after a revoke is a new grant
    Given a grant that was attached and then revoked
    When the same principal is attached at the same scope later
    Then the new grant has a different id from the revoked one

  @unit @unimplemented
  Scenario: A role keeps its id when it is renamed
    Given a custom role with grants referencing it
    When the role is renamed
    Then the role id is unchanged
    And every grant referencing it still resolves its permissions

  @unit @unimplemented
  Scenario: A binding id stays the handle a customer already holds
    Given a customer captured a role binding id from the API
    When their organization moves onto the projection
    Then deleting that binding by the captured id still works

  # ═══ The write path ═══════════════════════════════════════════════════

  @unit
  Scenario: Every write goes through the group queue
    When any authorization command is issued
    Then it is enqueued
    And nothing is written to the event log or the projection before it is

  @unit @unimplemented
  Scenario: A projection write never runs inline
    Given the queue is unavailable
    When an authorization command is issued
    Then no fold runs on the calling path
    And the write fails rather than applying partially

  @unit
  Scenario: Attaching a grant while the queue is unavailable fails loudly
    Given the queue is unavailable
    When an operator grants a user access
    Then the request is refused with a handled error
    And no access is granted

  @integration @unimplemented
  Scenario: Revoking while the queue is unavailable still denies
    Given the queue is unavailable
    And a user holds a grant in "org_acme"
    When the grant is revoked
    Then the user is denied before the call returns
    But no revocation event is recorded

  # ═══ Writes that bypass the queue ═════════════════════════════════════
  # Two writes reach the projection directly. Both can only ever make a
  # denial true earlier — neither can grant. They are the only authz writes
  # whose effect may exist without an event behind it.

  @unit @unimplemented
  Scenario Outline: A direct projection write is counted and logged
    When <cause> writes the projection directly
    Then the bypass counter increments with reason <reason>
    And a log line records the organization and the reason

    Examples:
      | cause          | reason     |
      | a revocation   | revocation |
      | an offboarding | offboard   |

  @unit @unimplemented
  Scenario: A direct write can only deny
    When the direct projection write path is inspected
    Then it only ever removes access
    And no path through it grants access

  # ═══ Checking a permission ════════════════════════════════════════════

  @unit @unimplemented
  Scenario: A check reads the projection and never the event log
    When a permission is checked for a member of "org_acme"
    Then the answer comes from the projection
    And the event log is not read

  @unit @unimplemented
  Scenario: Collective principals are expanded at check time
    Given a grant held by a team in "org_acme"
    When a permission is checked for a member of that team
    Then the team's grant applies to them
    And no per-member copy of that grant exists

  @unit @unimplemented
  Scenario: A grant naming a role that has not arrived yet grants nothing
    Given a grant whose role has not been written to the projection
    When a permission is checked for its principal
    Then the permission is denied

  @unit @unimplemented
  Scenario: A projection behind the event log grants less, never more
    Given the projection is missing recent grants
    When permissions are checked
    Then every answer is the same or more restrictive than the truth

  @integration @unimplemented
  Scenario: A check answers the same before and after an organization moves
    Given "org_acme" with team, project and organization scoped access
    When the same checks are asked from each path
    Then every answer is identical

  @unit
  Scenario: The resource-tier collect never pins an organization's head beyond one read
    Given a check that consults resource-tier grants
    When the collect runs
    Then it reads the organization's migration state once
    And every branch of the collect honours that one answer

  # ═══ The read fence ═══════════════════════════════════════════════════
  # Grants are revoked and roles deleted by marking, not deleting. Every
  # access-deciding read therefore filters the marks out, in one place.

  @unit
  Scenario: A revoked grant authorizes nothing
    Given a grant row marked revoked
    When an access-deciding read runs
    Then that row is never returned

  @unit
  Scenario: A deleted role grants nothing
    Given a role row marked deleted
    When an access-deciding read runs
    Then no grant resolves permissions through that role

  @unit
  Scenario: Every access-deciding read goes through the fence
    When the projection's read paths are inspected
    Then each one filters revoked grants and deleted roles
    And the filter lives in one place rather than being repeated

  # ═══ Revocation ═══════════════════════════════════════════════════════

  @unit @unimplemented
  Scenario: A revoke names a principal and scope, not a list of ids
    When a caller revokes a principal's access at a scope
    Then the grants to revoke are resolved by filter
    And the caller does not supply the ids

  @integration @unimplemented
  Scenario: A revoke is not defeated by an incomplete list
    Given a principal holding a grant the caller did not enumerate
    When their access at that scope is revoked
    Then that grant is revoked too

  @integration @unimplemented
  Scenario: A revoked grant is denied before the call returns
    Given a user holding a grant in "org_acme"
    When the grant is revoked
    Then the user is denied immediately
    And the denial does not wait for the queue to drain

  @unit @unimplemented
  Scenario: Applying a revocation twice is harmless
    Given a revocation already applied to the projection
    When the same revocation is applied again
    Then nothing changes and no error is raised

  @integration
  Scenario: A revocation never touches a resource outside the caller's project
    Given a share link belonging to another project
    When a caller revokes a resource's links
    Then that link is untouched
    And no event is appended for it

  @integration
  Scenario: Revocation routing never trusts a cached answer
    Given an organization whose read path changed since the gate was cached
    When a revocation is routed
    Then it reads the current state rather than the cached answer

  # ═══ Offboarding ══════════════════════════════════════════════════════

  @integration @unimplemented
  Scenario: Offboarding ends access before the call returns
    Given a member holding grants across several projects in "org_acme"
    When the member is offboarded
    Then every grant they hold is denied before the call returns

  @integration @unimplemented
  Scenario: Offboarding revokes by principal, not by enumeration
    Given a member holding a grant the offboarding caller did not list
    When the member is offboarded
    Then that grant is denied too
    And the member holds no access afterwards

  @integration
  Scenario: A delayed live attach is rejected after offboarding
    Given a live USER attach captured before the member is offboarded
    When its projection arrives after the member leaves and rejoins
    Then the old attach is rejected by the membership lifetime fence
    And the old legacy USER binding is gone

  @unit
  Scenario: A live USER attach carries the membership lifetime it locked
    Given an attach naming a member of "org_acme"
    When the attach is stated
    Then the fact carries the lifetime read under that membership's row lock
    And an attach naming a user with no live membership is refused

  @unit
  Scenario: A grant for a user with no live membership is refused as outside the organisation
    Given a user who holds no live membership of "org_acme"
    When an admin grants that user a role in "org_acme"
    Then it is refused with grant_principal_not_found, a 422, never a server error
    And no grant is stated

  @unit
  Scenario: The insert is fenced on the lifetime the fact was stamped against
    Given a stamped USER fact arriving at the projection
    When the row is written
    Then the insert names the membership lifetime and takes its row lock

  @unit
  Scenario: Only a founder's own admin grants may state their own lifetime
    Given a grant carrying the founder bootstrap marker
    When the wire reads it
    Then it is accepted only as a stamped USER admin organization or team grant
    And an organization bootstrap naming another organization is refused

  @unit @unimplemented
  Scenario: Offboarding records one revocation per grant
    When a member holding 12 grants is offboarded
    Then 12 revocation events are appended
    And each is recorded against its own grant

  @unit
  Scenario: Revoking an orphaned group binding runs before the membership edit commits
    Given a membership edit that orphans a group's binding
    When the edit is saved
    Then the orphaned binding's revocation is issued before the edit commits
    And a failure to revoke fails the edit


  # ═══ Read-your-writes ═════════════════════════════════════════════════

  # An attach and a role definition hold, bounded, for the authoritative
  # projection to make their rows readable. The default write contract confirms
  # before returning; an explicitly asynchronous attach can return after the
  # durable append without reading the projection. Compatibility rows, revoked
  # grants and deleted roles never confirm a write.

  @unit
  Scenario: A default write fails when its projection lags
    Given an attach using the default read-your-writes contract
    When the read-your-writes window passes with the rows not readable
    Then the write fails with "authz_grant_not_confirmed"

  @unit
  Scenario: An asynchronous write is accepted before its projection lands
    Given an attach whose caller explicitly writes asynchronously
    When the durable append succeeds before the rows are readable
    Then the write is reported as done
    And the projection is not read

  @unit
  Scenario: A write whose caller requires the projection fails when it lags
    Given an attach whose caller requires the projection
    When the read-your-writes window passes with the rows not readable
    Then the write fails with "authz_grant_not_confirmed"

  @unit
  Scenario: A role definition whose caller requires the projection fails when it lags
    Given a role definition whose caller requires the projection
    When the read-your-writes window passes with the row not readable
    Then the write fails with "authz_grant_not_confirmed"

  @unit
  Scenario: A required write that lands inside the window passes
    Given an attach whose caller requires the projection
    When the rows become readable inside the window
    Then the write is reported as done

  @unit
  Scenario: A compatibility-only row cannot confirm an attach
    Given the compatibility row exists but the Grant row does not
    When the read-your-writes window passes
    Then the write fails with "authz_grant_not_confirmed"

  @unit
  Scenario: A revoked Grant cannot confirm an attach
    Given the Grant row is revoked
    When the read-your-writes window passes
    Then the write fails with "authz_grant_not_confirmed"

  @unit
  Scenario: A delayed Grant projection confirms an attach
    Given the Grant row arrives inside the read-your-writes window
    When the projection is checked again
    Then the write is reported as done

  @unit
  Scenario: A retry is confirmed by the earlier attempt's landed append
    Given a write that failed with "authz_grant_not_confirmed" because its fold lands after the window
    When it is retried after, or while, the earlier attempt's append lands
    Then the retry is confirmed by that append, without waiting for its own
    And a skipping attach reports the earlier grant as a duplicate and only that grant stands

  @unit
  Scenario: A role definition is confirmed by the canonical Role projection
    Given a canonical Role row with the requested name and permissions
    When the role definition is written
    Then the write is reported as done

  @unit
  Scenario: A role definition that clears the description waits for the cleared Role row
    Given a canonical Role row with the requested name and permissions but the old description
    When the role definition is written without a description
    Then the write is not confirmed

  @unit
  Scenario: A retry under the caller's command id records one role definition
    Given an API key's own role definition sent under its key's stable command id
    When the same definition is sent again under that id before it lands
    Then both are sent under that id
    And the event log keeps one role definition and the audit trail one row

  @unit
  Scenario: A role defined with no command id is a new fact every time
    Given an API key's own role defined with no command id of the caller's
    When it is defined again, then changed, then changed back
    Then every define is sent, each under an id the ledger mints for it

  @integration
  Scenario: A role edited in the millisecond it was last written keeps the edit
    Given a stored role
    When it is edited in that same millisecond, or on a server whose clock runs behind
    Then the edit is stored and the write is reported as done
    # The fold keeps the later business time, so an edit is stamped after the row it replaces.

  @unit
  Scenario: A save that changes nothing never costs the edit after it
    Given a stored role saved again as it is, on a server whose clock runs behind
    When it is edited before that save is folded
    Then the edit is stored and the write is reported as done

  @unit
  Scenario: A role deleted in the millisecond it was last written is deleted
    Given a stored role
    When it is deleted in that same millisecond, or on a server whose clock runs behind
    Then the role is gone and the delete is reported as done

  @unit
  Scenario: A define after a key role's delete not waited for is sent and not confirmed
    Given an API key's own role, live with the definition a retry restates
    When the role is deleted without waiting for the fold and then defined again
    Then the delete is marked on the Role row at once
    And the definition is sent and refused, the role staying deleted

  @unit
  Scenario: A custom role's delete not waited for is left to the fold
    Given a live custom role
    When it is deleted without waiting for the fold
    Then the Role row stays live until the delete folds

  @integration
  Scenario: A held key whose role and grant land after a slow fold has one of each
    Given an API key's own role and its grant, sent under the key's stable ids each try
    And a fold that lands the role only after two tries and the grant only after two more
    When the tries run until the grant is read back
    Then the event log keeps one role definition and one grant
    And the audit trail has one row for the role definition and one for the grant
    And the key holds exactly one live grant

  @integration
  Scenario: A held key's other grant retried before the fold has one audit row
    Given an API key's create that also binds the key to a built-in role, under the create's ids
    And a fold that lands each grant only after a retry
    When the tries run until both grants are read back
    Then the event log keeps one grant attach for each grant
    And the audit trail has one row for each, and the key holds both grants live

  @integration
  Scenario: A late copy of a key's create never overwrites a later edit
    Given an API key's own role defined by its create, under the create's id and creation time
    And the role edited afterwards
    When a retry of the create is written and folded after the edit
    Then the role keeps the edit, as the retry carries the older business time

  @integration
  Scenario: A revoked API key grant attached again is recorded as a new grant
    Given an API key's own grant that was attached and then revoked
    When an edit grants the key again, under a fresh binding id and no command id
    Then a new grant is attached under a new id, live, with its own audit row

  @integration
  Scenario: Grants other than an API key's own keep the ids they are attached under
    Given an API key bound to a custom role and to a built-in role
    When both bindings are attached
    Then each grant keeps the id it was asked under
    And each audit row is keyed on its event id

  @unit
  Scenario: A custom role definition is recorded even when it restates the live row
    Given a custom role whose live row already carries the requested definition
    When the same role definition is written again
    Then the definition is recorded again

  @unit
  Scenario: Deleting a role binding twice answers not found the second time
    Given a role binding whose grant was revoked but whose compatibility row has not been removed yet
    When the binding is looked up for deletion
    Then it reads as missing

  @unit
  Scenario: A restricted API key's private role permissions are read by id within its organization
    Given a live role of the system API key kind in the organization
    When its permissions are read by id
    Then the role is returned with its permissions, whatever its kind

  @unit
  Scenario: A changed binding role is confirmed by the canonical Grant projection
    Given a canonical Grant row with the requested role
    When the binding role is changed
    Then the write is reported as done

  @unit
  Scenario: A deleted role is confirmed when the canonical Role projection is gone
    Given the canonical Role row disappears
    When the role is deleted
    Then the write is reported as done

  @unit
  Scenario: Requiring the projection waits for it even when the wait is switched off
    Given an attach whose caller requires the projection and asks not to wait
    When the read-your-writes window passes with the rows not readable
    Then the write fails with "authz_grant_not_confirmed"

  # ═══ The projection ═══════════════════════════════════════════════════

  @unit @unimplemented
  Scenario: The projection is written by the pipeline alone
    When application code attempts to write a grant row directly
    Then it cannot
    And the only direct writes are the two deny-only paths

  @unit @unimplemented
  Scenario: A write never removes a row its own events do not name
    Given a grant whose events attach and then revoke it
    When the write is applied
    Then only that grant's row changes
    And no row belonging to any other grant or role is removed

  @unit @unimplemented
  Scenario: A role still referenced by live rows keeps its projection row
    Given a custom role that legacy rows still reference
    When a pass would remove roles no longer stated
    Then that role's row is kept
    And every grant referencing it still resolves its permissions

  @integration @unimplemented
  Scenario: Replaying an organization reproduces the same rows
    Given an organization whose grants were written through the pipeline
    When its events are replayed
    Then the projection holds exactly the rows it held before

  @unit
  Scenario: A redelivered grant event cannot revert a newer one
    Given a grant row written from a newer event
    When an older event for the same grant is delivered again
    Then the row keeps the newer state

  @unit
  Scenario: A grant written to the projection is readable on the legacy head
    Given "org_acme" writes grants through the pipeline
    When a grant lands in the projection
    Then the compat head shows the equivalent legacy row
    And readers of the legacy tables keep answering correctly

  @unit
  Scenario: A revoked grant is gone from the legacy head
    Given a grant with a compat binding on the legacy head
    When the grant is revoked
    Then the compat binding is removed
    And the legacy resolver no longer answers yes to that access

  @unit
  Scenario: A redelivered attach after a revoke leaves no compat binding
    Given a grant that was attached and then revoked
    When an older attach event for it is delivered again
    Then the authoritative row stays revoked
    And the compat binding is not rebuilt from the stale event
    And it is removed rather than resurrected

  @unit
  Scenario: A filtered revoke reaches Grant-head rows with no compat binding
    Given a filtered revoke naming a principal
    And that principal holds a Grant-head row the compat head cannot express
    When the revoke runs on the ledger fork
    Then the revoked set contains the matching live Grant ids
    And the row with no compat binding is revoked, not left resolving

  @unit
  Scenario: A filtered revoke preserves excluded grant ids
    Given an API key with multiple custom-role grants
    When selected roles are revoked while naming grants to retain
    Then only live grants for those roles and that key are revoked
    And the retained grant ids are excluded

  # ═══ Share links and the compat heads ═════════════════════════════════
  # Share links live on both heads until every organization has moved:
  # the projection decides, the legacy ShareLink row keeps old readers and
  # old code paths answering.

  @unit
  Scenario: Revoking a link whose grant row has not landed still records the fact
    Given a share link whose projection row has not landed yet
    When the link is revoked
    Then the revocation is recorded anyway
    And the link stops answering on both heads

  @unit
  Scenario: A failed cutover read routes a revocation toward deleting both heads
    Given the organization's migration state cannot be read
    When a share revocation is routed
    Then it deletes from both heads rather than guessing one

  @unit
  Scenario: A resource-wide revoke also names the links only the compat head can see
    Given a resource with links visible only on the compat head
    When the resource's links are revoked
    Then those links are revoked too

  @unit
  Scenario: A consumed view and its compat mirror commit together
    Given a share link viewed for the first time
    When the view is consumed
    Then the projection row and the compat mirror update in one transaction

  @unit
  Scenario: A view that loses the first-view race retries in a fresh transaction
    Given two requests consuming the same first view
    When one loses the race
    Then it retries in a fresh transaction
    And exactly one first view is recorded

  # ═══ Minting from legacy credentials ══════════════════════════════════
  # Legacy API keys carry access no grant states yet. The first authenticated
  # use states it — once, off the request path, and never widening.

  @unit
  Scenario: A legacy service key states its access the first time it is used
    Given a legacy service key holding access no grant states
    When the key authenticates for the first time
    Then its access is stated as grants

  @unit
  Scenario: A key that already states its access mints nothing
    Given a key whose access is already stated
    When it authenticates again
    Then no further grant is stated

  @unit
  Scenario: A key owned by a user mints nothing it did not already have
    Given a key owned by a user
    When its access is stated
    Then the grants never exceed what the key could already do

  @unit
  Scenario: The mint never holds up the request that triggered it
    When a key's first use triggers the mint
    Then the request completes without waiting for it

  @unit
  Scenario: A key that is busy authenticating mints once, not once per request
    Given many concurrent requests with the same key
    When they authenticate together
    Then the key's access is stated exactly once

  @unit
  Scenario: A mint that fails leaves the credential working
    Given the mint fails
    When the key authenticates
    Then the key keeps working exactly as before
    And the mint is retried on a later use

  @unit
  Scenario: A key born during a parked genesis import still mints once the organization migrates
    Given a key created while its organization's import was parked
    When the organization completes the migration
    Then that key's access is stated on its next use

  # ═══ Security ═════════════════════════════════════════════════════════

  @unit @unimplemented
  Scenario: A share token is not stored in the projection in the clear
    Given a share link whose token authorizes anonymous reads
    When it becomes a resource grant
    Then the projection stores only a hash of the token
    And a presented token is matched against that hash

  @integration @unimplemented
  Scenario: A replay refuses to run over a gap it cannot account for
    Given revocations were applied directly while the queue was unavailable
    When an operator replays the projection
    Then the replay refuses and names the window
    And access revoked during that window is not restored silently

  @unit @unimplemented
  Scenario: Platform operator access is never a grant
    Given a platform operator acting inside "org_acme"
    When grants are stated for that organization
    Then no grant is created for that operator
    And their access continues to come from the platform role alone

  @unit @unimplemented
  Scenario: Every projection read is scoped to one organization
    When the projection is queried for a permission check
    Then the query names the organization
    And no query can return another organization's grants

  @unit @unimplemented
  Scenario: Personal workspace teams keep their access team-scoped
    Given "org_acme" has a personal workspace team
    When its access is stated
    Then the grants are team-scoped
    And no organization-scoped access is created

  @unit
  Scenario: The permission vocabulary the UI reads pulls in no server code
    When the browser imports the permission vocabulary
    Then nothing that runs at import time on the server comes with it
    And the client bundle boots

  # ═══ Attribution ══════════════════════════════════════════════════════
  # One actor vocabulary (the package's Actor union): who caused an action is
  # minted at the boundary that authenticated it, and serialized to the
  # ledger record through one seam. No call site builds a "system:..." or
  # "apikey:..." string by hand.

  @unit
  Scenario: Every ledger fact names its actor from one vocabulary
    Given an action attributed to a person, a credential, a named surface, or the platform itself
    When the fact is stamped for the ledger
    Then each actor kind serializes through the one seam
    And no identifier string is assembled at a call site

  @unit
  Scenario: A platform-initiated fact is attributed to the code that made it
    Given the platform acts with no person or credential behind it
    When the fact is stamped
    Then the actor names the code path that decided to act
    And the platform is never an anonymous actor

  # ═══ Braid grants, read before they are written ═══════════════════════
  # ADR-201 (Braids) writes a braid as a shared project-reader grant on a
  # span condition, with its compiled where and the braid a change replaces.
  # The release before it reads those facts, so a worker still on it during a
  # rolling upgrade folds a braid's attach rather than refusing and retrying
  # it. Braids are honoured from the release that ships their fence
  # (modules/authz/specs/braids.feature).

  @unit
  Scenario: A braid's attach is read before braids are written
    Given a braid's attach with a span condition, its compiled where and the braid it replaces
    When it arrives as an event or as a command
    Then it is accepted with every one of those fields kept
    And an empty id for the braid it replaces is refused

  @unit
  Scenario: A braid's where is refused without its compiled form
    Given a braid's span condition carrying a where
    When it arrives without the where's compiled form
    Then it is refused
    And a compiled form with no where beside it is refused too

  @unit
  Scenario: Only a braid writes a span condition
    Given a shared read from any source other than a braid
    When it carries a span condition, or a compiled where
    Then it is refused
    And the same read on a trace condition is still accepted

  @unit
  Scenario: The fold writes a braid's row as the release that writes braids does
    Given a braid's attach made by a person, replacing an earlier braid
    When the fold writes its row
    Then the row names that person as its creator and the braid it replaces
    And it keeps the compiled condition
    And a braid no person made, or a shared read no braid made, names no creator

  @integration
  Scenario: A braid's row keeps the braid it replaces through a later write
    Given a braid's row is written naming the braid it replaces
    When it is read back
    Then it names that braid
    And a later write of the same row naming another braid replaces it

  @integration
  Scenario: The aggregate reconciler never revokes or reattaches a braid
    Given a reader project holding an aggregate's shared read and a braid
    When its shared reads are listed for the aggregate reconciler
    Then only the aggregate's shared read is listed

  # ═══ Provenance ═══════════════════════════════════════════════════════
  # Two facts, not one. The SOURCE is which surface authored the grant, which
  # the actor cannot say: a directory sync and an approved request to join
  # both act as the platform. The ACTOR is who caused it, and for those same
  # two surfaces that is nobody — a system principal, named from the closed
  # registry. Both vocabularies are shared, so a surface states which entry
  # it is rather than inventing a label.

  @unit
  Scenario: A grant states which surface authored it
    Given a surface that grants access on a customer's behalf
    When it states the grant
    Then the fact carries that surface as its source

  @unit
  Scenario: A grant nobody attributed is the grants service's own
    Given a grant made through the ordinary access surfaces
    When no source is stated
    Then the fact is attributed to the grants service

  @unit
  Scenario: The wire accepts every source the vocabulary names
    Given a source is added to the shared vocabulary
    When a grant arrives naming it
    Then the wire accepts it with no second list to edit
    And a source the vocabulary does not name is refused

  @unit
  Scenario: A write with no person behind it names the surface that made it
    Given a grant write with no person or credential behind it
    When the surface states the write
    Then the fact names the surface from the closed registry
    And a write made by a person still names that person

  # A revocation carries no source of its own, and does not need one: the
  # actor already names the surface and the reason carries the rest, so
  # attributing an automated removal needs no new field on the fact.

  @unit
  Scenario: A revocation names the surface that made it without a source of its own
    Given a surface removes access it granted earlier
    When the revocation is stated
    Then the fact names the surface as its actor
    And the audit trail records it rather than treating it as backdated history

  # ═══ Audit ════════════════════════════════════════════════════════════

  @integration
  Scenario: A grant a person made is recorded in the audit trail
    When a person grants a user access
    Then an audit row records who did it and what changed

  @unit
  Scenario: Facts stated by the platform itself never reach the audit trail
    When the platform states grants on its own behalf
    Then no audit row is written for them

  @unit
  Scenario: A grant an automated surface made still reaches the audit trail
    Given a surface grants access on a customer's behalf
    When the grant is stated
    Then an audit row records it and names the surface
    And only backdated history is left out

  @unit
  Scenario: A grant write is recorded on the grants path
    Given "org_acme" receives an authorization change through the grants path
    When the change is recorded
    Then an audit row records the grant change

  @unit
  Scenario: A fact delivered twice writes one audit row
    Given a fact delivered twice
    When it is handled
    Then exactly one audit row exists

  @unit
  Scenario: A role definition appended twice under one idempotency key writes one audit row
    Given an API key's own role definition appended twice under its create's command id
    And each append has its own event id
    When both are handled
    Then exactly one audit row exists
    And a role definition on another role that shares the key still gets its own row
    And a custom role's definition, and any other event, is still keyed on its event id
    And an edit of the key's role, under a minted key, keeps its event id and business time

  @unit
  Scenario: An API key's own-role grant attached twice under one key writes one audit row
    Given an API key's grant appended twice under its create's stable command id
    When both are handled
    Then exactly one audit row exists
    And any other attach, a user's under that prefix included, keeps its event id as its row id

  @unit
  Scenario: A key's create audited under its fact is dated by its append
    Given an API key's grant appended under its create's id, carrying the key's creation time
    When it is handled
    Then its audit row is dated by its append, so it never lands behind an export's watermark
    And every other row is still dated by its business time

  @unit @regression
  Scenario: Migrated custom bindings retain their permission restrictions
    Given an organization, team or project binding retains ADMIN beside its customRoleId
    When the custom role only grants traces:view
    Then project:delete is denied
    And a missing custom role fails closed
