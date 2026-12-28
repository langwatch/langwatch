Feature: Authentication settings - every way in, in one place, with the guards visible
  As somebody who signs in to LangWatch
  I need to see which addresses my account is reachable at, add another one,
  and take one away
  So that I always hold a second way in, and the screen tells me before it
  refuses rather than after

  # Wave 3, the auth-screen remainder. The page is
  # /settings/security; the identifiers behind it are D01's
  # (`specs/identity/identifier-model.feature`), the detach guards are
  # `packages/identity-server/src/guards.ts`'s, and the passkeys beside them
  # are D07's (`specs/identity/passkeys.feature`).
  #
  # Two rules govern the whole surface.
  #
  # The first: an account is never left with one way in (ADR-119). The guard
  # that enforces it already exists and already refuses; what did not exist
  # was the DOOR its refusal points at. Its remediation copy says "add a
  # verified email address first", and until now there was nowhere to do
  # that. Adding one is therefore the same slice as surfacing the refusal.
  #
  # The second: a refusal a screen can predict is shown BEFORE the click, not
  # after it. Remove stands down, with the guard's own registered words on it,
  # where detaching would be refused. The guard is still the authority - the
  # route refuses whatever the screen drew - and the screen is only ever the
  # guard read out loud.
  #
  #   add      settings ──► attach (unverified) ──► emailed ceremony ──► VERIFIED
  #   confirm  the link completes only where it was started (PKCE, D01)
  #   remove   the detach guards decide, and the button says so first
  #   unlink   a confirmation naming what stays behind
  #
  # Nothing here invents an identifier state, a guard or a refusal code. Every
  # refusal on this page is one the identity model already carries.

  Background:
    Given an organization "acme" with a member "sam"
    And "sam" is signed in and opens their authentication settings

  # ── How the page is divided ────────────────────────────────────────────

  # A band per SUBJECT, not per feature. Passkeys and two-step verification
  # are one subject because our own model says so - a passkey satisfies an
  # organization's two-step requirement - and the addresses and the linked
  # accounts are one subject because the identity model holds both as
  # identifiers and the detach guard reasons across the whole set.
  @integration
  Scenario: The page is four sections, one per subject
    When the authentication settings are shown
    Then the page runs from what "sam" is known by, through the two proofs, to
    the password

  # The addresses and the providers are one species to the model - both are
  # identifiers, and the detach guard reasons across the whole set, so the same
  # refusal can come from either. One list; sub-headings over each half split a
  # list whose rows already say what they are.
  @integration
  Scenario: Email addresses and linked accounts sit under one heading
    When the authentication settings are shown
    Then the addresses and the identity providers are one section

  # One "Connect" button in the section header opens a menu of the providers not
  # yet linked; the foot of the list holds only "Add email address".
  @integration
  Scenario: The Connect menu lists only the configured providers not linked yet, in the sign-in rail's order
    Given the deployment's own provider is Google and it also offers GitHub, GitLab, Microsoft and Claude
    And "sam" already has Google linked
    When "sam" opens the "Connect" menu in the Linked Accounts header
    Then it lists GitHub, GitLab, Microsoft and Claude, in that order
    And Google is not listed

  @integration
  Scenario: Picking a provider from the Connect menu starts its link flow
    Given the deployment offers GitHub and GitLab and "sam" has linked neither
    When "sam" picks GitLab from the "Connect" menu
    Then GitLab's link flow starts through the account-linking route

  @integration
  Scenario: With nothing left to link, the Connect button is hidden
    Given every provider the deployment offers is already linked
    When the authentication settings are shown
    Then no "Connect" button is shown in the Linked Accounts header

  @integration
  Scenario: Connecting a provider is offered only in the header, never beside "Add email address"
    Given the deployment offers GitHub and "sam" has not linked it
    When the authentication settings are shown
    Then no "Connect GitHub" button sits beside "Add email address"
    And "Add email address" stays at the foot of the list

  # The same mark the Connect menu shows; a provider with no mark keeps the key,
  # because a guessed logo is worse than none.
  @integration
  Scenario: Each linked account shows its identity provider's mark, and the key when it has none
    Given "sam" has Google, GitHub, GitLab, Microsoft (directly and through Auth0), Claude and a password linked
    When the authentication settings are shown
    Then each linked provider's row shows that provider's own mark
    And the password's row shows the key

  @integration
  Scenario: Linked accounts are named the way each provider names itself
    Given "sam" has GitHub, GitLab and Microsoft linked
    When the authentication settings are shown
    Then the rows read "GitHub", "GitLab" and "Microsoft"

  # Auth0 strategies and Microsoft's stored id name the same providers the rail offers.
  @unit
  Scenario: A provider linked through Auth0 or under another id is not offered again
    Given the deployment offers Google, Microsoft and GitHub
    When the Connect menu's providers are worked out
    Then an account with Google and Microsoft linked through Auth0 is offered only GitHub
    And an account with Microsoft linked directly is offered Google and GitHub

  @integration
  Scenario: A deployment with no federated providers offers no connect buttons
    Given the deployment offers no federated provider
    When the authentication settings are shown
    Then no "Connect" button is offered

  @unit
  Scenario: The browser is told which providers the deployment offers
    Given AUTH_PROVIDER is "auth0" and Google and GitHub client ids are set
    When the page's configuration is read
    Then the federated providers are "auth0", "google" and "github"
    And with no provider named the list is empty

  # On cloud, Auth0 serves only organizations still on legacy Auth0 SSO; a
  # normal account never connects to it (specs/identity/signin-router.feature).
  @unit
  Scenario: Cloud's Connect buttons offer the native providers, never Auth0
    Given a SaaS deployment whose provider is "auth0"
    And a Google client id is set
    When the page's configuration is read
    Then the federated providers are "google" only
    And a self-hosted install naming "auth0" still lists it

  # ── One way in, said before it is too late ─────────────────────────────

  # The detach guard's own reasoning, read forwards. The guard refuses to
  # remove the last way in, which is help arriving at the worst moment: "sam"
  # is already down to one and only finds out on trying to tidy up. The same
  # fact, said in advance, is early enough to act on — and it is said inside
  # the section whose halves are the remedy, not in a summary of its own.
  @integration
  Scenario: An account with one way in is told so, where the remedy is
    Given the only way into "sam"'s account is one of them
    When the authentication settings are shown
    Then the section that adds another way in says so
    And it names what to add

  @integration
  Scenario: An account with more than one way in is told nothing
    Given "sam" holds two ways in
    When the authentication settings are shown
    Then nothing warns about being locked out

  # ── What the page says about an address ────────────────────────────────

  @integration
  Scenario: Each email address says whether it has been confirmed
    Given "sam" holds a confirmed address and an unconfirmed one
    When the sign-in addresses are listed
    Then the confirmed one is shown as confirmed
    And the unconfirmed one is shown as not confirmed yet

  @integration
  Scenario: An unconfirmed address offers to send its link again
    Given "sam" holds an address that has never been confirmed
    When "sam" asks for the link to be sent again
    Then the row says the link is on its way and names the address it went to
    And the row does not look the same afterwards as it did before

  @integration
  Scenario: A confirmed address offers nothing to resend
    Given every address "sam" holds is confirmed
    When the sign-in addresses are listed
    Then nothing offers to send a confirmation link

  # Two facts can say an address is confirmed: the account's email identifier
  # (VERIFIED through the emailed ceremony) and `User.emailVerified`. The fold
  # writes the column from the identifier, never the other way, and sign-in
  # linking reads the column. An operator who confirms an address by setting
  # the column directly, on an installation that cannot send email, moves only
  # the column. The list follows the column for the account's own address, so
  # the screen never calls an address unconfirmed that sign-in already trusts.
  @unit
  Scenario: The account's own address confirmed outside the app shows as confirmed
    Given "sam"'s own address identifier was never verified
    And "sam"'s account says the address is confirmed
    When the sign-in addresses are listed
    Then the account's own address is shown as confirmed
    And nothing offers to send it a confirmation link
    And another address that was never confirmed still shows as not confirmed yet

  # ── Adding another address ─────────────────────────────────────────────

  # Adding an address is sending it a link. Where the installation has no email
  # provider no link can go out, so the offer stands down and says what is
  # missing, and the route refuses with a named error whatever the screen drew.
  @integration
  Scenario: An installation that cannot send email does not offer to add an address
    Given the installation has no email provider configured
    When the authentication settings are shown
    Then adding an email address is not offered
    And the reason given says an administrator needs to set up an email provider

  @unit
  Scenario: Adding or resending an address without a way to send email is refused with a named error
    Given the installation has no email provider configured
    When "sam" asks to add an address or to send an address its link again
    Then it is refused with "auth_email_sending_unavailable"
    And no identifier is attached and nothing is sent

  @integration
  Scenario: Adding a second address starts a confirmation rather than a sign-in method
    When "sam" adds a second email address
    Then a confirmation link is sent to it
    And the address appears in the list as not confirmed yet
    And nothing about the account can be recovered through it until it is

  @unit
  Scenario: A newly added address is attached unverified, and only the ceremony verifies it
    When "sam" adds a second email address
    Then an identifier is attached for it under tenant "sam"
    And it arrives unverified, because nothing has been proved about it yet
    And no verification event is appended until the emailed ceremony completes

  @unit
  Scenario: Adding an address already on the account changes nothing
    Given "sam" already holds an address
    When "sam" adds the same address again
    Then no second identifier is created for it
    And the account is told it is already there

  @integration
  Scenario: The confirmation link only completes where the ceremony was started
    Given "sam" added an address and a confirmation link went out
    When the link is opened in a browser that did not start the ceremony
    Then nothing is confirmed
    And the screen says to return to the window the request came from

  # The account's own address runs the same ceremony. An account that exists
  # and is unconfirmed (a password sign-up from an older release, or one made
  # on an installation that could not send email) cannot use a sign-up link:
  # that link refuses an address that already holds an account, because a
  # mailed link alone must never confirm an account somebody else may have
  # created. Confirming it marks the account's address as confirmed, which is
  # what single sign-on reads before it links a sign-in to the account.
  @integration
  Scenario: An existing unconfirmed account confirms its own address from Settings
    Given "sam" has an account whose own address was never confirmed
    When "sam" asks from Settings for the link to be sent again
    And "sam" opens the emailed link in the window that asked
    Then the address is confirmed
    And the account's address reads as confirmed everywhere, including to single sign-on

  @integration
  Scenario: The own address link opened without the window that asked confirms nothing
    Given "sam" has an account whose own address was never confirmed
    And a confirmation link for it went out from Settings
    When the link is used without the proof the asking window kept
    Then nothing is confirmed
    And the account's address still reads as not confirmed

  @unit
  Scenario: An own address that is already confirmed is not confirmed again
    Given "sam" has confirmed the account's own address
    When "sam" asks from Settings for another confirmation link
    Then no link is sent
    And "sam" is told the address cannot be confirmed again

  @unit
  Scenario: An own address the account is not known by sends nothing
    Given the account's own address is not one of the addresses "sam" is known by
    When "sam" asks from Settings for the confirmation link
    Then no link is sent
    And "sam" is told the address was not found

  @unit
  Scenario: The own address confirmation only ever goes to the session's own address
    Given "sam" is signed in
    When "sam" asks for the own address confirmation
    Then the link goes to the address "sam" is signed in as
    And no sign-up link is sent

  # Attaching is not claiming. An unverified identifier blocks nobody, so
  # refusing here would buy no protection and would answer "does an account
  # exist for this address" to anybody holding an account. The check belongs
  # at verification, where the same refusal is not an oracle.
  @unit
  Scenario: An address another account holds is not refused at the door
    Given another account already holds the address "sam" is adding
    When "sam" adds it
    Then nothing "sam" is told says whether anybody holds it
    And it can never become verified, because verifying is where that is decided

  # ── Removing an address ────────────────────────────────────────────────

  @integration
  Scenario: Removing an address that is not the last way in
    Given "sam" holds two confirmed addresses
    When "sam" removes one of them
    Then it disappears from the list
    And the other one still signs "sam" in

  @integration
  Scenario: Removing the last confirmed address is refused before it is clicked
    Given the only confirmed way in "sam" holds is one address
    When the sign-in addresses are listed
    Then removing it is not offered
    And the reason given is the words registered for "identity_detach_strands_user"

  @integration
  Scenario: Removing is refused where only passkeys and no address would be left
    Given "sam" holds one confirmed address and two passkeys
    When the sign-in addresses are listed
    Then removing the address is not offered
    And the reason names adding a verified email address as the way forward

  @integration
  Scenario: An address nobody could have signed in with stays removable
    Given "sam" holds one confirmed address and one that was never confirmed
    When the sign-in addresses are listed
    Then removing the unconfirmed one is offered
    And removing the confirmed one is not

  @integration
  Scenario: The primary address says it is demoted before it is removed
    Given "sam"'s primary address is not their only confirmed one
    When "sam" removes the primary address
    Then the screen says another address becomes primary first
    And both happen as one action from "sam"'s side

  # The guard is the authority and the button is only its echo, so the
  # ENDPOINT has to refuse whatever the screen happens to have drawn. Bound at
  # the route rather than at the guard, because a guard nobody reached is not
  # a guard.
  @integration
  Scenario: The detach route refuses the last way in whatever the screen drew
    Given the only confirmed way in "sam" holds is one address
    When a detach request for it reaches the route directly
    Then the route refuses it with the code "identity_detach_strands_user"
    And the copy the screen would show comes from that code

  # A passkey has no mirror `Identifier` row, so it never reaches the detach
  # guard above — but `/passkey/delete-passkey` is refused a different way:
  # `LastWayInGuard.refuseIfItClosesTheLastDoor` (last-way-in.ts:99-148) runs
  # on better-auth's `before` hook for this exact path, and the passkey
  # repository it asks (`passkey-removal.prisma.repository.ts`) answers
  # "would_strand_user" when nothing else would sign "sam" back in. Proven at
  # server/better-auth/__tests__/last-way-in-handler.test.ts.
  @integration
  Scenario: The passkey removal route refuses the last way in the same way
    Given "sam"'s only confirmed sign-in method is a passkey
    When a delete-passkey request reaches the route directly
    Then the route refuses it with the code "LAST_WAY_IN"
    And the passkey still signs "sam" in

  # Both last-way-in repositories decide inside a SERIALIZABLE transaction,
  # which refuses to commit the loser of a race, and both run that transaction
  # again when it lost (`serializable-retry.ts`), so the loser answers with the
  # refusal the guard computed rather than a raw write conflict. A loser that
  # runs again while the winner is still open loses again within milliseconds,
  # until the attempts are gone and the conflict reaches the person after all
  # (#8200). So it waits first, a random draw from a window that doubles each
  # round, and six attempts give the winner a few hundred milliseconds to
  # commit on a busy database. The race is not reproduced here; the waits are
  # pinned directly.
  @unit
  Scenario: A transaction that lost a race is run again after a short random wait
    Given a serializable transaction that loses five races before it commits
    When it is run with retries
    Then it is run six times and its answer is returned
    And before each retry it waits a random draw from a window that doubles each round
    And nothing waits after the last attempt

  @unit
  Scenario: A conflict that outlives the retry budget is thrown as it was
    Given a serializable transaction that loses every race
    When it is run with retries
    Then it is run six times and the sixth conflict is thrown

  @unit
  Scenario: A failure that is not a lost race is thrown at once
    Given a serializable transaction that fails for a reason other than a lost race
    When it is run with retries
    Then it is run once and the failure is thrown, with no wait

  # ── The password, on its own ───────────────────────────────────────────

  # The password and the identity providers shared one section for as long as
  # both were rows of one database table. That is a fact about our storage and
  # never a fact about the person reading: a password is something you choose
  # and change, and a linked account is something you connect and disconnect.
  @integration
  Scenario: The password and the linked accounts are separate sections
    Given "sam" holds a password and signs in through single sign-on too
    When the authentication settings are shown
    Then the password is a section of its own
    And the identity providers are another, with nothing about a password in it

  @integration
  Scenario: An account with no password is offered one rather than a change
    Given "sam" signs in without a password
    When the password section is shown
    Then it offers to set a first password
    And it offers nothing to remove, because there is nothing there to give up

  # A self-hosted install issues its own passwords even behind an enterprise
  # identity provider, so an administrator who only holds a passkey must still
  # be able to set one — it is the fallback way in single sign-on go-live asks
  # for. Keying the offer off the configured provider alone hid it (ADR-027).
  @integration
  Scenario: A self-hosted passkey-only administrator can still set a password
    Given a self-hosted deployment configured with an enterprise identity provider
    And "sam" signs in with a passkey and holds no password
    When the password section is shown
    Then it offers to set a first password

  @integration
  Scenario: Removing the password is refused before it is clicked where it is the last way in
    Given the password is the only confirmed way in "sam" holds
    When the password section is shown
    Then removing it is not offered
    And the reason given is the words registered for "identity_detach_strands_user"

  @integration
  Scenario: Removing the password asks first and says what stays
    Given "sam" holds a password and another confirmed way in
    When "sam" asks to remove the password
    Then the confirmation names the ways in that stay behind
    And nothing is removed until "sam" confirms

  # ── Connecting a provider ──────────────────────────────────────────────

  # The Connect offers come from the deployment's sign-in policy, carried on
  # the public settings read. An operator who removes a provider restarts the
  # app, and a tab that was open across that restart still holds the old list.
  # The read is kept briefly and asked again on mount and on focus, so a plain
  # reload, or coming back to the tab, shows the deployment's current set.
  @unit
  Scenario: A provider the deployment stopped offering leaves the Connect offers on reload
    Given the deployment offered "Microsoft" when "sam" opened the page
    And the operator removed it and restarted the app
    When "sam" reloads or comes back to the page
    Then the deployment's settings are asked for again rather than read from a long-lived cache

  # ── Unlinking single sign-on ───────────────────────────────────────────

  @integration
  Scenario: Unlinking a single sign-on method asks first and says what stays
    Given "sam" signs in through single sign-on and holds a confirmed address
    When "sam" asks to unlink the single sign-on method
    Then the confirmation names the ways in that stay behind
    And nothing is unlinked until "sam" confirms

  @integration
  Scenario: A member of an organization that enforces single sign-on is told it comes back
    Given "sam" belongs to an organization that enforces single sign-on
    When "sam" asks to unlink the single sign-on method
    Then the confirmation says signing in that way links it again
    And the unlink is allowed, because nothing is lost that does not return

  @unit
  Scenario: A passkey on its own does not make unlinking safe
    Given the only other way in "sam" holds is a passkey
    When unlinking the single sign-on method is considered
    Then it is refused, because no message could reach "sam" to recover them
    And the words are the ones registered for "identity_detach_strands_user"

  @integration
  Scenario: Unlinking a primary single sign-on method demotes it first
    Given "sam"'s single sign-on identifier is the primary one
    When "sam" confirms unlinking it
    Then the confirmation said another way in becomes primary first
    And the unlink completes as one action

  @integration
  Scenario: The page is a narrow column of divided sections with bordered rows
    Given "sam" holds a linked account
    When the authentication settings are shown
    Then the page column is no wider than 820px
    And each section has a hairline divider above it
    And each row of a section has its own border
