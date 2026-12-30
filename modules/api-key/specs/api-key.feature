Feature: API key lifecycle
  @unit
  Scenario: A minted key can authenticate once
    When a key is created
    Then its plaintext token is returned
    And verification returns the key without exposing its secret

  @unit
  Scenario: No API key is minted while an operator acts as another member
    Given an operator acting as a member of an organization
    When the session asks to create a personal or a service API key
    Then impersonation_cannot_mint_credential is returned with status 403
    And no key is minted and no token is returned

  @unit
  Scenario: A member acting as themselves still mints API keys
    Given a member signed in as themselves
    When they create a personal API key
    Then the request is not refused as an impersonated mint and goes on to the membership check

  @integration
  Scenario: A view-only member lists only their own API keys
    Given a member with organization:view and no organization:manage permission
    When they list API keys through the organization credential door
    Then only their own keys are read

  @unit
  Scenario: A revoked or expired key cannot authenticate
    When a key is revoked or expires
    Then verification rejects its token

  @unit
  Scenario: A personal key cannot exceed its owner's live grants
    When a key is created with a project or team binding
    Then every requested permission is checked at that resolved scope
    And a permission outside the owner's ceiling is rejected

  @unit
  Scenario: A built-in role is checked as every permission it confers
    Given a member who holds organization:view but not the rest of the organization Member role
    When a key with an organization Member binding is created for them
    Then the create is refused

  @unit
  Scenario: A restricted key nobody answers for is refused
    When a restricted key is created with no owner, no creator and no requesting key
    And it is not a platform-managed key
    Then the create is refused and nothing is written

  @unit
  Scenario: A revoked key is refused before its grants are retracted
    When a key is revoked
    Then the key is marked revoked and its shared answer refused before its grants are removed

  @unit
  Scenario: A service key without bindings defaults to organization administration
    When an unowned service key is created without bindings
    Then it receives one organization ADMIN binding

  @unit
  Scenario: A key's create cannot be overtaken by an edit of the key
    Given a key its create has written but not yet activated
    When anyone edits the key's grants
    Then a held key, written system-managed, is refused as not found
    And any other key is refused as revoked, so no create retry meets a later edit

  @unit
  Scenario: A system-managed key is not customer-addressable
    When a customer uses the reserved Langy session name
    Then creation, rename, read and revoke are rejected as not found or reserved

  @unit
  Scenario: A customer key named like a system key stays visible and manageable
    Given a customer key created before "Workflow run" was reserved, carrying that name
    When its owner lists, edits or revokes it
    Then it is listed and the edit and revoke succeed
    And only a key the system minted is hidden, and calls with it never act as the system
    And no new key, and no rename, may take the name

  @unit
  Scenario: Replacing grants is fail-safe
    When replacement grants are attached
    Then the previous grants are revoked only after the new grants exist
    And a failed grant write leaves the previous access intact

  @unit
  Scenario: A CLI device login replaces only older keys for that device
    When a CLI login key is minted
    Then older keys for the same user, organization and device are revoked
    And a newer concurrent key is not revoked

  @unit
  Scenario: The API-key transport moves without changing who may call it
    Given the API-key procedures are owned by the API-key package
    When the process mounts them on its own tRPC root
    Then the browser calls the same procedure names as before
    And every procedure declares the same access decision it declared before

  @unit
  Scenario: An API-key binding identifier is minted by the feature
    When a key's grant needs an AuthZ binding identifier
    Then the feature package mints it
    And it carries the same resource prefix a member's binding carries
    And no composition root describes that prefix

  @unit
  Scenario: An API-key grant warning reaches the process logger
    Given a process supplies a named logger to the API-key service
    When a grant the service expected to revoke is already gone
    Then the logger receives the context and the message unchanged

  # The agent-sandbox sweep. A sandbox key is minted per code agent run and
  # nothing retires it at the end of one, so the hourly sweep is the only thing
  # that revokes an elapsed key. It runs cross-tenant and by predicate, which is
  # why the predicate is spelled out here rather than left to the query: a
  # widened one revokes customer keys across every organization at once.

  @unit
  Scenario: The sandbox sweep revokes only elapsed sandbox keys
    Given a sandbox key whose lifetime has passed
    When the sweep runs
    Then the key is revoked as of the moment the sweep read the clock
    And only keys carrying the reserved sandbox name are considered

  @unit
  Scenario: The sandbox sweep leaves live and already-revoked keys alone
    Given a sandbox key that has not yet elapsed and one already revoked
    When the sweep runs
    Then neither key is written again

  @unit
  Scenario: A key with no expiry is never swept
    Given a sandbox-named key created without an expiry
    When the sweep runs
    Then the key is left untouched

  @unit
  Scenario: The sandbox sweep reports how many keys it retired
    Given three elapsed sandbox keys
    When the sweep runs
    Then it answers three

  # The Langy session key is minted per turn and revoked when the turn ends, but a
  # manager that is killed outright revokes nothing, so the same sweep retires it.

  @unit
  Scenario: The sweep retires elapsed Langy session keys
    Given a Langy session key whose lifetime has passed
    When the sweep runs
    Then the key is revoked as of the moment the sweep read the clock
    And only keys carrying the reserved Langy session name are considered

  @unit
  Scenario: The sweep retires elapsed team conversation keys
    Given a Langy team conversation's key whose lifetime has passed
    When the sweep runs
    Then the key is revoked as of the moment the sweep read the clock
    And a customer's own key under the same name is left alone

  @regression @unit
  Scenario: A team conversation's key is known by its own row
    Given a key LangWatch minted for a Langy team conversation, which no person owns
    When a request arrives with it
    Then it is resolved as a team conversation's key, whatever else is stored about it
    And a customer's key under that name, a key a person owns and a workflow run's key are not

  @unit
  Scenario: The worker composes the sandbox sweep from the feature package
    Given a worker graph composed with the process database
    When the API-key feature installs
    Then it registers the agent-sandbox maintenance pipeline
    And the pipeline's sweep runs the feature's own revoke

  # The CLI login-key parent cascade. A personal ingest key minted by a CLI
  # device session carries `parentApiKeyId`, so revoking the session's login
  # key (a person's own revoke, a re-login, or the session running out)
  # retires the keys minted under it too — from the API-keys page, the REST
  # route, the tRPC mutation and the hourly sweep alike, since the cascade
  # lives on the revoke primitive rather than in any one caller.

  @unit
  Scenario: Revoking a login key retires its ingest keys
    Given a login key with ingestion keys minted under it
    When a person revokes the login key
    Then each ingest key minted under it is also revoked
    And the ingest keys record that the session went, cause "session", not that someone chose them

  @unit
  Scenario: A cause other than a person's own revoke passes through to the children unchanged
    Given a login key with an ingestion key minted under it
    When the login key is revoked with cause "rotation"
    Then the ingestion key is revoked with the same cause "rotation"

  @unit
  Scenario: A cascade that fails does not fail the revoke that triggered it
    Given a login key whose children cannot be read
    When the login key is revoked
    Then the revoke still reports the login key as revoked

  @unit
  Scenario: A cascade does not recurse past one level
    Given a login key with one ingestion key minted under it
    When the login key is revoked
    Then the cascade looks for children exactly once

  @unit
  Scenario: A key minted as its session is being retired does not outlive it
    Given an ingestion key parented to a login key
    When the login key is revoked or its session has expired
    Then verifying the ingestion key's token is refused
    And verifying it while the login key is still live succeeds

  # The CLI login-key sweep. A session the CLI stops refreshing leaves Redis
  # by TTL, which runs no code, so this hourly sweep is what retires its
  # login key — and, through the ordinary revoke cascade, the ingest keys
  # parented to it.

  @unit
  Scenario: The CLI login-key sweep retires elapsed sessions and their ingest keys
    Given a CLI login key whose session has run out
    When the sweep runs
    Then it revokes the key through the feature's own revoke, not a raw update
    And a row with no user is skipped rather than failing the sweep
    And a key another caller already revoked is tolerated

  @unit
  Scenario: The worker composes the CLI login-key sweep from the feature package
    Given a worker graph composed with the process database
    When the API-key feature installs
    Then it registers the CLI login-key sweep on the agent-sandbox maintenance pipeline
    And the pipeline's sweep revokes through the installing graph's own app

  # Device labels. One derivation serves the CLI login key and every ingest
  # key minted under it, so the two carry the same label and a devices
  # listing can show a key beside the session that minted it.

  @unit
  Scenario: A device label is reduced to the charset a key name carries
    Given a free-form device label with characters a key name cannot carry
    When the label is sanitized
    Then it is lowercased, trimmed to 24 characters and stripped of stray dashes

  @unit
  Scenario: A session with neither a chosen label nor a hostname is unknown-device
    Given a device session whose client_info carries neither field
    When its label is derived
    Then it reads "unknown-device"

  @unit
  Scenario: A session's login-key expiry tracks the sooner of the refresh window and the org ceiling
    Given an organization with a maximum session duration
    When a login key's expiry is computed
    Then it is the sooner of the refresh window from now and the ceiling from the session start
    And a session already past the ceiling does not slide forward on a later refresh

  @unit
  Scenario: Tightening the organization's session ceiling brings live login keys forward and retires elapsed ones
    Given an organization whose live CLI login keys expire after the new ceiling from their session start
    When an admin lowers the maximum session duration
    Then each live login key expires at the ceiling from its session start
    And a login key already past the ceiling is revoked with cause expired and counted

  @unit
  Scenario: Clearing the session ceiling leaves refresh windows alone and still retires elapsed login keys
    Given an organization with a live login key and an elapsed one
    When an admin sets the maximum session duration to zero
    Then the live login key keeps its expiry
    And the elapsed login key is revoked and counted

  @unit
  Scenario: A login key retired by the session ceiling counts even when its ingest keys cannot be read
    Given an elapsed login key whose minted ingest keys cannot be read
    When the session ceiling is applied
    Then the login key is revoked and counted

  @unit
  Scenario: A restricted API key reads back the permissions of its private role
    Given a restricted key whose CUSTOM binding points at its own private role
    When the key is read back by id
    Then its permissions are the private role's permissions, as main reports them

  @unit
  Scenario: A key minted by someone holding a grant on an archived team keeps the minter's role
    Given a member holding grants on a live team and on an archived team
    When the member's grants are named for the create-key drawer
    Then the read answers and names the live team
    And the archived team's grant has no scope name
    And the create-key drawer shows an error and disables Create when the read fails

  @unit
  Scenario: Only a platform-minted key with no owner may be bound to a personal workspace it is not owned in
    Given a personal workspace owned by one member
    When the platform mints a system-managed key with no owner bound to that workspace
    Then the binding is accepted and the key acts as no person
    And a key a person asked for, with no owner or another owner, is still refused there

  @unit
  Scenario: A pre-2025 legacy API key still authenticates on every header
    Given a project whose legacy API key is an opaque value from before December 2024, starting "eyJ"
    When it is sent as a bearer, as basic auth, or as X-Auth-Token
    Then it authenticates as that project's legacy API key
    And it is matched as an opaque string, never verified as a JWT

  # A run key's grants are ledger commands the worker folds. When the worker is behind, the first
  # mint cannot confirm them in time; a retry must wait on that same key, not write another one,
  # or it never catches up while the worker is behind.
  @unit
  Scenario: A run key whose grants have not landed answers that access is still processing
    Given the grants projection is behind
    When a run key is minted
    Then the mint fails with "authz_grant_not_confirmed" and status 503, marked retryable
    And no token is returned

  @unit
  Scenario: A retried run key mint waits on the key the first attempt wrote
    Given a run key mint failed with "authz_grant_not_confirmed"
    When the same starter mints a key for the same project and permissions again
    Then no second key is written
    And the first attempt's key is granted again

  @unit
  Scenario: A retried run key mint succeeds with the first attempt's key once its grants land
    Given a run key mint failed with "authz_grant_not_confirmed"
    And the grants have since landed in the projection
    When the same starter mints a key for the same project and permissions again
    Then the first attempt's token is returned
    And no second key is written

  # A run's key is minted once across every api server: the server that claims it shares the
  # token sealed in Redis, and every other server reads that same token (ARCHITECTURE.md §7,
  # "mint once, share sealed").
  @unit
  Scenario: Two api servers minting the same run key at once get one key and the same token
    Given the grants projection is up to date
    When two api servers mint a key for the same starter, project and permissions at once
    Then both return the same token
    And only one key is written

  @unit
  Scenario: Two first attempts on two servers for one run end with one key
    Given the grants projection is behind
    When two api servers mint a key for the same starter, project and permissions at once
    Then both answer "authz_grant_not_confirmed", marked retryable
    And only one key is written
    And a retry once the grants land activates that key

  @unit
  Scenario: A server minting after another activated the run's key gets that key
    Given one api server minted a run's key and its grants landed
    When another api server mints a key for the same starter, project and permissions
    Then it returns the first server's token
    And no second key is written

  @unit
  Scenario: A retried run key mint on another server succeeds with the first attempt's key
    Given a run key mint failed with "authz_grant_not_confirmed" on one api server
    And the grants have since landed in the projection
    When the retry reaches another api server
    Then it returns the first attempt's token for the first attempt's key
    And no second key is written

  @unit
  Scenario: A pending run key past its usefulness is replaced, never activated
    Given a run key mint failed with "authz_grant_not_confirmed"
    And the pending key no longer has the life the run needs
    When the run key is minted again
    Then a new key is written and returned
    And the old pending key stays revoked, never activated

  @unit
  Scenario: A pending run key that was revoked is replaced, never activated
    Given a run key mint failed with "authz_grant_not_confirmed" after the key was activated
    And the pending key was then revoked
    When the run key is minted again
    Then a new key is written and returned

  # A caller that is retried (a Langy turn for an insights run) holds its key under a name: the
  # retry reuses the key and its pending grant instead of minting another while the fold is slow.
  @unit
  Scenario: A held key is written once and handed to a retry with its pending grant
    Given a held key was written and its grants have not landed
    When the same caller asks for the key held under the same name again
    Then no second key is written
    And the first attempt's key is granted again and returned once its grants land
    And only the call that activated the key reports it as created

  @unit
  Scenario: A held key's grants that land after a slow fold still let the caller proceed
    Given the grants fold 48 seconds after they are appended
    When the caller retries at the pace the refusal names, up to four attempts
    Then the caller gets the key and one key exists

  @integration
  Scenario: A held key whose role and grant land between its tries is one key with one of each
    Given the API key and authorization modules are installed together
    And the key's role folds only after the first try and its grant only after the second
    When the caller asks for the held key three times
    Then the first two asks are refused as retryable at the held key's pace
    And the third ask activates the key the first ask wrote
    And the grants log holds one definition of the key's role and one grant for it

  @unit
  Scenario: A held key's retries send its own role and grant under the same ids
    Given the grants fold 25 seconds after they are appended
    When the caller retries until the grant is read back
    Then every try defines the key's own role under one command id, from the key and its content
    And every try sends the key's creation as its business time, so a late try never beats an edit
    And every try that reaches the attach sends that command id and one binding id per binding
    And a binding beside the key's own role is named the same way on every try
    And an edit of the key sends neither, so each edit is a new fact

  @unit
  Scenario: A held key is never handed to another person
    Given a key is held under a name for one person
    When another person asks for a key under the same name
    Then a new key is written for that person

  @unit
  Scenario: A held key that was revoked or has lapsed is minted over
    Given a key held under a name was revoked, or has less life left than its caller needs
    When the key is asked for under the same name
    Then a new key is written and returned

  @unit
  Scenario: A held key revoked before it is activated stays revoked
    Given a held key was written and its grants landed
    And the key was revoked before its activation
    When the key is activated
    Then it stays revoked
    And the caller is told to retry, which mints a new key

  @unit
  Scenario: A released held key is minted fresh
    Given a key is held under a name
    When its held entry is released and the key is asked for again
    Then a new key is written and returned
