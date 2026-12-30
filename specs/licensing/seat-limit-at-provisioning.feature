Feature: A directory or a first single sign-on never takes a full seat the licence did not sell

  # Ruling (2026-10-09): past the licence's full member seats, an SSO first sign-in
  # or a SCIM create admits the person as a Lite Member; past the Lite Member seats
  # too, the person is held pending (no access, shown to admins). Invitations are
  # refused at the limit (enforcement-members.feature); provisioning is not, because
  # the person already exists in the customer's directory and a refusal loses them.
  # An interactive arrival held pending or admitted Lite opens a seat request, and a held
  # person reads a waiting screen instead of onboarding: modules/organization/specs/seat-requests.feature.

  Background:
    Given an organization on a signed Enterprise licence
    And a single sign-on connection on that organization with a SCIM token

  Rule: within the seats, provisioning admits a full member

    @integration
    Scenario: A SCIM create within the seats admits a full member
      Given the licence covers more full member seats than are in use
      When the directory creates "within@acme.example"
      Then the directory is answered that the user was created
      And "within@acme.example" is a full member of the organization

  Rule: past the full member seats, the person is admitted as a Lite Member

    @integration
    Scenario: A SCIM create past the seats is admitted, not refused
      Given every full member seat the licence covers is in use
      When the directory creates "over@acme.example"
      Then the directory is answered that the user was created
      And "over@acme.example" is a member of the organization without a full seat

    @integration
    Scenario: A SCIM create past the full seats is admitted as a Lite Member
      Given every full member seat the licence covers is in use
      And a Lite Member seat is free
      When the directory creates "lite@acme.example"
      Then "lite@acme.example" is a Lite Member of the organization
      And "lite@acme.example" can sign in with Lite Member permissions

    @integration @unimplemented
    Scenario: A first single sign-on past the seats is admitted as a Lite Member
      Given every full member seat the licence covers is in use
      And a Lite Member seat is free
      And the connection admits new arrivals automatically
      When "arrival@acme.example" signs in through the connection for the first time
      Then the sign-in succeeds
      And "arrival@acme.example" is a Lite Member of the organization

    # The older automatic join, for an organization that names its email domain rather than
    # owning a connection, admits a brand-new account before any connection is asked. It wrote
    # a full membership with no seat check, so on an organization that has both, a new person
    # took a full seat past the licence and the connection then found them already a member.
    @unit
    Scenario: A new account joined by its email domain past the seats is admitted as a Lite Member
      Given every full member seat the licence covers is in use
      And a Lite Member seat is free
      And the organization admits everybody with an "acme.example" address automatically
      When "domain-joiner@acme.example" signs up for the first time
      Then "domain-joiner@acme.example" is a Lite Member of the organization
      And "domain-joiner@acme.example" holds an organization-wide Viewer grant

    @integration @unimplemented
    Scenario: A directory asserting the admin role past the seats takes no full seat
      Given every full member seat the licence covers is in use
      And the directory maps "over-admin@acme.example" to a group holding the admin role
      When the directory creates "over-admin@acme.example"
      Then "over-admin@acme.example" is a Lite Member of the organization
      And "over-admin@acme.example" holds no admin permission

    @integration @unimplemented
    Scenario: Open invitations count toward the seats provisioning may fill
      Given the organization's members and open full seat invitations use every full member seat
      When the directory creates "invited-full@acme.example"
      Then "invited-full@acme.example" is a Lite Member of the organization

  Rule: an organization may land every directory arrival on a Lite Member seat

    # A directory sync can push hundreds of people at once. While full seats are free each takes
    # one, so the seats the customer bought for builders fill with readers by accident. The
    # organization setting "Seat for new directory members" is Full (the default, and the value
    # every existing organization keeps) or Lite. Lite lands SCIM creates and first single sign-ons
    # on a Lite Member seat; an admin promotes whoever needs to build. A directory group that
    # asserts the admin role is a deliberate choice and still takes a full seat while one is free.

    @unit
    Scenario: The directory seat defaults to Full
      Given an organization that never chose a seat for new directory members
      When an admin reads the organization's settings
      Then the seat for new directory members is Full

    @integration
    Scenario: A SCIM create lands on a Lite Member seat when the organization chose Lite
      Given the licence covers more full member seats than are in use
      And the organization's seat for new directory members is Lite
      When the directory creates "reader@acme.example"
      Then the directory is answered that the user was created
      And "reader@acme.example" is a Lite Member of the organization

    @integration
    Scenario: An admin chooses Lite for new directory members through the REST API
      Given an organization API key with permission to manage the organization
      When it sets the seat for new directory members to Lite
      Then the organization's settings read the seat for new directory members as Lite
      And the next SCIM create lands on a Lite Member seat

    @integration
    Scenario: An unknown seat for new directory members is refused
      Given an organization API key with permission to manage the organization
      When it sets the seat for new directory members to "ADMIN"
      Then the request is refused as invalid
      And the seat for new directory members is unchanged

    @unit
    Scenario: A first single sign-on lands on a Lite Member seat when the organization chose Lite
      Given the licence covers more full member seats than are in use
      And the organization's seat for new directory members is Lite
      And the connection admits new arrivals automatically
      When "arrival@acme.example" signs in through the connection for the first time
      Then "arrival@acme.example" is a Lite Member of the organization

    @unit
    Scenario: A Lite directory seat with no Lite Member seat left holds the person pending
      Given the organization's seat for new directory members is Lite
      And every Lite Member seat the licence covers is in use
      When the directory creates "waiting@acme.example"
      Then "waiting@acme.example" is held pending with no access to the organization

    # The person waits for a Lite Member seat. The seat hold check gives freed full seats to the
    # people waiting for one, so it passes over them; an admin who enables them gives them the
    # Lite Member seat, and promotes them if they need to build.
    @unit
    Scenario: A first single sign-on held for a Lite Member seat waits for a Lite Member seat
      Given the organization's seat for new directory members is Lite
      And every Lite Member seat the licence covers is in use
      And the connection admits new arrivals automatically
      When "lite-waiting@acme.example" signs in through the connection for the first time
      Then "lite-waiting@acme.example" is held pending, waiting for a Lite Member seat

    @integration
    Scenario: A freed full seat never goes to a person held for a Lite Member seat
      Given the organization's seat for new directory members is Lite
      And "lite-waiting@acme.example" arrived through the directory and is held pending for want of a Lite Member seat
      When a full member seat frees and the hourly seat hold check runs
      Then "lite-waiting@acme.example" is still held pending with no access to the organization
      And the freed full member seat stays free

    @unit
    Scenario: A directory group asserting the admin role still takes a free full seat
      Given the organization's seat for new directory members is Lite
      And a full member seat is free
      When the directory creates a person it maps to a group holding the admin role
      Then the person is an admin of the organization

    @unit
    Scenario: A Lite directory seat leaves joins by email domain and approved requests alone
      Given the organization's seat for new directory members is Lite
      And a full member seat is free
      When "colleague@acme.example" joins by a verified email domain or an approved join request
      Then "colleague@acme.example" lands on the seat chosen for people who join

    @unit
    Scenario: A Lite directory seat leaves a Developer joiner seat alone
      Given the organization's seat for new directory members is Lite
      And the seat for people who join is Developer
      When "dev@acme.example" signs in through the connection for the first time
      Then "dev@acme.example" holds a Developer seat

    @integration
    Scenario: An admin chooses the seat for new directory members on the authentication settings
      Given I manage an organization
      When I open the authentication settings
      Then I see the seat for new directory members set to Full
      When I choose Lite and save
      Then the organization's seat for new directory members is Lite

    @integration
    Scenario: A saved seat for new directory members holds without a reread
      Given I manage an organization whose seat for new directory members is Full
      When I choose Lite and save
      Then the page holds Lite as the saved seat even if reading it again fails

    @integration
    Scenario: A seat for new directory members that could not be read offers Retry
      Given I manage an organization
      And the seat for new directory members cannot be read
      When I open the authentication settings
      Then I see that the setting could not be read, with Retry
      When I press Retry
      Then the setting is read again

  Rule: a Lite Member seat holds an organization-wide Viewer grant however the person arrives

    # Ruling (Alex, 2026-10-09): an SSO arrival or an approved join request given a Lite Member
    # seat holds the organization-wide Viewer grant a SCIM create gives; a held person holds none.

    @unit
    Scenario: A first single sign-on given a Lite Member seat holds the organization-wide Viewer grant
      Given every full member seat the licence covers is in use
      And a Lite Member seat is free
      And the connection admits new arrivals automatically
      When "arrival@acme.example" signs in through the connection for the first time
      Then "arrival@acme.example" holds an organization-wide Viewer grant

    @unit
    Scenario: An approved join request given a Lite Member seat holds the organization-wide Viewer grant
      Given every full member seat the licence covers is in use
      And a Lite Member seat is free
      When an admin approves the join request of "joiner@acme.example"
      Then "joiner@acme.example" is a Lite Member of the organization
      And "joiner@acme.example" holds an organization-wide Viewer grant

    @unit @integration
    Scenario: An admin who enables a person held for a Lite Member seat gives them the organization-wide Viewer grant
      Given "held@acme.example" is held pending for a Lite Member seat
      And a Lite Member seat is free
      When an admin enables "held@acme.example"
      Then "held@acme.example" is an enabled Lite Member of the organization
      And "held@acme.example" holds an organization-wide Viewer grant

    @unit
    Scenario: An arrival held pending for want of any seat is given no grant
      Given every full member seat and every Lite Member seat the licence covers is in use
      When "late@acme.example" arrives by single sign-on or an approved join request
      Then "late@acme.example" holds no grant in the organization

    @unit
    Scenario: A new account joined by its email domain with no seat left is held with no grant
      Given every full member seat and every Lite Member seat the licence covers is in use
      And the organization admits everybody with an "acme.example" address automatically
      When "domain-late@acme.example" signs up for the first time
      Then "domain-late@acme.example" is held pending in the organization
      And "domain-late@acme.example" holds no grant in the organization

    # A Lite Member's admission can be left unfinished (the grant beside the row did not land).
    # The next sign-in through a connection finishes it with the grant the seat is worth.
    @unit
    Scenario: A Lite Member's unfinished admission is resumed with the Viewer grant, never a full one
      Given "unfinished@acme.example" holds a Lite Member seat whose grant has not landed yet
      When "unfinished@acme.example" signs in through the connection again
      Then "unfinished@acme.example" holds an organization-wide Viewer grant
      And "unfinished@acme.example" holds no full member grant

  Rule: directory group grants never exceed the seat the person holds

    # Ruling (2026-10-09, R2): with directory group grants on, a person on a Lite or pending row
    # holds group grants capped to what a Lite Member may do, until a full seat is free.

    @unit
    Scenario: A directory group granting admin past the seats is capped to Lite Member permissions
      Given directory group grants are on
      And "capped@acme.example" holds a Lite Member seat because every full member seat is in use
      When the directory maps "capped@acme.example" to a group holding the admin role
      Then "capped@acme.example" holds only Lite Member permissions

    # Ruling (Alex, 2026-10-09): a member's access listing marks each grant the seat narrows.
    @unit
    Scenario: Admins see that a group grant is capped for want of a full seat
      Given directory group grants are on
      And "capped@acme.example" holds a group grant capped for want of a full seat
      When an admin reads the access of "capped@acme.example"
      Then the group grant is marked as capped by the seat

    @integration @unimplemented
    Scenario: The members screen badges a grant capped by the seat
      Given "capped@acme.example" holds a group grant capped for want of a full seat
      When an admin opens "capped@acme.example" from the organization's members
      Then the group grant shows a "Capped by seat" badge

    @unit
    Scenario: A capped group grant lifts once a full seat frees
      Given directory group grants are on
      And "capped@acme.example" holds a group grant capped for want of a full seat
      When a full member seat frees and "capped@acme.example" is given it
      Then "capped@acme.example" holds the group grant's admin permissions

  Rule: past every full and Lite Member seat, the person is held pending

    @integration
    Scenario: A SCIM create past every full and Lite Member seat is held pending
      Given every full member seat and every Lite Member seat the licence covers is in use
      When the directory creates "overflow@acme.example"
      Then the directory is answered that the user was created
      And "overflow@acme.example" is held pending with no access to the organization
      And admins see "overflow@acme.example" among the organization's members

    @integration @unimplemented
    Scenario: A first single sign-on past every seat is held pending
      Given every full member seat and every Lite Member seat the licence covers is in use
      And the connection admits new arrivals automatically
      When "late@acme.example" signs in through the connection for the first time
      Then "late@acme.example" is held pending with no access to the organization

  Rule: error paths never refuse the person and never overfill the seats

    @integration @unimplemented
    Scenario: Two creates racing for the last seat do not both take it
      Given exactly one full member seat is free
      When the directory creates "first@acme.example" and "second@acme.example" at the same moment
      Then exactly one of them is a full member
      And the other is a Lite Member of the organization

    @integration
    Scenario: A retried create past the seats does not promote the person
      Given every full member seat the licence covers is in use
      And the directory created "retry@acme.example" as a Lite Member
      When the directory sends the same create again
      Then "retry@acme.example" is still a Lite Member of the organization
