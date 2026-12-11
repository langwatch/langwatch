# Which sign-in paths confirm an address, and how a signed-in person confirms one: ADR-220
# decisions 6 and 7. The door's refusal is packages/api/specs/email-confirmed-door.feature.
# Scenario ids (EC-nn) are the handles spec/red.log and the build rows use.
@auth
Feature: An address is confirmed by a mailbox or a directory, and a signed-in person can confirm theirs
  The door refuses costly and outbound work to a person whose address is unconfirmed. A path that
  already proves the mailbox, or where an organization's directory vouches for the person, marks
  the address confirmed as it creates or signs in the account, so nobody who arrived that way is
  refused. Every other path leaves the address unconfirmed. A person who is signed in and
  unconfirmed asks for a link and confirms in place, keeping every way they sign in.

  Background:
    Given an installation that sends email

  Rule: A path that proves the mailbox or is vouched for by a directory confirms the address

    # EC-01. Ruled (ADR-220 v2): the inviter holds the invitation link too, so opening it proves
    # nothing about the mailbox. An unconfirmed invitee joins and stays unconfirmed.
    @unit
    Scenario: Accepting an invitation leaves an unconfirmed address unconfirmed
      Given a person signed in to an account whose address is unconfirmed
      And an invitation mailed to that address
      When they accept the invitation
      Then they join the organization
      And the account's address is unconfirmed
      And the organization still holds no confirmed member

    # EC-02. The sign-up link, not the invitation, is the proof: the log-in door mails it carrying
    # the invitation (invited-new-account.feature) and the account is made from the spent proof.
    @unit
    Scenario: A new account an invitation brought in is confirmed by the sign-up link mailed to its address
      Given a person with no account who opened an invitation mailed to them
      When they open the sign-up link mailed to that address and create their account
      Then the account's address is confirmed

    # EC-03. Whoever made the account before the proof may have added a passkey or a social
    # sign-in; adoption drops them, keeping only the password the reset just set (ADR-220, 6).
    @integration
    Scenario: Completing a mailed password reset confirms the address
      Given an account whose address is unconfirmed, holding a passkey, a social sign-in and a live session
      When the person completes a password reset from the link mailed to that address
      Then the passkey and the social sign-in are gone and the new password is kept
      And the account's address is confirmed
      And the session is ended before the address is confirmed

    # Nurturing tells Customer.io the address is confirmed from user's fact, not from the row.
    @integration
    Scenario: A password reset whose address identity confirmed first still records the email verified fact
      Given an account whose address is unconfirmed
      And identity's projection marks the address confirmed before user is asked to confirm it
      When the person completes a password reset from the link mailed to that address
      Then the account's address is confirmed
      And user's fact outbox holds exactly one email verified fact for the account

    # The row may say confirmed while user never recorded the fact, so the reset still asks user.
    @integration
    Scenario: A password reset of an account already confirmed records the email verified fact
      Given an account whose address is confirmed
      When the person completes a password reset from the link mailed to that address
      Then the reset succeeds
      And user's fact outbox holds exactly one email verified fact for the account

    # The password is already replaced; restating a trait must not turn that into an error.
    @integration
    Scenario: A password reset of a confirmed account succeeds when its email verified restate fails
      Given an account whose address is confirmed
      And user's fact outbox refuses the email verified fact
      When the person completes a password reset from the link mailed to that address
      Then the reset succeeds
      And the account's address stays confirmed

    # EC-22. The password is already replaced when the adoption runs, so a failure cannot be undone:
    # the reset answers an error, nothing is confirmed, and the person asks for a new link.
    @integration
    Scenario: A password reset whose adoption or session ending fails confirms nothing
      Given an account whose address is unconfirmed, holding a passkey and a live session
      When the person completes a password reset and ending its sessions or adopting it fails
      Then the reset answers an error
      And the account's address is unconfirmed

    # EC-04
    @integration
    Scenario: A password reset that is requested but never completed leaves the address unconfirmed
      Given an account whose address is unconfirmed
      When a password reset is requested for it and its link is never opened
      Then the account's address is unconfirmed
      And no sign-in method is removed

    # EC-19. Nothing on a confirmed account predates a proof, so a reset there removes nothing.
    @integration
    Scenario: A completed password reset of a confirmed account keeps every way in
      Given an account whose address is confirmed, holding a passkey and a social sign-in
      When the person completes a password reset from the link mailed to that address
      Then the passkey, the social sign-in and the new password all remain

    # EC-05
    @unit
    Scenario: An SSO sign-in on an organization's verified domain confirms the address
      Given an organization that has verified the domain of an address and signs it in through its SSO connection
      When a person with that address signs in through the connection for the first time
      Then the account's address is confirmed

    @unit
    Scenario: An SSO sign-in whose address identity confirmed first still records the email verified fact
      Given an unconfirmed account on a domain the connection's organization has verified
      And identity's projection marks the address confirmed before user is asked to confirm it
      When the person signs in through the connection for the first time
      Then the account's address is confirmed
      And user's fact outbox holds exactly one email verified fact for the account

    # Better Auth marks the row confirmed itself when a linked provider asserts the address.
    @unit
    Scenario: An SSO arrival at an account the sign-in library already confirmed records the email verified fact
      Given an account on a domain the connection's organization has verified, linked to the connection
      And the sign-in library marked its address confirmed before user was asked to confirm it
      When the person arrives through the connection
      Then the arrival is admitted
      And user's fact outbox holds exactly one email verified fact for the account

    @unit
    Scenario: An SSO arrival at a confirmed account is admitted when its email verified restate fails
      Given an account on a domain the connection's organization has verified, its address confirmed
      And user's fact outbox refuses the email verified fact
      When the person arrives through the connection
      Then the arrival is admitted
      And the account's address stays confirmed

    @unit
    Scenario: An SSO link to an account already confirmed records the email verified fact
      Given an account on a domain the connection's organization has verified, its address confirmed
      When the connection's sign-in resolves to that account and links it
      Then the sign-in links it
      And user's fact outbox holds exactly one email verified fact for the account

    # EC-06
    @unit
    Scenario: An SSO sign-in for an address outside the organization's verified domains leaves it unconfirmed
      Given an organization's SSO connection that signs in an address on a domain the organization has not verified
      When a person with that address signs in through the connection for the first time
      Then the account's address is unconfirmed

    # EC-20. Somebody who made an account on the address before the owner proved it keeps no way
    # in once the organization's directory vouches for the owner (ADR-220 decision 6).
    @unit
    Scenario: An SSO sign-in that confirms an address removes the password and passkeys set before it
      Given an unconfirmed account on an address of an organization's verified domain, holding a password and a passkey
      When the owner of the address signs in through the organization's SSO connection
      Then the account's address is confirmed
      And the password and the passkey are gone
      And the single sign-on link remains

    # EC-21
    @unit
    Scenario: An SSO sign-in leaves a confirmed account's sign-in methods as they were
      Given a confirmed account on an address of an organization's verified domain, holding a password and a passkey
      When its owner signs in through the organization's SSO connection
      Then the password, the passkey and the single sign-on link all remain

    # EC-23. Somebody who registered the address and stayed signed in must not ride the owner's
    # proof into a confirmed account and the organization (sessions roll for 30 days).
    @unit
    Scenario: An SSO sign-in that adopts an account ends its sessions before the organization admits it
      Given an unconfirmed account on an address of an organization's verified domain, holding a password and a live session
      When the owner of the address signs in through the organization's SSO connection
      Then the session is ended before the account is adopted, and so before it is admitted to the organization
      And for a newcomer whose account this sign-in created, any earlier session ends before the sign-in's own is written

    # EC-24
    @unit
    Scenario: An SSO arrival whose adoption fails admits nobody
      Given an unconfirmed account on an address of an organization's verified domain
      When the owner signs in through the organization's SSO connection and the adoption fails
      Then the account is not admitted to the organization

    # EC-26. The adoption commits only after the sessions ended, so a failed ending leaves nothing
    # adopted and the next arrival starts over; ending after the commit would leave it confirmed
    # with nothing left to drop, and the next arrival would admit it with the sessions alive.
    @unit
    Scenario: An SSO arrival whose session ending fails removes nothing and admits nobody
      Given an unconfirmed account on an address of an organization's verified domain, holding a password, a passkey and a live session
      When the owner signs in through the organization's SSO connection and ending the account's sessions fails
      Then the account is not admitted and keeps its password, its passkey and its session
      And the next arrival ends the session, adopts the account and only then admits it

    # EC-27. The sign-in read the address before the adoption ran; an account that holds another
    # address by then is not the one the directory vouched for.
    @unit
    Scenario: An SSO arrival for an account that no longer holds the address admits nobody
      Given an account on an address of an organization's verified domain, signed in through its SSO connection
      When the account holds another address by the time the arrival adopts it
      Then the account is not admitted to the organization
      And its address stays unconfirmed

    # EC-28. The guard checks before the session is written and the adoption ends only the
    # sessions it finds, so the way in a session was minted from is checked again once it is written.
    @integration
    Scenario: A sign-in an adoption overtakes keeps no session from the way in it removed
      Given a stranger signing in with a password or a passkey to an unconfirmed account
      And the owner's proof adopts the account after the sign-in's check and before its session is written
      When the session is written
      Then it is deleted and the sign-in is refused
      And a sign-in no adoption overtakes keeps its session

    # EC-29. A reset ends only the sessions it finds and keeps the account's password row, so a
    # sign-in that checked the replaced password before the reset could write its session after.
    @integration
    Scenario: A sign-in with the password a reset replaced keeps no session
      Given a person signing in with a password, alone or through its second factor
      And a password reset replaces that password after the sign-in checked it and before its session is written
      When the session is written
      Then it is deleted and the sign-in is refused
      And a sign-in with the password the reset set keeps its session

    # EC-31. A challenge reuses the row the password proved at its sign-in's session only for that
    # request and that person; anything else checks the password again before recording a row.
    @integration
    Scenario: A second-factor challenge its own sign-in did not prove checks the password again
      Given a second-factor challenge created with no row saved for its request, or one saved for another person
      When the submitted password does not verify against the person's credential
      Then no challenge companion is written and the sign-in is refused
      And a password that verifies records that person's credential row

    # EC-25. The connection's domain proof vouching for an unconfirmed account used to confirm it in
    # the sign-in's own commit, before the arrival looked, so nothing set before the proof was removed.
    @unit
    Scenario: An SSO link that confirms an unconfirmed account removes every other way in before the link is written
      Given an unconfirmed account holding a password, a passkey, a social link and a live session
      And the connection's verified domain vouches for its address
      When the owner signs in through the connection
      Then the session ends, the password, the passkey and the social link are gone and the address is confirmed
      And all of it happens before the single sign-on link and its session are written

    # EC-32. Once identity has taken an account on, Better Auth reads its ways in from identity's
    # tables, so an adoption that only removes user's rows leaves the stranger's password signing in.
    @integration
    Scenario: A reset that adopts an account identity has taken on leaves identity serving only the new password
      Given an unconfirmed account identity has taken on, whose password and provider link identity serves
      When a password reset on its address completes
      Then identity is asked, after the adoption, to retire every way in but the password the reset set
      And the account's sessions end again, whatever the adoption removed

    # EC-33. The address is confirmed last: a retirement that stops leaves it unconfirmed, so the
    # next proof runs the adoption and the retirement again from the account as it stands.
    @unit
    Scenario: An SSO link that adopts an account identity has taken on confirms the address only once identity retired what the adoption removed
      Given an unconfirmed account identity has taken on, whose password identity serves
      And the connection's verified domain vouches for its address
      When the owner signs in through the connection
      Then identity is asked, after the adoption and before the link is written, to retire every way in but that link
      And the address is confirmed only after identity answers that it retired them all
      And the account's sessions end again, whatever the adoption removed

    # EC-34. No durable record of what the adoption removed: the account stays unconfirmed until the
    # retirement finishes, and an unconfirmed account is adopted again by every proof (ADR-220 v13).
    @unit
    Scenario: A proof whose ways in identity cannot retire leaves the account unconfirmed, and its retry finishes them
      Given an unconfirmed account identity has taken on
      When the owner's reset, SSO link or SSO arrival adopts it and identity cannot retire the ways in it removed
      Then the reset fails, the sign-in is refused or the arrival admits nobody
      And the account's address is unconfirmed, so gated doors refuse it
      And the next proof adopts it and asks identity again, and only then confirms the address

    # EC-35
    @unit
    Scenario: An SSO arrival that adopts an account identity has taken on retires its ways in before admitting it
      Given an unconfirmed account identity has taken on, holding a password and a live session
      When the owner of the address signs in through the organization's SSO connection
      Then identity retires every way in but the link this sign-in wrote, then the sessions end, then the account is admitted
      And when identity cannot retire them the account is not admitted and its address stays unconfirmed

    # EC-37. Ending the sessions again only when the run dropped something let a retry, which drops
    # nothing more, skip the ending a failed first run never finished (ADR-220 v14).
    @unit
    Scenario: A proof whose second session ending fails ends the sessions on its retry
      Given an unconfirmed account a reset, an SSO link or an SSO arrival adopted
      When ending its sessions after the adoption fails
      Then nothing is confirmed and the reset fails, the sign-in is refused or the arrival admits nobody
      And the next proof ends the account's sessions after its adoption, though it removes nothing more, before confirming

    # EC-39. The SSO link's proof vouches on a proved domain alone; an arrival that admitted nobody
    # on a connection not live yet left a stranded retirement unfinished until it went live.
    @unit
    Scenario: An SSO link whose retirement was unfinished is finished by its arrival on a connection not live yet
      Given an unconfirmed account whose password identity serves, on a domain a connection proved but has not activated
      When the owner signs in through that connection
      Then the arrival adopts it, retires its ways in and confirms the address
      And it admits nobody to the organization

    # EC-38. Two arrivals through two links of one unconfirmed account would each keep its own link
    # and delete the other's, leaving the account with neither (ADR-220 v14).
    @unit @integration
    Scenario: A competing arrival whose vouching link another adoption removed deletes nothing
      Given an unconfirmed account holding two single sign-on links on an organization's verified domain
      When an arrival through the first adopts it, removing the second
      And an arrival through the second link then asks to adopt it
      Then the second adoption deletes nothing and answers that its link is gone
      And the second arrival admits nobody, and the first arrival's link stays

    # EC-36. Changing the address clears its confirmation; a sign-in through the link written for the
    # old address proves the old one, so only the address the provider asserted in this sign-in counts.
    @unit
    Scenario: An SSO sign-in confirms only the address its provider asserted in that sign-in
      Given a person whose single sign-on link on an organization's verified domain was written for one address
      And they changed their account's address to another address on that domain, which left it unconfirmed
      When they sign in again through that link and the provider asserts the first address
      Then they are admitted as before
      And the account's address is unconfirmed and no sign-in method is removed
      And a sign-in whose provider asserts the account's own address, in any case, confirms it

    # EC-07
    @unit
    Scenario: A person created by an organization's SCIM directory is confirmed
      Given an organization whose SCIM directory provisions people on a domain it has verified
      When the directory creates a person with an address on that domain that holds no account
      Then the account's address is confirmed

    # EC-08
    @unit
    Scenario: A SCIM change to a person the directory did not create leaves their confirmation as it was
      Given an account created by signing up with a password, whose address is unconfirmed
      When the organization's SCIM directory links to that account and changes its name
      Then the account's address is unconfirmed

    # EC-14
    @unit
    Scenario: A person the SCIM directory creates outside the organization's verified domains stays unconfirmed
      Given an organization whose SCIM directory provisions people
      When the directory creates a person with an address on a domain the organization has not verified
      Then the account's address is unconfirmed

  Rule: A signed-in unconfirmed person confirms in place
    # Bound to identity's own-address ceremony (ruled: reuse, no second path); the link is its
    # 15-minute PKCE ceremony, so ADR-220's one-hour constant awaits the same edit.

    # EC-09
    @unit
    Scenario: A signed-in unconfirmed person can ask for a confirmation link
      Given a person signed in to an account whose address is unconfirmed
      When they ask for a confirmation link
      Then a confirmation link that lasts fifteen minutes is mailed to their address

    # EC-10
    @unit
    Scenario: Opening the link confirms the address in place and keeps every sign-in method
      Given a person signed in to an unconfirmed account with a password, a social sign-in and a passkey
      And a confirmation link mailed to them while they were signed in
      When they open the link
      Then the account's address is confirmed
      And the password, the social sign-in and the passkey all still sign them in
      And their current session stays signed in

    # EC-11
    @unit
    Scenario: Opening the same confirmation link twice leaves the same confirmed account
      Given a person signed in to an unconfirmed account with a password and a passkey
      And a confirmation link mailed to them while they were signed in
      When they open the link twice
      Then the account's address is confirmed
      And the account holds the same sign-in methods and passkeys as after the first opening

    # EC-12
    @unit
    Scenario: An expired confirmation link is refused and confirms nothing
      Given a person signed in to an account whose address is unconfirmed
      And a confirmation link mailed to them more than fifteen minutes ago
      When they open the link
      Then the link is refused as expired
      And the account's address is unconfirmed

    # EC-13
    @unit
    Scenario: A confirmation link minted for another person's address is refused and confirms nothing
      Given a person signed in to an account whose address is unconfirmed
      And a live confirmation link mailed to a different person's address
      When the signed-in person opens that link
      Then the link is refused
      And neither account's address changes

    # EC-15. An account born without an address record (a social or SSO arrival) still gets a link.
    @unit
    Scenario: A signed-in unconfirmed person whose address carries no confirmation record is mailed a link all the same
      Given a person signed in through a social sign-in to an account whose address is unconfirmed
      And no confirmation record exists for that address
      When they ask for a confirmation link and open it
      Then the account's address is confirmed
      And the social sign-in still signs them in

    # EC-16. Identity takes a person's history on in passes; one who has signed in is past the
    # pass's hold, so asking for a link takes that one person on first (ADR-220 v3).
    @unit
    Scenario: A signed-in unconfirmed person whose history identity has not taken on yet is mailed a link that works
      Given a person signed in with a password to an account whose address is unconfirmed
      And identity has not taken on that person's sign-in history yet
      When they ask for a confirmation link and open it
      Then the account's address is confirmed
      And the password still signs them in

    # EC-30. Each api process holds its latch answer for a minute; the one that took the person on
    # forgets it, the one the link lands on may still hold the answer read before.
    @unit
    Scenario: The link works on another api process that read the person as not taken on a moment before
      Given a person signed in with a password to an account whose address is unconfirmed
      And another api process read, a moment ago, that identity has not taken that person on
      When they ask for a confirmation link and open it on that other process
      Then the account's address is confirmed

    # EC-17
    @unit
    Scenario: Asking for a link does not take on a person an operator has held back from identity
      Given a person signed in to an account whose address is unconfirmed
      And an operator has held that person back from identity's sign-in
      When they ask for a confirmation link
      Then no link is mailed
      And identity still has not taken that person on

    # EC-18. The own-address request mails an unproved address, so it carries the hour's budget
    # the resend carries (identity's CONFIRMATION_MAILS_PER_HOUR).
    @unit
    Scenario: Asking for confirmation links past the hour's budget is refused and mails nothing
      Given a person signed in to an account whose address is unconfirmed
      And they have used up the hour's confirmation mails
      When they ask for a confirmation link
      Then the request is refused as rate limited
      And no link is mailed
