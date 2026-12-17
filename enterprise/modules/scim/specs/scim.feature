Feature: Enterprise SCIM package boundary
  SCIM contracts and token verification are reusable outside the application.

  @unit
  Scenario: The token list answers only the summary fields the settings page declares
    Given an organization with one SCIM token
    When the settings page lists the organization's tokens
    Then each entry carries its id, connection, description, creation and last use, and no organization id

  @unit
  Scenario: Token values are stored only as hashes
    When an organization generates a SCIM token
    Then the repository receives an HMAC-SHA256 digest keyed on the deployment secret rather than the token value

  @unit
  Scenario: Entitlement is checked whenever a token is exercised
    Given a valid SCIM token for an organization without an Enterprise plan
    When an identity provider exercises the token
    Then verification reports plan_not_entitled without recording token use

  @unit
  Scenario: Revocation is organization scoped
    Given a token owned by another organization
    When an organization tries to revoke it
    Then the service reports scim_token_not_found

  Rule: The directory webhook is authenticated, fresh, and tenanted by its credential

    The deployment secret proves the delivery came from the configured provider
    integration; it never names a tenant. The organization provisioned is the one
    the presented SCIM token belongs to, so a payload cannot select a directory.

    @unit
    Scenario: A signed SCIM webhook delivery provisions the token's own organization
      Given a delivery signed with the deployment secret
      And a SCIM token belonging to one organization
      When the payload names an e-mail address in another organization's domain
      Then the member is provisioned in the token's organization
      And the payload's domain resolves no organization at all

    @unit
    Scenario: A SCIM webhook delivery without a directory token provisions nothing
      Given a delivery signed with the deployment secret and no SCIM token
      When the webhook is delivered
      Then the delivery is refused and nothing is provisioned

    @unit
    Scenario: A SCIM webhook delivery signed with the wrong secret is refused
      Given a delivery signed with a secret the deployment does not hold
      When the webhook is delivered
      Then the delivery is refused and nothing is provisioned

    @unit
    Scenario: A replayed SCIM webhook delivery is refused
      Given a delivery that was already accepted
      When the same bytes and signature are delivered again
      Then the second delivery is refused and provisions nothing twice

    @unit
    Scenario: A SCIM webhook delivery outside the freshness window is refused
      Given a delivery signed an hour ago
      When the webhook is delivered
      Then the delivery is refused and nothing is provisioned

    @unit
    Scenario: A deployment without directory sync does not serve the SCIM webhook
      Given a deployment that configured no webhook secret
      When the webhook is delivered
      Then the response does not distinguish the path from one that was never served

  Rule: An existing account joins through the directory only on a domain the organization proved

    A directory may mint a new account, and may link an existing account whose
    address is on a domain one of the organization's connections has proved.
    Any other existing account is refused: the person joins by invitation.

    @unit
    Scenario: A pushed address on an unproven domain that already has an account is refused
      Given an account already exists for an address on a domain the organization has not proved
      When the directory creates that user
      Then the push is refused with 409 and no membership or directory resource is written

    @unit
    Scenario: A pushed address on a proven domain that already has an account is linked directly
      Given an account already exists for an address on a domain one of the organization's connections proved
      When the directory creates that user
      Then the account becomes a member at once

  Rule: Pushes of one new person at once read as one creation

    A provider that retries in parallel sends the same new person twice. One
    push mints the account; the other answers the conflict a duplicate sent
    afterwards gets, never a failure.

    @unit
    Scenario: The push that loses the mint of a new person answers 409
      Given two pushes of the same new person arrive together
      When the second loses the race to mint the account
      Then it answers 409 as a duplicate sent afterwards does

  Rule: A name is patched one half at a time

    SCIM carries a name as two parts and this product stores one string, so a
    patch naming only the surname keeps the forename it did not mention.

    @unit
    Scenario: A patch naming only the surname keeps the forename
      Given a member stored as one display name
      When the directory patches only the family name
      Then the stored name keeps its given name

    @unit
    Scenario: A patch sending the family name as a dotted path is applied
      Given a member stored as one display name
      When the directory patches name.familyName with a scalar value
      Then the stored name is updated rather than silently accepted

  Rule: A blank external identifier means the directory has none

    RFC 7644 makes externalId optional, and a provisioning client with none
    sends the key empty as readily as it omits it. Refusing on a minimum
    length turned that into a 400 for the whole person, so blank is read as
    absent — while a blank identifier still never reaches a store.

    @unit
    Scenario: A blank external identifier is read as none rather than refused
      Given a directory pushing a person with no external identifier
      When the push carries externalId as an empty string
      Then the push is accepted and the identifier is read as absent

  Rule: A directory is read back one whole page at a time

    A page is a slice of a result set, and a slice of an unsettled order hands
    the same person to two pages while never handing over somebody else. The
    page also says what it holds rather than what was asked for, so a provider
    that advances by the count it was told lands on the end exactly.

    @unit
    Scenario: Paging through a large directory lists everybody exactly once
      Given a directory larger than one page
      When a provider walks every page
      Then each member appears exactly once

    @unit
    Scenario: The total is the whole directory, never the page
      Given a directory larger than one page
      When a provider reads any page
      Then the reported total is the whole directory

    @unit
    Scenario: A start past the end of the directory is an empty page, not a failure
      Given a directory larger than one page
      When a provider starts past the last member
      Then the page is empty and still reports the whole total

    @unit
    Scenario: A provider that advances by what it was told lands on the end exactly
      Given a directory whose size is not a multiple of the page
      When a provider advances by the count each page reported
      Then it reaches the last member and stops

  Rule: An external identifier resolves only within the connection that asserted it

    The identity provider's own identifier is unique to its own directory, so
    a lookup by it is answered from the mapping the presented token's
    connection owns. An identifier that connection has never seen narrows to
    nobody rather than widening back to the whole organization.

    @unit
    Scenario: Looking somebody up by the directory's own identifier works
      Given a token belonging to a directory connection
      When the provider filters users by externalId
      Then the listing answers with the person that connection means

    @unit
    Scenario: One connection cannot find another connection's person by identifier
      Given two directory connections in one organization
      When one filters by the other's externalId
      Then the listing answers with nobody

    @unit
    Scenario: An identifier the directory has never seen answers with nobody
      Given a token belonging to a directory connection
      When the provider filters by an externalId the connection never pushed
      Then the listing answers with nobody rather than everybody

  Rule: A group belongs to the connection that pushed it

    Two directories can be connected to one organization, and each carries its
    own "engineering". A read hides the other's group; a write acknowledges
    that the id exists and refuses the token's authority, so a provider is not
    handed a retryable not-found for a resource it may never change. A token
    that belongs to no connection keeps organization-wide reach, and so does a
    group created before connections were scoped.

    @unit
    Scenario: A group records the connection that pushed it
      Given a token belonging to a directory connection
      When the directory pushes a new group
      Then the group is stored against that connection

    @unit
    Scenario: A group renamed in the directory stays one group
      Given a group pushed with the directory's own identifier
      When the directory pushes it again under a new display name
      Then it is recognised as the same group rather than created twice

    @unit
    Scenario: Two connections each carry their own group of the same name
      Given a group named Engineering pushed by one connection
      When another connection pushes its own Engineering
      Then the second group is created against the second connection

    @unit
    Scenario: A read hides a sibling connection's group
      Given a group pushed by another connection
      When a token reads it
      Then the read answers not found

    @unit
    Scenario: A group that predates connection scoping stays visible
      Given a group with no connection recorded
      When a scoped token reads it
      Then the group is returned

    @unit
    Scenario: A legacy token keeps organization-wide reach
      Given a token belonging to no connection
      When it reads a group another connection pushed
      Then the group is returned

    @unit
    Scenario: A group made in LangWatch is out of a directory token's reach by id
      Given a group an administrator made in LangWatch
      When a directory token reads, patches or deletes it by id
      Then each answers not found and the group is unchanged

    @unit
    Scenario: A write to a sibling connection's group is refused by authority
      Given a group pushed by another connection
      When a token deletes or patches it
      Then the write is refused with scim_write_outside_connection

    @unit
    Scenario: A connection may only name people its own directory asserted
      Given a scoped token pushing a group with members
      When the push names a person
      Then the identity mapping is asked whether this connection may write them

  Rule: A summary of several directories reports the least healthy one

    An administrator reading a closed tab has the colour and the count and
    nothing else. A badge that reads green while one of two connections has
    stopped is the failure both summaries exist to catch, so the worst
    condition among the sources wins.

    @unit
    Scenario: One source that stopped is never summarised as working
      Given one directory syncing and another that has stopped
      When the overview summarises them
      Then the summary does not say everything is working

    @unit
    Scenario: A group echoes the identifier its directory sent
      Given a directory pushing a group with its own identifier
      When the group is created
      Then the answer carries that identifier back

  Rule: A provisioning token is only offered the connections that could carry it

    A token's whole write authority is the connection it is bound to, so the
    page offers the organization's connections as the module that owns them
    answers - and never one that cannot route, which authenticates perfectly
    and provisions nobody, discovered at the provider rather than here.

    @unit
    Scenario: The connections offered are the ones the identity module holds
      Given an organization with directory connections
      When the settings page asks which one a token could be minted against
      Then the connections come back with their lifecycle state

    @integration
    Scenario: Only live connections are offered when issuing a provisioning token
      Given an organization with a live connection and one that was never turned on
      When an administrator goes to issue a provisioning token
      Then only the live connection is offered to bind it to

    @integration
    Scenario: A single live connection is taken without asking
      Given exactly one connection that routes
      When a token is generated
      Then the mint names that connection

    @integration
    Scenario: Several live connections hold the mint until one is named
      Given two connections that route
      When the generate dialog opens
      Then the mint is held until one of them is chosen

    @integration
    Scenario: An organization with nothing live says so rather than offering an empty choice
      Given an organization whose only connection is still a draft
      When the generate dialog opens
      Then no token is minted and the page says a connection has to come first

    @integration
    Scenario: Two connections at the same provider are told apart by their protocol
      Given two connections that route, both named for the same identity provider
      When the generate dialog offers them
      Then each is named with the protocol identity recorded for it
      And a connection whose protocol is unrecorded is offered under its name alone

    @integration
    Scenario: A token issued against a connection since retired still names it
      Given a token issued against a connection that has been torn down
      When the provisioning tokens are read
      Then the token still names the connection it was issued against

  Rule: Every refusal answers in SCIM's own error document, byte for byte as main answered it

    An identity provider reads `status` and `detail` off RFC 7644's error resource and
    nothing else, so a refusal in any other shape reads as an outage. The route renders
    it, whichever stage refused: the directory door, the body, or the operation.

    @unit
    Scenario: A provisioning call with no bearer, or one this deployment never minted, is refused as SCIM's 401
      Given the SCIM family mounted behind the process's own error boundary
      When a provisioning route is called with no bearer, or with a bearer that names no token
      Then the answer is application/scim+json at 401 with main's error document for that case

    @unit
    Scenario: A token whose organization lost the plan is refused as SCIM's 403
      Given a valid token for an organization whose plan no longer includes directory sync
      When a provisioning route is called with it
      Then the answer is application/scim+json at 403 naming the plan the feature needs

    @unit
    Scenario: A token whose connection is being retired cannot write, and is refused as SCIM's 403
      Given a valid token issued against a connection whose teardown is pending, or which is gone
      When a provisioning route is called with it, to read or to write
      Then the answer is application/scim+json at 403 saying the token can no longer write through its connection
      And nothing is written, the token is not marked used, and the refusal is filed on the request log

    @unit
    Scenario: A token whose connection is replaced by one that has begun finalizing cannot write
      Given a valid token issued against a connection still live
      And a replacement for that connection whose migration is finalizing or finalized
      When a provisioning route is called with it
      Then the answer is application/scim+json at 403 saying the token can no longer write through its connection

    @unit
    Scenario: A body that is not JSON, or not a resource we accept, is refused as SCIM's 400
      Given the SCIM family mounted behind the process's own error boundary
      When a directory pushes a body that does not parse, or a resource missing a field
      Then the answer is application/scim+json at 400 with main's detail for that case

    @unit
    Scenario: A refusal the operation raises answers in SCIM's document at its own status
      Given an operation that refuses with a protocol refusal, or with any other handled error
      When a directory calls the route
      Then a protocol refusal is answered as its own document
      And any other handled refusal carries its code in scimType beside its message

    @unit
    Scenario: A failure nobody handled is SCIM's 500 and says nothing more
      Given an operation that fails with an unhandled error
      When a directory calls the route
      Then the answer is application/scim+json at 500 saying only that the request could not be completed

    @unit
    Scenario: A deprovisioning answers 204 with no body and no media type
      Given a member the directory deprovisions
      When the delete succeeds
      Then the answer is 204 with no body and no Content-Type

  Rule: A request is read the way main read it

    @unit
    Scenario: A repeated query parameter is read by its first value, as main read it
      Given a directory that sends a list query parameter twice
      When it reads a collection
      Then the first value is the one served, and the page is not refused

    @unit
    Scenario: A pushed resource is read as JSON whatever media type it names, as main read it
      Given a directory that pushes a JSON resource under a media type that is not JSON
      When the resource is valid
      Then it is provisioned as if the media type had named JSON

  Rule: A directory sync moves with the sign-in it came with

  @unit
  Scenario: A finished move asks scim for the directory move as a command on its own pipeline
    Given scim's directory pipeline is connected on this process
    When identity asks scim to move a connection's directory to its replacement
    Then one directory-move command is recorded on scim's pipeline, tenanted by the organization

  @unit
  Scenario: Finishing a move to the organization's own identity provider moves its directory sync across
    Given a directory sync provisioned through the replaced connection
    When scim's worker moves it to the replacement
    Then the tokens and the identities they provisioned belong to the replacement
    And the replacement's sync history starts and the previous one's ends

  @unit
  Scenario: A directory move delivered again moves nothing more
    Given a directory sync already moved to the replacement
    When the same move is delivered again
    Then nothing moves and no second history starts

  @unit
  Scenario: A directory move asked of a process without scim's directory pipeline is refused by name
    Given a process that registered no scim directory pipeline
    When identity asks scim to move a directory
    Then the request is refused naming the scim_directory pipeline

  Rule: One connection's directory sync reads as the overview does

    @unit
    Scenario: One connection's panel says where its sync stands
      Given an Enterprise organization with a directory connection
      When somebody who may see single sign-on reads that connection's panel
      Then they see the connection's sync in the same words as the overview

    @unit
    Scenario: A connection the organization does not have reads as nothing
      Given a connection that belongs to another organization
      When the organization reads that connection's panel
      Then the panel is empty, exactly as for a connection that does not exist

    @unit
    Scenario: A connection's panel is refused once the plan no longer includes directory sync
      Given an organization whose plan does not include directory sync
      When it reads one connection's panel
      Then the read is refused with enterprise_plan_required

  Rule: The published SCIM reference keeps the protocol's own types

    @unit
    Scenario: Paging and counts are published as integers
      When the SCIM API reference is generated
      Then startIndex and count are integer query parameters
      And every collection's totalResults, startIndex and itemsPerPage are integers

    @unit
    Scenario: Provisioning answers are published as application/scim+json, discovery as JSON
      When the SCIM API reference is generated
      Then every Users and Groups answer, refusals included, is application/scim+json
      And the creates publish 201 and no 200
      And the resource types and schemas answers are application/json

    @unit
    Scenario: Every SCIM document publishes its schemas as a list of URNs
      When the SCIM API reference is generated
      Then every resource and collection declares schemas as an array of strings

  Rule: Directory tokens hash as main hashed them, so no identity provider is cut off at deploy

    @unit
    Scenario: A token main minted under its keyed digest verifies
      Given a token stored as HMAC-SHA256 keyed on CREDENTIALS_SECRET, falling back to NEXTAUTH_SECRET
      When an identity provider presents it
      Then verification succeeds for the token's organization

    @unit
    Scenario: A token minted before the keyed digest still verifies
      Given a token stored as a bare SHA-256 digest
      When an identity provider presents it
      Then verification succeeds for the token's organization

    @unit
    Scenario: A presented token that names two rows authenticates nobody
      Given one row stores a token's keyed digest and another row its bare digest
      When an identity provider presents that token
      Then verification reports invalid_token

    @unit
    Scenario: An administrator may supply the token value, stored only as a keyed digest
      When an administrator mints a token with a secret of at least 32 characters
      Then the answer is that secret and the repository receives only its HMAC-SHA256 digest

    @unit
    Scenario: A supplied token shorter than 32 characters is refused
      When an administrator mints a token with a 31-character secret
      Then minting is refused with scim_token_too_short and nothing is written

    @unit
    Scenario: A supplied token some existing token already hashes to is refused
      Given a legacy token stored as the bare SHA-256 digest of a value
      When an administrator mints a token with that value
      Then minting is refused with scim_token_unavailable and nothing is written

  Rule: One connection's recent directory activity reads the sync log in words (ADR-126)

    @unit
    Scenario: Directory activity reads the sync log through the event read seat
      Given a connection whose sync log holds directory facts
      When a connection's activity is read
      Then it is read through the event read seat, for that connection's sync in the organization's tenant
      And the facts are answered newest first without the pipeline's own store

    @unit
    Scenario: Recent directory activity is served in words under sso:view
      When a reader who may see single sign-on asks for "acme-okta"'s activity
      Then the lines are answered, and no other permission is asked

    @unit
    Scenario: Recent directory activity is refused once the plan no longer includes directory sync
      Given "acme"'s plan no longer includes directory sync
      When its activity is read
      Then the read is refused with enterprise_plan_required

    @unit
    Scenario: No SCIM token is minted while an operator acts as another member
      Given an operator acting as an organization admin through impersonation
      When they mint a SCIM token for the organization
      Then the mint is refused with impersonation_cannot_mint_credential before any permission is asked

    # ADR-201 §2: a key never braids, and a SCIM token is a key, so braids:manage is not asked.
    @unit
    Scenario: An organization admin's API key may mint a SCIM token
      Given an API key bound as organization admin
      When it mints a SCIM token for the organization
      Then the permissions it is asked for leave out braids:manage, which no key holds

    # Only a key is spared braids:manage; a token a person mints carries no key ceiling.
    @unit
    Scenario: A person whose role lacks braids:manage cannot mint a SCIM token
      Given a member whose custom organization role holds every admin permission but braids:manage
      When they mint a SCIM token for the organization
      Then the mint is refused with grant_exceeds_caller_permissions naming braids:manage

    # The token records the key that minted it, and its group writes keep the key's ceiling,
    # as the organization's own group door asks the caller's.
    @unit
    Scenario: A token an API key minted cannot hand braids:manage on through a group
      Given a SCIM token an organization admin's API key minted
      And a directory group whose bindings confer braids:manage, such as ADMIN at the organization
      When the token adds a person to that group by PATCH or PUT
      Then the write is refused with grant_exceeds_caller_permissions naming braids:manage
      And no membership is written

    @unit
    Scenario: A token an API key minted still fills a group that does not braid
      Given a SCIM token an organization admin's API key minted
      And a directory group mapped to MEMBER at the organization
      When the token adds a person to that group
      Then the person is added

    @unit
    Scenario: A token an API key minted never re-adds someone removed while its write was in flight
      Given a SCIM token an organization admin's API key minted
      And a directory group mapped to ADMIN at the organization that already holds a person
      When the token restates that person by PATCH or PUT
      And another push removes them before the write lands
      Then no membership is written for them

    @unit
    Scenario: An ended group binding does not count against a key-minted token's ceiling
      Given a SCIM token an organization admin's API key minted
      And a directory group whose only ADMIN binding has ended
      When the token adds a person to that group by PATCH or PUT
      Then the person is added

    @unit
    Scenario: A token whose row is gone mid-request writes no group membership
      Given a SCIM token that is revoked after it was verified for a group write
      When the write asks who minted the token
      Then the write is refused with a SCIM 401 and no membership is written

    @unit
    Scenario: A token a person minted still adds members to a group mapped to ADMIN
      Given a SCIM token an organization admin minted while signed in
      And a directory group mapped to ADMIN at the organization
      When the token adds a person to that group
      Then the person is added

  Rule: A directory grant's id is a role-binding KSUID, never a per-process counter

    @unit
    Scenario: Two grants minted in the same millisecond get distinct role-binding ids
      Given the clock does not move between two directory pushes
      When each push attaches a grant the projection does not hold
      Then each grant carries its own rolebinding KSUID, so neither is skipped as a duplicate
