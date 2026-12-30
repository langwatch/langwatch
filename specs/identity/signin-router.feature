Feature: The identifier-first sign-in router - one auth screen, routed by data
  As a person signing in to LangWatch
  I need my email to route me to the right identity provider or method set
  So that every sign-in method works through one door and credential failures
  never reveal whether the address or secret was wrong

  # D03 (ADR-117). The router is a pure decision engine over Postgres reads;
  # user-level resolution (any verified email, OAuth subject) is the
  # ADR-116 storage adapter's job. The router consumes the account method
  # answer through its lookup port; it does not read identity storage itself.
  #
  #   input                        decision                  reason code
  #   (self-hosted, 1 ACTIVE  →    redirect to the IdP       sole_active_connection
  #    connection, no email)
  #   (?local=1)              →    local method picker       break_glass
  #   email → normalize       →    domain in ACTIVE conn?
  #     yes                   →    redirect to the IdP       domain_routed
  #     no, sole federated    →    redirect to the IdP       account_methods
  #     no, known account     →    account's method picker   account_methods
  #     no, unknown account   →    continue to sign-up       identifier_unknown
  #     lookup not wired      →    default method picker     no_domain_match
  #
  # The decision carries a reason code; the same codes drive the screens'
  # deny/guidance states (D13) and the ops surface's routing view (D05).
  # Domain lookup reads ssoDomain strings until D04's SsoConnection
  # projection takes over behind SSOCONN_ROUTING. The whole deliverable
  # ships with D13: the router decides, and the screens render what it decided.

  Background:
    Given an installation with the identifier-first router

  # ── Routing decisions ──────────────────────────────────────────────────

  @unit
  Scenario: An email on an SSO domain routes to that connection's provider
    Given "acme.com" belongs to an ACTIVE SSO connection
    When "Sam.J+news@Acme.com" is submitted to the router
    Then the decision is a redirect to that connection's identity provider
    And the value was normalized exactly as attach-time normalization does
    And the decision carries the reason code "domain_routed"

  @unit @regression
  Scenario: Sign-up never reveals account existence on an SSO domain
    Given "acme.com" is managed by an active or suspended SSO connection
    When a signed-out visitor requests a sign-up verification link
    Then registered, unconfirmed and unknown emails receive the same refusal "auth_direct_registration_unavailable"
    And the response directs the visitor to their organization's sign-in method
    And no account-existence lookup or verification email is sent

  @unit @regression
  Scenario: Sign-up never reveals account existence when managed SSO cannot route
    Given "acme.com" is managed by an active SSO connection
    And that connection is unlicensed or its provider is not configured
    When a signed-out visitor requests a sign-up verification link
    Then registered, unconfirmed and unknown emails receive the same refusal "auth_direct_registration_unavailable"
    And no account-existence lookup or verification email is sent

  # Revised after free accounts were made in bulk (ADR-117, revision 2026-12-04): the sign-up
  # door answers an address that has an account exactly as it answers a new one. The person
  # learns it from their inbox, which only the address's holder reads.
  @unit
  Scenario: Sign-up answers a confirmed account the way it answers a new address
    Given "home.net" is not managed by an SSO connection
    And "sam@home.net" already has a confirmed account
    When a signed-out visitor requests a sign-up verification link for "sam@home.net"
    Then the response is the same "sent" answer a new address gets
    And no verification link is sent and no sign-up token is written
    And "sam@home.net" is mailed that it already has an account, with a sign-in link and a reset-password link

  @unit
  Scenario: Sign-up asks the sign-up policy of a confirmed account as of a new address
    Given "sam@mailinator.com" already has a confirmed account
    And the installation refuses disposable email addresses
    When a signed-out visitor requests a sign-up verification link for "sam@mailinator.com"
    Then the response is the disposable-address refusal a new address on that domain gets
    And nothing is mailed

  @unit
  Scenario: A confirmed account's notice spends the same hourly budget as a link
    Given "sam@home.net" already has a confirmed account
    And that address has spent its hourly budget of sign-up mail
    When a signed-out visitor requests a sign-up verification link for "sam@home.net"
    Then the request is refused with how long to wait
    And nothing is mailed

  # No mail can carry the answer here, and the person still needs to know where to go.
  @unit
  Scenario: Sign-up on an installation that cannot send email still names a registered address
    Given the installation cannot send email
    And "sam@home.net" already has a confirmed account
    When a signed-out visitor requests a sign-up verification link for "sam@home.net"
    Then the response is "email_already_registered"
    And nothing is mailed

  # Outside SSO-managed domains, replaced by the four scenarios below (ADR-117, revision
  # 2026-08-25). The router used to answer a known address and an unknown one
  # identically, by construction. It no longer does, and the argument is in
  # the ADR: the sign-up door already answers "does this address have an
  # account" to anybody who asks, so the router's silence bought nothing an
  # attacker could not get next door — and it cost every real customer a
  # password box in front of a passkey-only account, or in front of no
  # account at all. What survives is named below: one credential refusal, one
  # rate limit, and no secret ever read. The sign-up door stopped answering that
  # question on 2026-12-04; the router still does, so its rate limit (counted per
  # IPv4 address and per IPv6 /64) is what keeps enumeration slow.

  @unit
  Scenario: A router that was never asked about accounts answers as it always did
    Given "home.net" belongs to no ACTIVE connection
    And this deployment never wired the account lookup
    When "sam@home.net" is submitted to the router
    Then the decision is the instance's default method set
    And the decision carries the reason code "no_domain_match"

  @unit
  Scenario: An address with no account carries on as a sign-up
    Given "home.net" belongs to no ACTIVE connection
    And no account holds "nobody@home.net"
    When "nobody@home.net" is submitted to the router
    Then the decision routes to sign-up with the reason code "identifier_unknown"
    And the decision offers no method at all
    And the routing log records the domain and never the address

  @unit
  Scenario: An account the sign-up form just made is not mistaken for no account
    Given "home.net" belongs to no ACTIVE connection
    And somebody registers "new@home.net" through the sign-up form
    When "new@home.net" is submitted to the router
    Then the decision offers the password
    And the decision never routes to sign-up with the reason code "identifier_unknown"

  @unit
  Scenario: An unlatched legacy account with a password offers password sign-in
    Given "home.net" belongs to no ACTIVE connection
    And the legacy account for "sam@home.net" has not completed identifier backfill and holds a password
    When "sam@home.net" is submitted to the router
    Then the decision offers the password with the reason code "account_methods"
    And the decision never routes to sign-up

  @unit
  Scenario: A migrated account is answered from the projection alone
    Given an account whose identifier backfill has finalized
    And legacy rows still carry a method the migration moved
    When that address is submitted to the router
    Then the legacy rows are not read
    And the decision offers only what the projection holds

  @unit
  Scenario: The methods offered are the ones that account holds
    Given "home.net" belongs to no ACTIVE connection
    And the account for "sam@home.net" holds a passkey and no password
    When "sam@home.net" is submitted to the router
    Then the decision offers the passkey and not the password
    And the methods are ordered strongest first
    And a method this deployment does not offer is never offered

  # Nearly every cloud account today holds exactly the legacy identity
  # provider, so without this the address step answered with a picker whose
  # one button restated the question. A sole passkey or password never
  # redirects: the passkey's ceremony and the password's form are the screen's
  # to draw, and both need the person still on it.
  @unit
  Scenario: An account whose only method is federated redirects straight to it
    Given "home.net" belongs to no ACTIVE connection
    And the account for "sam@home.net" holds one federated method and nothing else
    When "sam@home.net" is submitted to the router
    Then the decision is a redirect to that method's identity provider
    And the decision carries the reason code "account_methods"
    And an account also holding a second method still gets the picker
    And a method belonging to an organization's connection keeps the picker, whose route can see the connection's state

  @unit
  Scenario: A connected domain routes before the account is consulted
    Given "acme.com" belongs to a connection in state ACTIVE
    And no account holds "newhire@acme.com"
    When "newhire@acme.com" is submitted to the router
    Then the decision redirects to that connection's identity provider
    And the account is never looked up

  @unit
  Scenario: An account whose every method was turned off still gets a way in
    Given "home.net" belongs to no ACTIVE connection
    And the account for "sam@home.net" holds only a method this deployment stopped offering
    When "sam@home.net" is submitted to the router
    Then the decision is the instance's default method set
    And the decision is not a sign-up

  # The half of the no-oracle that is NOT retired, and the reason the retirement
  # is safe. Knowing an account exists is now cheap; knowing which half of a
  # submitted pair was wrong is what turns credential stuffing from guessing
  # pairs into guessing one field at a time, and that is still never told.
  @unit
  Scenario: A refused credential still refuses in one way
    Given an account holds "sam@home.net"
    When a wrong password for it and a password for an address nobody holds are submitted
    Then both are refused with the code "identity_sign_in_refused"
    And neither refusal says which half was wrong

  @unit
  Scenario: A suspended connection stops routing its domain
    Given "acme.com" belongs to a connection in state SUSPENDED
    When "sam@acme.com" is submitted to the router
    Then the decision is the method picker, not a redirect
    And the decision carries a reason code the guidance screens can name

  @unit
  Scenario: Every routing decision is logged with its reason
    When any email is submitted to the router
    Then the decision and its reason code are logged
    And the log carries the domain, never the local part of the address

  # THE BUDGETS ARE THE DEFENCE, since the retirement above means any single
  # answer tells the asker something. Two of them, because walking a user base
  # and hounding one address are different shapes of the same abuse: the
  # per-caller budget is what turns enumeration into months of work, and the
  # per-address budget is what stops one address being probed from everywhere
  # at once. Neither number is generous to a script and neither is reachable
  # by a person signing in.
  @unit
  Scenario: Asking about address after address from one place is eventually refused
    Given a visitor asking the sign-in router about a different address every time
    When that visitor's budget for the hour is spent
    Then the next question is refused and says how long to wait
    And the router is never asked to decide it

  # Gap: auth meters only the caller (auth.route:<caller>, 200/h); no per-address budget exists, and main had none.
  @unit @unimplemented
  Scenario: One address probed from many places is eventually refused
    Given the same address is asked about from a new client each time
    When that address's budget for the hour is spent
    Then the next question about it is refused and says how long to wait
    And a question about another address from that same client is still answered

  @unit
  Scenario: Auth throttles distinguish callers behind a trusted ingress
    Given two callers reach the auth screen through the same configured trusted proxy
    When each caller asks the sign-in router where an address should go
    Then each caller spends a separate per-client budget
    And a forwarding header received from an untrusted peer is ignored

  @unit
  Scenario: A caller on the public internet cannot choose its own throttle bucket
    Given no trusted proxy is configured
    And the caller reaches the app directly from a public address
    When the caller sends a forwarding header naming a different address
    Then the forwarding header is ignored
    And the budget is spent against the address the caller connected from

  @unit
  Scenario: An in-cluster ingress declared as a trusted proxy does not collapse every visitor into one bucket
    Given the ingress's private range is configured as a trusted proxy
    And the app is reached through that ingress
    When two visitors ask the sign-in router where an address should go
    Then the ingress is read as the deployment's own hop
    And each visitor spends a separate per-client budget

  @unit
  Scenario: Better Auth counts the same caller the platform counts
    Given a request reaches an endpoint Better Auth throttles for itself
    When the caller has been resolved from the connection
    Then Better Auth is handed that caller as the canonical forwarding header
    And no header written by the caller reaches its throttle

  # ── Self-hosted priority ───────────────────────────────────────────────

  @unit
  Scenario: A sole ACTIVE connection is selected before any email is asked
    Given a self-hosted installation with exactly one ACTIVE connection
    When the sign-in page is requested
    Then the decision selects that identity provider for sign-in
    And the decision carries the reason code "sole_active_connection"

  @unit
  Scenario: A self-serve connection that went live is the sole connection
    Given a self-hosted installation whose only connection is a self-serve one that went live
    When the sign-in page is requested
    Then the decision redirects to that connection's own provider
    And the decision carries the reason code "sole_active_connection"

  @unit
  Scenario: The break-glass path always reaches a local sign-in
    Given a self-hosted installation with exactly one ACTIVE connection
    When the sign-in page is requested with the break-glass parameter
    Then the decision is the local method set and no redirect happens
    And the break-glass sign-in is audited and rate-limited

  @unit
  Scenario: The provider env becomes the default method set
    Given a self-hosted installation configured with a single OAuth provider
    When the sign-in page is requested
    Then the configured provider is the offered method, exactly as before
    And a second method can be added without ending the first

  @unit
  Scenario: The provider setting answers to its modern name
    Given a deployment setting AUTH_PROVIDER
    Then the configured provider applies exactly as the legacy name configured it
    And a deployment still setting only NEXTAUTH_PROVIDER keeps working and is warned once that the name is deprecated
    And when both are set the modern name wins

  # ── Which social providers the door offers ─────────────────────────────
  #
  # A social button is an offer to dial a provider. An offer the deployment
  # cannot honour is worse than no offer at all: the person presses Google,
  # and the platform answers that it has never heard of Google. So the set the
  # door offers is derived from the set the platform MOUNTED, and from nothing
  # else — not from a hardcoded cloud list, and not from whether this happens
  # to be a development build.

  @unit
  Scenario: Every social provider this deployment mounted is offered by name
    Given a self-hosted installation that mounted a social identity provider
    When the sign-in page is requested
    Then that provider is one of the offered methods, under its own name
    And it is offered exactly once, however many ways it was named

  @unit
  Scenario: A social provider this deployment never mounted is never offered
    Given a social provider's credentials are incomplete, so better-auth never mounted it
    When the sign-in page is requested
    Then that provider is not one of the offered methods

  # Retiring the NextAuth-era "exactly one provider" rule is what lets the
  # native providers mount beside the Auth0 broker during its migration
  # (D09). Setting a client id and secret is the mounting decision; the
  # provider env keeps selecting the generic-OAuth branch and leading the
  # rail, and a provider env naming something unmountable still lands in
  # email mode even while another provider's credentials are present.
  @unit
  Scenario: Social providers mount on their credentials, not on the provider env
    Given credentials are present for two social identity providers
    And the provider env names only one of them
    When the sign-in page is requested
    Then both providers are among the offered methods
    And a provider whose credentials are absent is still never offered
    And a deployment that chose email mode mounts and offers no social provider, whatever credentials linger
    And a provider env naming something unmountable still lands in email mode with the password offered

  # ── Auth0 serves only legacy SSO organizations on cloud ────────────────
  # On cloud the rail never draws the Auth0 broker or its social buttons; legacy
  # SSO organizations reach it by typing their address. Self-hosted keeps it.

  @unit
  Scenario: Cloud never offers the Auth0 broker on the sign-in screen
    Given a SaaS deployment whose provider is the Auth0 broker
    And credentials are present for the native Google and GitHub providers
    When the sign-in page is requested
    Then the native Google and GitHub methods and the password are offered
    And neither the broker nor a branded button for one of its connections is offered
    And with no native social provider set up only the password is offered

  @unit
  Scenario: An organization still on legacy Auth0 SSO is routed to the broker by its domain
    Given a SaaS deployment whose provider is the Auth0 broker and that issues its own passwords
    And "acme.com" belongs to an organization still on legacy Auth0 SSO
    When "sam@acme.com" is submitted to the router
    Then the decision redirects to the broker for that organization's connection

  @unit
  Scenario: A deployment whose door is its named provider keeps offering it
    Given a deployment whose provider is the Auth0 broker
    When the sign-in page is requested on a self-hosted install
    Then the broker is offered ahead of the native social methods
    And a SaaS deployment never offers the broker, whatever its password setting
    And a SaaS deployment that issues no passwords of its own and has no native social provider offers no password
    And no branded button for one of the broker's connections is offered anywhere

  # What of the ask survives on every deployment: the address was already
  # typed once, on our screen, and typing it again on the provider's is the
  # provider's screen failing to be told.
  @unit
  Scenario: The address typed on our screen rides along to the identity provider
    Given an address that routes to a federated method
    When the hand-off to the provider is dialed
    Then the address is sent as the sign-in hint so the provider's screen arrives prefilled

  # ── A deployment that issues its own passwords (D09) ───────────────────
  #
  # The rule this relaxes came from NextAuth: a deployment offered EITHER a
  # provider OR passwords, never both, so nobody could sidestep the configured
  # identity provider. On a deployment brokering through Auth0 that sentence
  # is already untrue — the broker's own screen offers a password box and a
  # sign-up link — so the door exists and is merely hosted elsewhere. Turning
  # this on moves it here, which is what stops every new password account
  # being minted inside the tenant we are leaving.
  #
  # Off by default, and email mode never asks: a deployment with no provider
  # issues its own passwords by definition.

  @unit
  Scenario: A deployment that issues its own passwords offers one beside its provider
    Given a deployment whose provider is configured and licensed
    And that deployment issues its own passwords
    When the sign-in page is requested
    Then the password is offered alongside the federated methods
    And the federated methods still lead the rail
    And a deployment that does not issue its own passwords offers no password beside them

  # The gate that would otherwise refuse the very form the door just drew.
  @unit
  Scenario: The credential routes answer on a deployment that offers a password
    Given a deployment whose offered methods include a password and a federated method
    When a credential sign-in is attempted
    Then the request is not refused as provider-managed
    And a deployment offering only federated methods still refuses it

  # The switch has to reach the enrolment half too, or the door offers a
  # password that nothing will create.
  @unit
  Scenario: Sign-up offers a password where the deployment issues its own
    Given a deployment that federates and issues its own passwords
    When an unknown address reaches the sign-up decision
    Then a password is among the ways it may enroll
    And an address whose domain routes to a connection is still handed to that provider

  # The deployment saying "a password is offered here" and a company saying
  # "my people sign in through us" are different claims, and the second wins.
  # An organization mandating a connection gets session lifetime, conditional
  # access and revocation from its own provider, and a local password beside
  # that connection answers none of them — so the widening is refused for
  # exactly those addresses, at the boundary as well as on the screen.
  @unit
  Scenario: An organization's own connection still refuses a local password
    Given a deployment that federates and issues its own passwords
    And an address its organization routes through its own identity provider
    When a credential sign-in or a password reset is attempted for that address
    Then the request is refused as provider-managed
    And an ordinary address on the same deployment is let through
    And setting a first password for that address is refused as well

  # ── The license gate rides along (ADR-027, mechanism amended) ──────────

  @unit
  Scenario: A never-licensed installation offers no federated method
    Given a self-hosted installation whose license gate denies
    When the sign-in page is requested
    Then no SSO method appears in any routing decision
    And the email and password method set is offered
    And a direct request to an SSO callback path is still refused

  # ADR-027 Decision 2 scopes the gate to every non-email provider by name —
  # google, github, gitlab, azure-ad, okta, auth0 — because login federation
  # is the paid feature. A social provider is not a lesser class of federation
  # that slips past it.
  @unit
  Scenario: A never-licensed installation offers no social provider either
    Given a self-hosted installation whose license gate denies
    And a social identity provider is mounted
    When the sign-in page is requested
    Then that provider is not one of the offered methods

  @unit
  Scenario: The license gate re-reads a deny after a minute
    Given the license gate denied federation
    When another replica stores a license
    Then routing decisions do not change for up to one minute
    And then federation is offered without a restart

  @unit
  Scenario: A licence store that does not answer denies federation within the gate's timeout
    Given a self-hosted installation whose licence store does not answer
    When the sign-in page is routed
    Then federation is denied once the gate's timeout passes, and the failed scan is logged
    And the scan still in flight answers the next request once the store recovers

  # ── Callback linking ───────────────────────────────────────────────────

  @unit
  Scenario: A known provider subject signs straight in
    Given a user whose identifier matches the callback's connection and subject
    When the SSO callback completes
    Then the user is signed in
    And no link is created and no event is emitted

  @unit
  Scenario: An unambiguous verified match is auto-linked with an audit trail
    Given a callback asserting a verified email that exactly one user holds as a VERIFIED identifier
    And that user's identifiers raise no ambiguity
    When the SSO callback completes
    Then the identifier is attached through the pipeline and the user signs in
    And before and after audit events record the link

  @unit
  Scenario: An unverified orphan is never auto-linked
    Given a user row holding the callback's email without any verification evidence
    When the SSO callback completes
    Then no link is created
    And a link proposal is recorded for an admin to confirm
    And the sign-in is refused with guidance

  @unit
  Scenario: An ambiguous match becomes a proposal, not a guess
    Given the callback's verified email is held by more than one user
    When the SSO callback completes
    Then a LinkProposed event is recorded and the sign-in is refused with guidance
    And confirming the proposal later attaches the identifier and admits the user

  @unit @unimplemented
  Scenario: A match holding identifiers the organization cannot vouch for becomes a proposal
    Given the callback's verified email matches a user with identifiers the organization cannot vouch for
    When the SSO callback completes
    Then a LinkProposed event is recorded and the sign-in is refused with guidance

  # WHERE THE RULE ABOVE ACTUALLY RUNS.
  #
  # The callback scenarios above run in the SSO user resolution the identity
  # library asks before it links or creates anybody. A method added to an
  # account that already signs in is judged later, when the library is about to
  # attach it, and these two scenarios bind that moment.
  #
  # It judges an addition to an account that already signs in some way. A
  # person with no sign-in method yet is covered by
  # specs/auth/sso-orphan-user-linking.feature, which binds the same question
  # against a real callback.

  @unit
  Scenario: The evidence rule also guards a method added to an established account
    Given somebody who already signs in one way
    And a second method whose identity provider says the address is not verified
    When that method would be attached to their account
    Then the attachment is refused and nothing is attached
    And a link proposal is recorded for an admin to confirm

  @unit
  Scenario: An identity provider that asserts nothing refuses nothing
    Given a second method whose identity provider makes no claim about the address
    When that method would be attached to an established account
    Then it is attached exactly as it was before this rule existed

  @unit
  Scenario: No match provisions just-in-time only where the connection allows
    Given a callback subject and email matching no user
    When the SSO callback completes on a connection that allows JIT
    Then a user is provisioned and signed in
    But on a connection that forbids JIT the sign-in is refused
    And the refusal carries the reason code "identity_jit_disabled"

  @integration @unimplemented
  Scenario: The pending SSO setup flag is reconciled once and retired
    Given users carrying the legacy pending-SSO-setup flag
    When the reconciliation runs
    Then each user's state is re-derived from their identifier data
    And the column is dropped once nothing reads it

  @unit
  Scenario: The installed router sends an address nobody holds to sign-up
    Given an email-mode deployment with the identity module installed through the process chain
    When "nobody@home.net" is submitted through IdentityApi.routeSignIn
    Then the decision routes to sign-up with the reason code "identifier_unknown"
    And the decision offers no method at all

  @unit
  Scenario: The served page names the identifier-first screens as the sign-in front door
    Given any deployment, whatever its environment says
    When the auth module projects its browser config
    Then the browser is told the identifier-first screens are the front door
