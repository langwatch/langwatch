Feature: The first-party sign-in and sign-up screens - the auth screen is ours
  As a person arriving at LangWatch signed out
  I need every screen I can touch to be first-party, honest about failures,
  and to offer joining my team before creating a workspace
  So that no journey depends on Auth0-hosted pages and no organization is
  minted that nobody meant to create

  # D13 (ADR-117). The screens render the router's decisions and never
  # contain routing logic: every screen state is keyed by a routing reason
  # code, the same vocabulary the ops surface reads. These ARE the screens:
  # there is no other sign-in page and no setting that reaches one.
  #
  #   /auth/signin            email step → routed outcome (picker | redirect)
  #   /auth/signin?local=1    self-hosted break-glass local login
  #   /auth/signup            email → verification → method → join-before-create
  #   /auth/reset[/<token>]   password reset request + completion
  #   /auth/verify/<token>    verification states (sent · verified · expired)
  #   /invite/<code>          invitation acceptance (logic from D11)
  #   /auth/join              join-before-create interstitial (content from D12)
  #
  # Unified email-first funnel: logging in and signing up are ONE flow. After
  # domain routing, the router now distinguishes an unknown address from an
  # account and returns only the methods that account holds. An unknown address
  # continues to account creation; a known one gets its real ways in. The
  # credential boundary remains non-enumerating: a wrong password and a
  # password for an unknown address still receive the same refusal.
  #
  # Anchors that keep holding on the new screens:
  # specs/auth/sign-in-failure-messages.feature (failures say why),
  # specs/auth/signup-does-not-strand-an-account.feature (half-created
  # accounts stay reachable; sign-up may say an email is registered - the
  # no-oracle invariant is scoped to sign-in and reset, epic Q12).

  Background:
    Given the identifier-first router and screens

  # ── Sign-in ────────────────────────────────────────────────────────────

  @integration
  Scenario: The email step renders the routed outcome
    When I enter my email on the sign-in screen
    Then a domain-routed decision sends me to my identity provider
    And a method-picker decision shows the methods it named
    But an unknown-account decision continues to account creation

  @integration
  Scenario: An address routed to an identity provider is dialled on the router's first answer
    When I enter an address the router sends to my organization's identity provider
    Then the provider sign-in starts once, from that answer
    And the router is not asked again on the way

  @integration
  Scenario: Leaving for the company sign-in says what to do if it refuses
    When I enter an address the router sends to my organization's identity provider
    Then the screen says at once that it is continuing to my company's sign-in
    And it says to ask my IT team to assign me the LangWatch app if that sign-in says I have no access
    And it names no organization and no administrator

  @integration
  Scenario: A refused hand-off to the identity provider says so instead of waiting
    When I enter an address the router sends to my organization's identity provider
    And starting the provider sign-in is refused or fails on the network
    Then the waiting state stops
    And the screen tells me the organization's sign-in could not start

  @integration
  Scenario: Retrying the hand-off clears the refusal
    Given starting my organization's sign-in was refused
    When I try again from the button
    Then the refusal is cleared while the new attempt runs

  @integration
  Scenario: A signed-in visitor on the sign-in page is sent where they were going
    Given I already hold a session
    When I land on the sign-in screen, with or without a return address
    Then I am sent to the return address, or home when there is none
    And the router is not asked

  # Account-aware routing may name that an address is unknown; it must not turn
  # a credential refusal into an oracle for which half of a submitted pair was
  # wrong. Bound in `betterAuthErrorSweep.unit.test.ts`.
  @unit
  Scenario: The credential error boundary preserves one non-enumerating refusal
    Given BetterAuth rejects a credential as an invalid email-or-password pair
    When the auth boundary translates that rejection
    Then it returns the registered identity sign-in refusal
    And the refusal identifies neither the address nor password as wrong

  @integration
  Scenario: A deny decision explains itself in words from the registry
    When my sign-in is refused with a routing reason code
    Then the screen shows the customer copy registered for that code
    And the screen never shows the code itself or an internal error

  # The no-loop and IdP-sign-out recovery guarantees stay owned by
  # specs/auth/sso-wrong-provider-recovery.feature; this screen renders them.
  @integration
  Scenario: Wrong-method guidance points at the method my account holds
    Given my account belongs to my organization's SSO provider
    When I try to sign in with a different method for the same email
    Then the screen names my organization's sign-in method as the way in

  # A pending conditional-mediation request is supposed to be invisible, but a
  # third-party passkey provider (1Password) answers it with its own unlock
  # sheet the moment it starts. Opening the page must therefore not start one:
  # somebody who came to read the page owes it no ceremony. And the page
  # focusing the field ITSELF is not the person reaching for it — the offer
  # waits for a click or a keystroke.
  @integration
  Scenario: The passkey offer waits until I reach for the address field
    Given this deployment offers passkeys
    When the sign-in screen opens
    And the entrance focuses the address field for me
    Then no passkey request has started
    When I click into the field or start typing my address
    Then the passkey offer starts, once, and never again for this visit

  # Focus has not moved yet when a pointer goes down, so it still names what
  # somebody is clicking AWAY from, which on a screen that autofocuses the
  # address field is the address field. Reading focus there armed the offer
  # from a click on any control on the card, "Continue" included — and
  # Continue runs a passkey ceremony of its own. Two ceremonies share one
  # server-side challenge: the second overwrites the first, and both
  # assertions are then turned down, so a passkey that was fine reads as one
  # the account does not hold.
  @integration
  Scenario: Clicking a button on the card is not reaching for the address field
    Given this deployment offers passkeys
    And the entrance focuses the address field for me
    When I click a button on the card without touching the field
    Then no passkey request has started

  # Browsers say nothing about whether a passkey exists for this site, and
  # asking the server by address would say which accounts exist. So the button
  # follows a flag this browser keeps once a passkey worked or was made here;
  # the address field's own autofill still finds one on a new device.
  @integration
  Scenario: The passkey button waits until this browser has used a passkey
    Given this deployment offers passkeys
    And this browser has never used or made a passkey
    When the sign-in screen or an invitation opens
    Then "Continue with a passkey" is not offered

  @integration
  Scenario: A browser that has used a passkey is offered the passkey button
    Given this deployment offers passkeys
    And this browser has signed in with or made a passkey before
    When the sign-in screen or an invitation opens
    Then "Continue with a passkey" is offered

  @integration
  Scenario: A passkey that works here is remembered without naming anybody
    Given this deployment offers passkeys
    When I sign in with or create a passkey in this browser
    Then this browser remembers that it has a passkey
    And what it keeps holds no address and no account id

  # ── The device is being asked, and the card says so ────────────────────
  #
  # A WebAuthn ceremony hands the screen to the browser and the operating
  # system, and it can take a while: the prompt may want a fingerprint, a
  # security key that is still in a pocket, or a phone across the room. A
  # spinner on the button says none of that. It says "we are working", which
  # is false — we are not, the device is — and it leaves the person staring at
  # a rail of other methods wondering whether to click one.
  #
  # So the card MORPHS, the way it morphs between the address step and the
  # method step: one dedicated state that names what is being waited on,
  # admits whose prompt it is, and keeps both ways out visible.

  @integration
  Scenario: A ceremony in flight becomes a state of the card, not a spinner on a button
    Given this deployment offers passkeys
    When I ask to sign in with a passkey
    Then the card shows a waiting state titled for using my passkey
    And the methods I did not choose are not left sitting under a spinner

  @integration
  Scenario: The waiting state admits the prompt is not ours
    When the card is waiting for my device
    Then it says the prompt belongs to my browser or operating system
    And it says the prompt may appear on another device
    And it never claims LangWatch is doing anything

  @integration
  Scenario: Both ways out are on the waiting state
    When the card is waiting for my device
    Then I can cancel
    And I can ask for a different way in
    And cancelling returns me to the methods with nothing reported as failed

  @integration
  Scenario: A device that never answers is told the truth
    Given the card has been waiting for my device longer than a ceremony takes
    Then it says we did not hear back from the device
    And it offers to try again and to use another method
    And it does not call this a failure of mine

  # The conditional request is an OFFER nobody started (ADR-120), so it owes
  # nobody a progress report — and a panel appearing over a page somebody came
  # to read is exactly the ambush the gesture rule already exists to stop.
  @unit
  Scenario: The passkey offered from the address field never draws a waiting state
    Given a passkey is being offered from the address field itself
    Then no waiting state is drawn for it
    And nothing about the card changes while it waits

  # Where that silence ENDS. Owing nothing to an offer nobody started is right
  # until somebody picks a credential — from that moment they have started
  # something and are waiting for a door to open, and a refusal they never see
  # is indistinguishable from a dead control. Reported from a live stack: a
  # passkey the server no longer held was refused exactly as it should be, and
  # the screen said nothing at all.
  #
  # Saying SOMETHING is not enough, which is the second half of this and the
  # half that regressed: the ceremony's failures arrive from the browser in a
  # shape our error vocabulary cannot read, so passed along as they are they
  # resolve to the generic "Something went wrong. We've been notified." That
  # line is for failures nobody anticipated. These two were anticipated and
  # have had registered copy all along, and an apology in their place tells
  # the reader we broke rather than that their passkey did not match.
  @integration
  Scenario: A passkey I picked that cannot be used says so
    Given a passkey is being offered from the address field itself
    When I pick one and it cannot be used
    Then the card says so in the same place its other passkey refusals appear
    And it names which of the two passkey problems it was
    And it does not apologize for a fault of ours
    And I am not sent anywhere

  # A decline is not a failure, and the browser reports it the same way it
  # reports "nothing matched" — so neither may reach the reader.
  @integration
  Scenario: Dismissing the passkey sheet is not a failure
    Given a passkey is being offered from the address field itself
    When I dismiss the sheet instead of picking one
    Then nothing is said about it

  # The client resolves a failure in this browser with the same 400 a refusal
  # carries; only its code tells the two apart.
  @integration
  Scenario: A browser with no passkey never hears that a passkey failed
    Given a passkey is being offered from the address field itself
    And this browser holds no passkey, or cannot finish the request
    When the request ends without any credential reaching the server
    Then nothing is said about a passkey I never chose

  # The opposite of the castle's rule, and worth stating so nobody reads one
  # for the other: the snake is pinned ABSENT under reduced motion, and this
  # glyph is pinned PRESENT and STILL.
  @integration
  Scenario: The waiting glyph stops breathing when less motion is asked for
    Given less motion has been asked for
    When the card is waiting for my device
    Then the glyph is on screen and does not move
    And every word of the waiting state is still there

  # Stillness includes the cost of asking. Machines that render without a
  # GPU take whole seconds to answer "could you run a shader?", and a door
  # asked to hold still was stalling on that very question on every visit.
  @integration
  Scenario: A door asked to hold still never warms up a graphics engine
    Given less motion has been asked for
    When I arrive at the sign-in screen
    Then the ground is the still colour field
    And no graphics engine is started to draw it

  # The waiting card is one sentence with nothing to operate, and the glass
  # treatment that flatters a column of fields left the sentence washed
  # against the ground it was asking somebody to leave.
  @integration
  Scenario: The email-sent card stands on a solid floor
    Given I asked for a confirmation link
    When the check-your-email card is shown
    Then the card is drawn on the solid surface, not the glass

  # "Check your email" can also open the door — for the mailboxes everyone
  # recognizes. A company's own domain gets no guess: guessing wrong sends a
  # person to a login page for a mailbox they do not have.
  @integration
  Scenario: A common mailbox gets a door straight to it
    Given I asked for a confirmation link at a gmail.com address
    When the check-your-email card is shown
    Then it offers "Go to inbox"
    And the offer opens that provider's inbox in a new tab

  @integration
  Scenario: A company domain gets no inbox guess
    Given I asked for a confirmation link at an address on my company's own domain
    When the check-your-email card is shown
    Then no inbox door is offered

  # The door wears the mailbox's own mark. Somebody scanning this card is
  # looking for the thing they recognize, and that is the logo rather than the
  # word beside it — the same argument the method rail's brand marks already
  # make. A provider we hold no mark for still gets its door, wearing a plain
  # envelope: drawing the wrong company's logo would be worse than drawing
  # none.
  @integration
  Scenario: A recognized mailbox wears its own mark
    Given I asked for a confirmation link at a gmail.com address
    When the check-your-email card is shown
    Then the inbox door carries that provider's mark

  @integration
  Scenario: A mailbox we hold no mark for still opens, under a plain envelope
    Given I asked for a confirmation link at an aol.com address
    When the check-your-email card is shown
    Then the inbox door carries a plain envelope

  # ── Sign-up ────────────────────────────────────────────────────────────

  # The address is confirmed before the screen asks for a credential
  # (ADR-117 §6).
  #
  #   address -> link sent -> proof returned -> password or passkey -> in
  #
  # The link yields a single-use proof. Account creation consumes it together
  # with the chosen credential, so naming somebody else's address can never
  # reach a password or passkey registration ceremony for that address.
  @integration
  Scenario: Sign-up proves the address before asking for a credential
    When I start sign-up with my work email
    Then a confirmation link is sent to that address
    And no password or passkey control is shown yet
    When I open the link
    Then the screen confirms the address
    And offers a password or a new passkey as the ways to create my account

  # Bug-bash finding: sign-up asks for no name (onboarding does, where the
  # question is worth a field — see `displayName.ts`'s own comment), so
  # every account this door creates starts out exactly the shape that bug
  # was: the header menu once interpolated the gap straight into its
  # copy and read "null (sam@acme.com)".
  @e2e
  Scenario: An account with no display name is called by its email, never null
    Given I signed up and set no name
    When I open the account menu
    Then I am called by my email address
    And the word "null" appears nowhere in it

  # The link proves the address but does not choose or create a credential.
  # Its proof is bound to the address and may be consumed only once by the
  # account-creation boundary.
  @integration
  Scenario: Opening the link unlocks credential choice
    Given I asked to sign up and have not opened the confirmation link
    When I open the link
    Then my address is confirmed
    But I am not signed in yet
    And I choose a password or create a passkey before entering LangWatch

  # Sending is rate-limited both by caller and normalized address. The proof,
  # rather than possession of the typed string, authorizes account creation.
  @unit
  Scenario: Asking for verification creates no account
    When the confirmation link is requested
    Then no account and no credential are created
    And a mailer that is down leaves no half-created account

  # An address whose domain its organization routes through an identity
  # provider must never reach a password box on THIS screen: the account is
  # made at the provider, and a password created here is the exact thing the
  # connection exists to prevent. Sign-up asks the same router sign-in asks,
  # which already ranks a live domain connection above "no account yet".
  @integration
  Scenario: Sign-up hands a single-sign-on domain to its provider
    Given my organization routes my email domain through its identity provider
    When I enter my work email on the sign-up screen
    Then I am handed to that provider
    And I am never offered a password or a passkey for that address

  # A passkey is a way to CREATE an account, not only a way back into one
  # (Passkey Central, "New account creation with a passkey"). The credential
  # step offers both, and the passkey sits above the password fields because it
  # is the better thing to leave with — beside them rather than in front of
  # them, so declining costs a glance and the other way on is already drawn.
  #
  # The proof accompanies the registration context. Claiming it is atomic and
  # precedes the account and credential writes; those writes are not one
  # cross-resource transaction. If enrollment then fails, recovery starts
  # with a fresh email proof rather than replaying the claimed one.
  @unit
  Scenario: Signing up with a passkey consumes the verified address proof
    Given I returned with a valid proof for an address that has no account
    When I create a passkey instead of choosing a password
    Then my account is created and the passkey belongs to it
    And the proof is claimed before that registration writes anything
    And I am signed in

  # THE one that matters. Registration without a session is what lets somebody
  # sign up with a passkey at all, and the same opening would otherwise let
  # anyone attach their own passkey to anybody's account by naming the address.
  @unit
  Scenario: A passkey is never registered against an address that already has an account
    Given I hold a fresh valid proof for an address that gained an account
    When a passkey registration is started with it
    Then it is refused before any ceremony begins
    And no system prompt opens for it
    And an address taken while the ceremony was running is refused again when it finishes

  # The proof is single-use, and both refusals below happen without spending
  # it — one because there was nothing left to spend, the other because the
  # address stopped being ours to enroll while the proof was in somebody's
  # hand. Neither leaves an account behind.
  @unit
  Scenario: A spent mailbox proof cannot start a second enrollment
    Given my address proof was already claimed by an enrollment
    When a passkey ceremony finishes and offers that proof again
    Then the enrollment is refused for want of a live proof
    And no account is created

  @unit
  Scenario: An address that gained a single sign-on route after its proof is refused without spending anything
    Given I hold a proof for an address whose domain is now routed to an identity provider
    When a passkey registration is started with it, and again when the ceremony finishes
    Then both are refused because this address does not enroll locally
    And the proof is neither checked nor spent, and no account is created

  @integration
  Scenario: A claimed proof whose enrollment failed recovers by email
    Given my proof was claimed but account enrollment did not finish
    When I reopen its confirmation link
    Then no password or passkey control is shown
    And I am offered a fresh confirmation link

  # An installation with no email provider cannot prove an address (ADR-117,
  # revision 2026-09-25). Sign-up there enrolls a password and leaves the
  # address unconfirmed, so domain join requests and OAuth account linking,
  # which require a confirmed address, stay closed for that account.
  @unit @integration @e2e
  Scenario: An installation that cannot send email signs up with a password and leaves the address unconfirmed
    Given the installation has no email provider configured
    When I start sign-up with my email
    Then no confirmation link is sent
    And the screen says the address is not confirmed and asks for a password
    And no passkey sign-up is offered
    When I choose a password
    Then my account is created with its address unconfirmed
    And I am signed in

  # A provider that is named but unusable (a mistyped EMAIL_PROVIDER, a
  # missing credential) is a misconfiguration: sign-up keeps asking for the
  # mailed link and fails loudly rather than skipping address confirmation.
  @unit
  Scenario: A misconfigured email provider keeps sign-up on the mailed link
    Given the installation names an email provider it cannot use
    When I start sign-up with my email
    Then no unconfirmed address proof is issued
    And the confirmation link is attempted through the provider

  @unit
  Scenario: An unconfirmed address proof is refused once the installation can send email
    Given I hold an unconfirmed address proof minted while no email provider was configured
    And the installation now has an email provider
    When I try to enroll or register with that proof
    Then it is refused and no account is created

  @unit
  Scenario: A confirmed address proof and an unconfirmed one never stand in for each other
    Given an unconfirmed address proof for my address
    When it is checked or claimed as a confirmed proof
    Then it is refused
    And a confirmed proof is refused where an unconfirmed one is asked for

  @unit @integration
  Scenario: Without a way to send email, the address confirmation nudge stays silent
    Given the installation has no email provider configured
    And my account's address is unconfirmed
    Then no resend confirmation action is offered for it
    And asking to send the confirmation anyway is refused with a named error

  @integration
  Scenario: Post-link routing still governs credential enrollment
    Given I returned with a valid proof for my address
    When routing that address fails
    Then no password or passkey control is shown and I can retry
    When the domain is now routed to an identity provider
    Then I am handed to that provider without being offered a local credential

  @unit
  Scenario: Declining the passkey leaves the password fields where they were
    When I dismiss the passkey prompt
    Then nothing is reported as having gone wrong
    And I can still finish by choosing a password

  # Both first-party doors converge on the same verification-first creation
  # flow. The password typed into a log-in form is never banked for sign-up.
  @integration
  Scenario: No credential is collected until the confirmation link is opened
    Given I enter an address nobody holds an account for
    When the screen offers to create an account with it
    Then it sends a confirmation link before showing credential controls
    And no account exists while I am checking that inbox
    And the returned proof is required by the account-creation call

  # Signing in is answered before the next page has loaded, and a slow load read as nothing
  # happening: testers left and lost the account (WEB-708).
  @integration
  Scenario: Creating an account shows progress until the next page has loaded
    Given I have opened the link and chosen a password
    When I create the account and it signs me in
    Then the Create account button stays busy while the browser loads the next page
    And it is free again if signing in fails, with the failure shown

  # The one thing the log-in door must NOT do on the way is bank the password
  # that was typed at it. That field is spelled `current-password`, is asked
  # for once, and is held to no length — an account created from it could be
  # made two ways, and the log-in way took a single character.
  @integration
  Scenario: Converting at the log-in door still asks for the password properly
    Given I submitted a password for an address that holds no account
    When the screen sends me through address verification
    Then the password I typed at the log-in door is not carried into it
    And after opening the link I choose one, typed twice and held to a length

  # A passkey ceremony started from a SIGN-UP screen is a discoverable-
  # credential request: the browser offers every passkey it holds for this
  # site, and picking one signs that account in. On a screen whose whole
  # purpose is to make a NEW account that is not an alternative way to finish
  # the journey — it is a way to silently end up somewhere else, signed in as
  # somebody the person was not trying to be. Worse, it looks like it worked.
  #
  # So the sign-up door offers passkeys the only way that means what it says:
  # creating one, on the credential step, against the address being registered.
  # Somebody who already has an account and a passkey is not stranded — the
  # log-in door is one link away and carries the address they typed.
  @integration
  Scenario: The sign-up door never offers to use a passkey that already exists
    Given this deployment offers passkeys
    When I am on any step of creating a new account
    Then no way in offers to use a passkey I already hold
    And the passkey it does offer creates a new one for the address I am registering
    And the way to the log-in door is on the card, so nobody with one is stranded

  # The address is the only personal data on these screens, and a query string
  # is written down by every hop it passes: access logs, proxies, error
  # reports, and the `Referer` of whatever is loaded next. The fragment is the
  # one part of a URL the browser keeps to itself.
  @unit
  Scenario: An address carried between the two screens never reaches the server
    Given I typed my address on the log-in screen
    When I follow the link to sign up instead
    Then the address is carried in the URL fragment, not the query
    And the sign-up screen prefills it and takes it back out of the address bar

  # An ADDITIONAL address is not a gate, and this is the one place the two
  # rules meet. The address somebody SIGNED UP with is confirmed before they
  # get in, above. A second address is only ever asked about: the platform
  # already holds a confirmed address for this person, so an unconfirmed extra
  # one blocks nothing and is nudged from inside the app.
  @integration
  Scenario: A second address is nudged, never gated
    Given I am signed in and have added a second email address
    Then I can use the platform with the second address unconfirmed
    And the app tells me it is unconfirmed, with a way to send the link again

  # The interstitial's CONTRACT ships with D13 and is bound below (verified
  # email in, decision out, nothing rendered when there is nothing to offer).
  # Which organizations will take an address, and the words that go with them,
  # are D12's, and D12 has filled the seam - so this is bound rather than
  # parked, against the page at /auth/join.
  @integration
  Scenario: Sign-up offers my team before offering a new workspace
    Given my verified domain matches an organization that allows joining
    When I complete verification
    Then joining that organization is the leading action
    And creating a new organization is the explicit secondary choice

  @integration
  Scenario: With no match, sign-up proceeds to workspace creation
    Given my verified domain matches no organization
    When I complete verification
    Then the interstitial renders nothing and I continue to create a workspace

  # ── No dead ends: the two doors converge ───────────────────────────────

  # Since 2026-12-04 the server names an existing account only where it cannot mail one
  # (specs/identity/signin-router.feature): an installation that sends email answers it as
  # "check your email" and mails a sign-in notice. Where the server does name it, the screen
  # converts as below.
  @integration
  Scenario: Sign-up with an address that already has an account becomes a log-in
    Given I start signing up with an address that already has an account
    And the server answers that the address is already registered
    When the address step resolves
    Then the page becomes the log-in step with my address already in it
    And no notice, banner or refusal about an existing account is shown

  # The refusal that sent somebody to the log-in step belongs to the address
  # that produced it. Going back to change the address is starting over, and a
  # rejection from before it asked the server anything is not a fact about the
  # new attempt.
  @integration
  Scenario: Returning to the address step clears the refusal that sent me to log-in
    Given I start signing up with an address that already has an account
    And the address step resolves to the log-in step
    When I ask to use a different email
    Then I am back on the address step
    And the refusal about the previous address is gone

  @integration
  Scenario: Signing in without an account creates it through verification
    Given I enter an address nobody holds an account for
    When I submit a password on the log-in screen
    Then the screen becomes the credential step for a new account with that address
    And a wrong password for an address that does have one still says so

  # The password is chosen ONCE, on the screen the confirmed link lands on,
  # where it is typed twice and held to a length. The log-in form's password
  # field is spelled `current-password` and asked for once; banking whatever
  # was typed into it meant the same account could be created two ways, and
  # the log-in way took a single character and never asked twice.
  @integration
  Scenario: A password typed at the log-in door never becomes an account's password
    Given I enter an address nobody holds an account for
    When I submit a password on the log-in screen
    Then only my address is carried into the sign-up
    And I choose my password again on the credential step, like every sign-up

  # The commonest reason to be staring at "check your email" is that the
  # address on it is wrong. The step lives in memory rather than in the URL,
  # so the browser's own back button is not a way out of it.
  @integration
  Scenario: Going back from a sent link returns to the address step
    Given a confirmation link has been sent to the address I typed
    When I say the address was wrong
    Then I am returned to the address step, not to the password step
    And the link that went out simply expires unopened

  # ── The screens are one surface ────────────────────────────────────────

  # Supersedes "badged, never reordered". That rule was right while every
  # address saw the same instance-wide list — reordering it by a local hint
  # would have made the screen differ per browser while the decision behind it
  # did not. The list is the ACCOUNT's now (ADR-117, revision 2026-08-25), so
  # promoting the method that account last used is the screen agreeing with
  # itself rather than diverging from the server.
  @integration
  Scenario: The method last used on this device leads, and is badged
    Given I signed in on this browser before
    When the picker renders the methods my account holds
    Then the method I used is first, and badged as the last one used
    And every method below it stays in the order the decision named

  @integration
  Scenario: A local hint never overrules the deployment's own ranking
    Given this browser remembers a method my account no longer holds
    When the picker renders
    Then nothing is promoted and nothing is badged
    And the methods stay in the order the decision named

  # The dial cannot write the badge — a consent screen somebody backs out of
  # would wear it forever — so the method is parked and only a session may
  # promote it. Nothing on the sign-in screen can be what notices: a federated
  # callback returns the browser to wherever the sign-in was heading, and that
  # screen is never mounted again. The session fetch is the one thing every
  # landing passes through, so it is where the promotion belongs.
  @integration
  Scenario: A social provider that got me in is badged, wherever the callback lands
    Given I dialled a social provider and it signed me in
    When the browser lands anywhere in the app holding a session
    Then that provider is badged the next time the door is drawn

  @unit
  Scenario: A social provider I backed out of is never badged
    Given I dialled a social provider and abandoned it before it signed me in
    When the browser comes back with no session
    Then nothing is badged

  # The parked method has to be retired by whatever gets the person in next,
  # or an abandoned dial outlives its own flow: back out of the consent
  # screen, sign in with a password, and the first session fetch after that
  # promotes the provider straight over the badge the password just earned.
  @unit
  Scenario: A method I abandoned cannot take the badge from the one that got me in
    Given I dialled a social provider and abandoned it
    When I sign in with my password instead
    Then the password is badged, and stays badged once I am let in

  # The hand-off nobody clicks. A typed address that routes to an organization's
  # identity provider is dialled for the person, with no button pressed, and
  # that is the ordinary way in for everybody whose organization owns their
  # domain. It has to earn the badge the same way a pressed button does, or
  # the people who sign in this way every day are the ones never badged.
  @integration
  Scenario: A provider my address was routed to is badged once it lets me in
    Given my address routes to my organization's identity provider
    When I am taken there without pressing anything, and it lets me in
    Then that provider is badged

  # Every button on the rail is live, or it is not there. A screen that drew a
  # provider the deployment never mounted would be offering a door that opens
  # onto an error, and the person pressing it has no way to know that before
  # they press it. A development build is not an exception: an offer that
  # exists only where nobody can complete it is the surest way to ship a rail
  # that nobody ever saw fail.
  @integration
  Scenario: The rail beside the address offers exactly what the deployment configured
    Given the deployment offers one social provider and a passkey
    When the log-in door renders the methods beside the address field
    Then those two are the only methods on the rail
    And no other provider is drawn, whatever kind of build this is

  @integration
  Scenario: With nothing to offer beside the address, no divider is drawn
    Given the deployment offers no method but the address and password
    When the log-in door renders
    Then there is no rail and no "or" above an empty space

  # ── The address decides which journey this is ──────────────────────────

  @integration
  Scenario: An address with no account carries on as a sign-up
    When I enter an email address no account holds
    Then the screen says so and offers to create an account with that address
    And the address is carried, so I type it once
    And it asks for a password or a passkey, the way the sign-up door does
    And finishing lands me on the same "check your email" the sign-up door shows
    And I can go back to the address step for a mistyped address

  # The log-in door turns an unknown address into a sign-up by mailing it a
  # confirmation link. An installation with no email provider cannot send one,
  # so the screen does not offer it and says what is missing instead.
  @integration
  Scenario: An address with no account on an installation that cannot send email is told what is missing
    Given the installation has no email provider configured
    When I enter an email address no account holds
    Then the screen says there is no account for that address yet
    And it says an administrator needs to set up email, or that I can sign in with single sign-on once it is set up
    And no confirmation link is offered
    And I can go back to the address step for a mistyped address

  @integration
  Scenario: A late instance-methods answer does not undo the carried address routing
    Given the sign-up door opened with an address carried from the log-in screen
    And it asked the router about the instance's methods and about that address
    When the answer for the address arrives before the answer for the methods
    Then the screen keeps the routing decision for the address

  @integration
  Scenario: An account with a passkey is asked for it, not offered a button
    Given my account holds a passkey
    When I submit my email address
    Then the passkey ceremony starts, because submitting was the gesture
    And the waiting state is the card, not a spinner on a button
    And a method set that is the instance's rather than my account's starts nothing

  @integration
  Scenario: A declined passkey falls back to the next method, and does not ask again
    Given my account holds a passkey and a password
    When I close the passkey prompt
    Then the card offers my password, with the passkey there to try again
    And no second ceremony is started for me

  # A system sheet sits over the page, and a live rail underneath it invites a
  # second hand-off on top of the first. The restore is the load-bearing half:
  # it happens on every way a ceremony can end, not on the ones somebody
  # remembered to write.
  @integration
  Scenario: The rest of the rail stands back while a ceremony runs
    Given a passkey ceremony is running
    Then the method it started from shows it is working and takes no second press
    And every other way in stands back, dimmed and unclickable
    And a card that draws its rail throughout shows the waiting state instead
    When the ceremony ends, however it ends
    Then every method is enabled and undimmed again
    And a ceremony that never answers can still be cancelled

  @integration
  Scenario: The address and password fields cooperate with password managers
    When I move from the address step to the method step
    Then the address is still in the form, spelled as a username
    And the password field says whether it is a current or a new password

  @integration
  Scenario: A rejected field says what to fix, next to the field
    When a value I typed is refused
    Then the complaint appears next to the field that caused it
    And it says what to change rather than that something went wrong

  @integration
  Scenario: A rate-limited log-in says how long, and stops asking
    Given the installation has stopped accepting attempts for now
    When my sign-in is refused for it
    Then the screen says how long is actually left, from the answer it got
    And the submit stands down until the wait is over

  # Bug-bash finding: a stray refusal was left on screen behind a sign-in
  # that had already worked. The rejected-field scenario above covers a
  # submit the server said no to; this is the opposite case, and just as
  # important — the card must have nothing to say once it has said yes.
  @e2e
  Scenario: A successful sign-in shows no error
    When I sign in with the correct password
    Then no alert or toast appears on the page I land on

  # The door meters through the counter the process already supplies it, so a
  # refusal is the throttle's own code with the wait in its meta — never the
  # platform-fault "service unavailable" a missing collaborator raises. The
  # presentation registry for `auth_rate_limited` reads `retryAfterSeconds`
  # to say how long; without it every customer is told "a few minutes".
  @unit
  Scenario: A throttled door says how long the wait is
    Given a front door operation past its budget
    When the door refuses the attempt
    Then the refusal carries the rate-limit code, not a service-unavailable one
    And it carries the seconds to wait, so the words can name them

  # Bug-bash finding: the ordinary case — a person kept getting logged out
  # and signing back in, the way a shared machine or a flaky network makes
  # somebody do — must stay comfortably inside the budget the rate-limited
  # scenario above describes running OUT of.
  @e2e
  Scenario: Signing in and out repeatedly does not trip the sign-in rate limit
    When I sign out and sign back in with a password several times in a row
    Then none of those sign-ins is refused for the installation's rate limit

  # Bug-bash finding: the reset link that sits under the password field
  # carries the address already typed, so asking for it again on the next
  # screen is not asking a second time. See password-reset.feature's own
  # note that this carry is bound here, on the screen the link is drawn on.
  @e2e
  Scenario: The forgot-password link carries the address already typed
    Given I typed my address on the log-in screen
    When I follow the "Forgot password?" link
    Then the address travels with it, in the URL fragment rather than the query

  # The surrounding panel is the product's case, and it is composed AROUND
  # the card rather than into it: the component that authenticates a person
  # is the same one on every installation — and so, now, is the room it
  # stands in. The ground and the panel used to be hosted-only, which left an
  # operator's own installation on bare paper that read as unstyled rather
  # than as restraint; one door, one design, whoever runs it. Below the split
  # the panel collapses to the headline, because a tagline and a logo row
  # above a log-in form on a phone are two screens of scrolling in front of
  # the thing the person came to do.
  @integration
  Scenario: The auth screens make their case beside the card, never inside it
    Given any deployment, hosted or a company's own
    When the auth screens renders
    Then the headline and its tagline stand in their own panel beside the card
    And the card carries none of the pitch

  # The slot under the tagline stays EMPTY, deliberately. The thing that
  # belongs there is a customer — a quote or a logo row — and both are
  # somebody else's decision to be named, so neither can be written by us. A
  # row of integration marks was tried there and is the wrong module for this
  # page: it argues that we are compatible, when the question a stranger is
  # actually asking is whether anybody else trusts us. An empty slot beats
  # furniture, and the panel already renders nothing when nothing is passed.
  @integration
  Scenario: The case panel claims nothing it has not been given
    Given a hosted deployment
    When the auth screens makes its case beside the card
    Then the panel shows the headline and its tagline
    And it shows no customer's mark, no vendor's mark and no borrowed trust

  # The card is live from the first frame; the entrance only decides what is
  # painted while the first keystroke is being typed, and when focus is taken.
  @integration
  Scenario: The entrance plays once, and never in front of a keystroke
    When the auth screens paints for the first time after the loading screen
    Then the mark it was showing arrives in the card and the rows rise behind it
    And it plays once for the page, not once per screen
    And nothing moves at all when less motion has been asked for

  # ── Password reset and verification states ─────────────────────────────
  # The reset flow's no-oracle response and revoke-all-sessions guarantees
  # stay owned by specs/auth/password-reset.feature; the half-created-account
  # recovery stays owned by specs/auth/signup-does-not-strand-an-account.feature.
  # Both anchors bind to the new screens unchanged.

  # Bound at the screen, which is where the deployment used to decide: the
  # reset is offered on an installation that signs in through a provider, and
  # the response is the same neutral sentence either way. That the reset then
  # completes, revokes every session and expires after one use is
  # password-reset.feature's, and bound there.
  @integration
  Scenario: Reset follows the identifier, not the deployment mode
    Given my account holds a password identifier on a cloud installation
    When I request a password reset
    Then the reset completes and my sessions are revoked
    And the reset link is single-use and expires

  # The reset pair were the last two screens still built out of the app's own
  # settings furniture — a bordered panel, title-cased labels with helper
  # lines under them, an orange button. Somebody who has just failed to get in
  # is the LAST person who should be made to wonder whether they are still on
  # the same site.
  @integration
  Scenario: The reset screens are the same card as every other auth screens screen
    When I open the forgot-password screen or the reset screen
    Then it is the same card, on the same ground, in the same theme
    And the fields, the labels and the button are the ones the log-in screen uses

  @integration
  Scenario: The reset screens morph rather than replacing themselves
    Given I am on the forgot-password screen
    When the link goes out
    Then the card becomes the same "check your email" the other doors show
    And nothing about the page around it is repainted

  # The screen used to render whatever sentence came back from the endpoint.
  # Since #5984 that sentence is a code slug, so the person read one of those.
  @integration
  Scenario: A refused reset says why in words from the registry
    When the reset endpoint refuses what I submitted
    Then the screen shows the copy registered for the code it answered with
    And the screen never shows the code itself or a raw message
    And a refusal that is not about the link leaves the form live

  @integration
  Scenario: An expired verification link offers a resend, nothing else
    When I open an expired verification link
    Then the screen says the link expired and offers to send a fresh one
    And the expired token verifies nothing

  # A LINK OPENED TWICE IS NOT A LINK THAT EXPIRED, and saying so was the
  # single most common way this screen lied. Spending the token deleted its
  # row, so the second visit could not tell "you used this a moment ago" from
  # "this was never issued" and called both expired — to somebody holding a
  # link that had just arrived and had just worked. What follows is a person
  # pressing "send a fresh one" over and over at a screen that had already
  # done its job.
  #
  # A second opening may report the confirmed status, but it returns no second
  # proof and opens no session. If the first consumer claimed the proof without
  # finishing account creation, the screen offers a fresh email instead.
  @unit
  Scenario: Opening a confirmation link a second time confirms, rather than refusing
    Given I opened my confirmation link and my address is confirmed
    When I open the same link again
    Then the screen reports the address status without returning another proof
    And nothing is created a second time
    And no additional session or session cookie is minted

  @integration
  Scenario: Simultaneous confirmation-link consumers yield one proof
    Given one unspent confirmation link for an address with no account
    When two requests consume that link at the same time
    Then exactly one request receives the single-use address proof
    And the other request receives status only
    And neither request creates an account, opens a session or sets a session cookie

  @unit
  Scenario: A spent link stops working once its grace window closes
    Given I opened my confirmation link long enough ago that it is past its grace
    When I open the same link again
    Then the screen says the link expired and offers to send a fresh one

  @unit
  Scenario: A link nobody ever issued is refused the way an expired one is
    When I open a confirmation link that was never issued
    Then the screen says the link expired and offers to send a fresh one
    And the answer never says whether that link was ever issued

  # A link proves an ADDRESS. An unfinished account on it (never confirmed, never
  # signed into) is adopted by that proof alone: any password or passkey it holds
  # was chosen before anybody proved the address, possibly by somebody else, so
  # adoption drops them and the person who proved it adds their own afterwards
  # (rulings 2026-10-05 Auth 32-36; 2026-10-06 Auth 32). Memberships stay.
  @unit
  Scenario: A confirmation link adopts an unfinished account on its address
    Given an account for my address awaits confirmation and was never signed into
    And it holds a password and a passkey set before the address was proven
    When I open my confirmation link
    Then the address is confirmed and both of those sign-in methods are gone
    And I am signed in to that account, to add a passkey or a password of my own

  @unit
  Scenario: A confirmation link never opens an account it cannot adopt
    Given a confirmation link was sent for my address
    And by the time it is opened the address's account is confirmed, or has been signed into
    When I open the link
    Then it is refused the way a dead link is, and nothing about that account changes

  # The link was sent while the address could still sign up; an organization
  # may have claimed its domain in the hour since.
  @unit
  Scenario: A confirmation link never adopts an account its organization's sign-in owns
    Given an account for my address awaits confirmation
    And my address now signs in through its organization's own connection
    When I open my confirmation link
    Then it is refused the way a dead link is, and nothing about that account changes

  # The identifier-verification LANDING never spends the link — a mail scanner
  # following it must consume nothing — so it cannot learn that a token is
  # dead. What it can know without asking anybody is that no token arrived.
  @integration
  Scenario: An incomplete verification link says so, and still verifies nothing
    When I open a verification link that carries no token
    Then the screen says the link is incomplete and what to do about it
    And it does not send me back to a window that could not finish the job
    And it makes no request of any kind

  # ── The second factor ──────────────────────────────────────────────────

  # There was no screen at all before this: a correct password on an enrolled
  # account answered with a challenge nobody asked for, and the browser was
  # sent to a page it held no session for. The rules underneath are D06's, in
  # mfa-and-session-shape.feature; these are the screen's.
  @integration
  Scenario: A correct password with a second factor asks for the code on the same card
    Given my account has two-step verification set up
    When I sign in with the right password
    Then the same card asks for my authenticator code
    And the ground moves with it, the way it does between every other step
    And answering correctly takes me where I was going

  @integration
  Scenario: The challenge screen never says whether backup codes exist
    Given I am being asked for a verification code
    Then a backup code is offered as an alternative to everybody who gets here
    And nothing on the screen says how many I hold, or whether I hold any
    And a wrong authenticator code and a wrong backup code are refused alike

  @integration
  Scenario: A refused code says why in words from the registry
    When the code I enter is refused
    Then the screen shows the copy registered for the code it answered with
    And the screen never shows the code itself or a raw message
    And the box is cleared, because the next code is a different number

  @integration
  Scenario: Cancelling the challenge goes back without signing anybody in
    Given I am being asked for a verification code
    When I cancel
    Then no session is minted and nothing is verified
    And I am back at the log-in card

  # ── Every remaining unauthenticated screen is the same surface ─────────

  # Each of these was still the app's own furniture — a grey setup layout, a
  # bordered panel, a logo beside a title-cased heading, an alert filling the
  # body — on journeys that begin and end on the auth screens' card.
  @integration
  Scenario: The sign-in error screen is the same card as the door it came from
    When a sign-in fails for a reason I have to act on
    Then the refusal is on the auth screens' card, on the auth screens' ground
    And the words and the recovery action are the ones it always offered
    And the error code from the query string is never shown to me

  # Linking GitHub from Settings > Security with an account whose email
  # differs ends here. The server rule stays; the screen sends the person
  # back to where they started and says what to do.
  @integration
  Scenario: Linking an account with a different email sends me back to Security and says what to do
    Given I started linking a sign-in method from Settings > Security
    When the account I picked uses a different email from my LangWatch address
    Then the screen tells me to link an account that has my LangWatch address as a verified email, or to add that address to it first
    And the button reads "Back to Settings" and opens Settings > Security, not the organization's sign-in policy

  # Linking GitHub from Settings > Security with a GitHub account that is already connected to
  # somebody else's LangWatch account ends here. Advice to sign out or to connect the method in
  # Settings is wrong: that is where the person already is.
  @integration
  Scenario: Linking a provider account that belongs to another LangWatch account says so and sends me back to Security
    Given I started linking a sign-in method from Settings > Security
    When the account I picked is already connected to a different LangWatch account
    Then the screen tells me to sign in to that LangWatch account and disconnect it there, or to connect a different account
    And the button reads "Back to Settings" and opens Settings > Security
    And the screen does not tell me to sign out or that an account already exists

  @integration
  Scenario: The invitation and join screens stand on the same ground
    When I open an invitation link or reach the join-before-create step
    Then the card and the ground are the ones every other auth-screen screen uses
    And an invitation link with no code in it says so without naming an organization

  # The gel has been removed twice and came back twice, because nothing said it
  # could not. The website fills its actions with flat brand colour and lets
  # the colour carry the message; a top-lit gradient with an inner highlight is
  # a different decade's idea of a button.
  @integration
  Scenario: The primary action is a flat brand fill, not a gel button
    When any door draws its primary action
    Then it is solid brand orange with no gradient, highlight or glow
    And hover darkens it one step along the brand ramp, changing nothing else
    And pressing it gives half a pixel, and focus draws the brand's ring
    And it never grows or lifts when pointed at

  @integration
  Scenario: The card has one radius language
    When a card draws a field and a button together
    Then both are cut to the same radius
    And no control on the card is a full pill while its neighbours are not
    And every door draws that button from one definition, never a copy

  @integration
  Scenario: A stage in flight says so in place
    When I submit an address, a password or a code
    Then the button keeps its label and shows it is working
    And the field it belongs to stops taking edits until there is an answer
    And nothing on the card jumps or empties while it waits

  @integration
  Scenario: Every stage offers the other door
    When I am on any step of either door
    Then the way to the other one is on the card
    And it carries the address I already typed

  # ── Invitation acceptance (renders D11's rules) ────────────────────────

  @integration
  Scenario: An invite landing shows who is asking and every way in
    When I open a valid invite link signed out
    Then I see the organization, the inviter, and the method picker
    And signing in or signing up carries the invite through untouched

  @integration
  Scenario: A signed-in visitor confirms and joins
    Given I am already signed in with a verified identifier matching the invite
    When I open the invite link
    Then I see the organization, who invited me and which account I am signed in as
    And I am asked to confirm joining, and confirming makes me a member
    And I can switch to another account from the same card

  @integration
  Scenario: An expired invite offers to ask for a new one
    When I open an expired invite link
    Then the screen offers to ask the inviter for a fresh invitation
    And a revoked invite ends the journey without naming details

  # ── The surface is ours ────────────────────────────────────────────────

  # An identity provider is reached by dialling it from our own origin; its
  # pages are never rendered or linked. The sweep covers every screen there
  # is, which is what makes it an answer about the product rather than about
  # one configuration of it.
  @integration
  Scenario: No unauthenticated journey touches an Auth0-hosted page
    When every unauthenticated journey is walked
    Then no page, asset, or redirect resolves to an Auth0-hosted surface

  @integration @regression
  Scenario: Signing out does not start another provider sign-in
    Given an identity provider still has an active session
    When I reach the signed-out confirmation page
    Then no sign-in routing or provider handoff starts
    And I can explicitly choose to log in again

  # A self-hosted deployment with one live connection is an SSO deployment:
  # colleagues go straight to their identity provider and never see a
  # LangWatch log-in page. `?local=1` is the way to the local sign-in.
  @integration @regression
  Scenario: A self-hosted sign-in page goes straight to the sole live connection
    Given the self-hosted installation has one live SSO connection
    When I open the sign-in page without submitting an address
    Then the provider sign-in starts without me pressing anything

  @integration @regression
  Scenario: The sole connection is not dialed twice in a row
    Given the sign-in page sent me to the sole connection moments ago
    When I land on the sign-in page again without a session
    Then I see a button for that provider instead of another automatic redirect
    When I choose to continue with that provider
    Then the provider sign-in starts

  @integration @regression
  Scenario: A failed sign-in return never redirects to the sole connection
    Given the self-hosted installation has one live SSO connection
    When I open the sign-in page with an error from the identity provider
    Then I see the error and no provider sign-in starts

  @integration @regression
  Scenario: The break-glass sign-in page never redirects to the sole connection
    Given the self-hosted installation has one live SSO connection
    When I open the sign-in page with the break-glass parameter
    Then I see the local sign-in and no provider sign-in starts

  @unit @regression
  Scenario: Logout reports a revocation failure instead of confirming success
    Given a signed-in session is stored in the database and session cache
    When either store cannot complete revocation
    Then logout reports the failure
    And it still attempts to revoke the session from the other store
    And it does not confirm that the person is signed out
