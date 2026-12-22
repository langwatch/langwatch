Feature: Seat requests when an organization is over its seat limit
  A person who arrives asking for a full seat the organization has no room for opens a seat
  request, and so does a Lite Member who presses Request access where a full seat was needed. Administrators and Billing members are told, in the product and by mail, and approve
  it in the way the organization pays. Rulings R1, R2, R4, R5 and R6 of the seat-requests design.

  Background:
    Given an organization with an administrator "Ada Admin" and a Billing member "Bill Payer"

  Rule: an interactive arrival that wanted a full seat and did not get one opens a request
    A directory (SCIM) create and an accepted invitation never pass through admission, so they open none.

    @unit
    Scenario: An arrival held pending opens a seat request
      Given every full member seat and every Lite Member seat is in use
      When "late@acme.example" arrives by single sign-on asking for a full seat
      Then "late@acme.example" is held pending with no access
      And an open seat request names "late@acme.example"

    @unit
    Scenario: An arrival admitted as a Lite Member for want of a full seat opens a seat request
      Given every full member seat is in use
      And a Lite Member seat is free
      When "lite@acme.example" arrives by single sign-on asking for a full seat
      Then "lite@acme.example" is a Lite Member with access
      And an open seat request names "lite@acme.example"

    @unit
    Scenario: An arrival given the full seat it asked for opens no request
      Given a full member seat is free
      When "fits@acme.example" arrives by single sign-on asking for a full seat
      Then no seat request names "fits@acme.example"

    @unit
    Scenario: A Developer arrival never opens a seat request
      Given every full member seat and every Lite Member seat is in use
      When "dev@acme.example" arrives asking for a Developer seat
      Then no seat request names "dev@acme.example"

    @unit
    Scenario: A second arrival of the same person does not open a second request
      Given every full member seat and every Lite Member seat is in use
      And "late@acme.example" has an open seat request
      When "late@acme.example" signs in again
      Then exactly one seat request names "late@acme.example"

    @unit
    Scenario: A held person whose seat request failed to open gets one when they arrive again
      Given every full member seat and every Lite Member seat is in use
      And "late@acme.example" was held pending but their seat request could not be opened
      When "late@acme.example" signs in again
      Then an open seat request names "late@acme.example"

    @unit
    Scenario: A member an admin moved to Lite is not turned into a seat request
      Given "lite@acme.example" holds a Lite Member seat with no seat request on file
      When "lite@acme.example" signs in again
      Then no seat request is opened for them and no administrator is mailed

    @unit
    Scenario: Arriving again never reopens a seat request that was answered
      Given every full member seat and every Lite Member seat is in use
      And "late@acme.example" is held pending and their seat request was declined
      When "late@acme.example" signs in again
      Then no open seat request names "late@acme.example"

  Rule: a sign-in the identity provider refused is answered without naming anyone

    @unit
    Scenario: A refused sign-in that would be held pending opens a seat request flagged as refused
      Given arrivals join on a full Member seat and every full member seat is in use
      And whether or not a Lite Member seat is free, since the arrival would be held or left Lite
      When the identity provider "okta" refuses "late@acme.example"
      Then the refusal is answered "seat_limit"
      And an open seat request names "late@acme.example" as refused by "okta"

    @unit
    Scenario: A refused sign-in with a seat free records an identity provider notice
      Given a full member seat is free, or arrivals join on a Developer seat, which is its own
      When the identity provider "okta" refuses "nobody@acme.example"
      Then the refusal is answered "refused"
      And no seat request names "nobody@acme.example"
      And an identity provider refusal notice names "nobody@acme.example"

    @unit
    Scenario: Refused sign-ins stop opening requests and mailing past a daily cap
      Given every full member seat and every Lite Member seat is in use
      And 20 different addresses were refused by the identity provider today
      When the identity provider refuses one more address
      Then the refusal is still answered "seat_limit"
      But no seat request opens for it and no administrator is mailed about it

  Rule: approving gives the full seat the person asked for

    @unit
    Scenario: Approving a held person on a free seat enables them as a full member
      Given "late@acme.example" is held pending with an open seat request
      And a full member seat is free
      When an administrator approves the seat request
      Then "late@acme.example" is a full member with access
      And the seat request is approved

    @unit
    Scenario: Approving a Lite Member changes their seat to a full member
      Given "lite@acme.example" is a Lite Member with an open seat request
      And a full member seat is free
      When an administrator approves the seat request
      Then "lite@acme.example" is a full member with access

    @unit
    Scenario: Approving a refused sign-in with no membership invites the address as a full member
      Given "late@acme.example" has an open seat request from a refused sign-in and no membership
      And a full member seat is free
      When an administrator approves the seat request
      Then a full member invitation is created for "late@acme.example"

    @unit
    Scenario: Approving with no full member seat free is refused with the seat-limit code
      Given "late@acme.example" is held pending with an open seat request
      And every full member seat is in use
      When an administrator approves the seat request
      Then the approval refuses with member_seat_limit_reached
      And the seat request stays open

    @unit
    Scenario: A seat change that waits too long for the seat lock asks to try again
      Given another seat change holds the organization's seat lock for the whole wait
      When a seat change gives up waiting for it
      Then it refuses with seat_change_busy, a retryable 409
      And the message says "Another seat change is in progress. Try again in a moment."

    @integration
    Scenario: Two approvals for the last free full seat at once: exactly one wins
      Given "first@acme.example" and "second@acme.example" are each held pending with an open seat request
      And exactly one full member seat is free
      When two administrators approve the two requests at the same moment
      Then exactly one of them becomes a full member with access
      And the other approval refuses with member_seat_limit_reached
      And that other seat request stays open

    @integration
    Scenario: Seat changes on many organizations at once never starve the connection pool
      Given eight organizations each start a seat change at the same moment
      And the server has only two database connections
      When each seat change counts its seats and writes in its own transaction
      Then every seat change completes

    @integration
    Scenario: A seat lease taken through the organization Api holds off the organization's own seat writes
      Given a directory admission took the organization's seat lease through the organization Api
      When an organization seat change starts while that lease is held
      Then the seat change waits until the directory admission releases the lease

    @integration
    Scenario: Renewing a seat lease extends only the holder's own lease
      Given a directory admission holds the organization's seat lease
      When a different holder renews the lease
      Then the lease's expiry does not move
      When the directory admission renews the lease
      Then the lease's expiry moves out by the lease time

    @integration
    Scenario: A seat change whose lease was taken over writes nothing
      Given a seat change holds the organization's seat lease
      And its lease expires while it is still counting seats
      And a second seat change takes the lease and writes
      When the first seat change is about to write its seat
      Then it is refused with "seat_change_busy"
      And only the second seat change's write landed

    @unit
    Scenario: An approval whose seat never landed is reopened
      Given an administrator approved a held person's seat request an hour ago
      And the approval stopped before the seat was given
      When an administrator lists the open seat requests
      Then the request is open again
      And the person is still held

    @unit
    Scenario: An approval still giving its seat is left alone
      Given an administrator approved a held person's seat request a minute ago
      And the seat is not given yet
      When an administrator lists the open seat requests
      Then the request is not on the list

    @unit
    Scenario: An approval whose seat landed but was never marked is settled, not reopened
      Given an administrator approved a held person's seat request
      And the person was enabled as a full member
      But the approval could not mark the seat as given
      When an administrator lists the open seat requests an hour later
      Then the request stays approved and is marked as given

    @unit
    Scenario: An approval whose invitation went out but was never marked is settled, not reopened
      Given an administrator approved the seat request of a refused sign-in with no membership
      And the approval invited the address as a full member
      But the approval could not mark the seat as given
      When an administrator lists the open seat requests an hour later
      Then the request stays approved and is marked as given

    @unit
    Scenario: A directory admission whose lease was taken over writes no membership
      Given a directory admission holds the organization's seat lease through the organization Api
      And the lease went to another seat change before the membership write
      When the admission is about to write the membership
      Then it is refused with "seat_change_busy"
      And the admission still releases its own lease

    @integration
    Scenario: Two single sign-on arrivals for the last free full seat at once: exactly one gets it
      Given exactly one full member seat is free
      When "first@acme.example" and "second@acme.example" arrive by single sign-on at the same moment asking for a full seat
      Then exactly one of them is a full member
      And the other is a Lite Member

    @unit
    Scenario: An approval that cannot hand its claim back retries, then fails as an infrastructure error
      Given "late@acme.example" is held pending with an open seat request
      And every full member seat is in use
      When an administrator approves the seat request and reopening the request fails once
      Then the approval refuses with member_seat_limit_reached
      And the seat request stays open
      But when reopening keeps failing, the approval fails with an infrastructure error naming both failures

    @unit
    Scenario: Approving the request of a member who has since left invites nobody and buys no seat
      Given "lena@acme.example" asked for access as a Lite Member and has since left the organization
      And the organization pays per seat through a live Stripe subscription with every full seat in use
      When an administrator approves with a seat
      Then the approval refuses with seat_request_not_found
      And no invitation is created, no seat is bought and the request is closed

    @unit
    Scenario: Removing a member closes their open seat request
      Given "lena@acme.example" is a Lite Member with an open seat request
      When an administrator removes her from the organization
      Then no open seat request names "lena@acme.example"

    @unit
    Scenario: Promoting a member to a full seat from the role editor closes their seat request
      Given "lena@acme.example" is a Lite Member with an open seat request
      And a full member seat is free
      When an administrator changes her role to Member in the role editor
      Then no open seat request names "lena@acme.example"
      And her request reads "approved"

    @unit
    Scenario: Approving a seat request that is not open is refused
      When an administrator approves a seat request that does not exist
      Then the approval refuses with seat_request_not_found

    @unit
    Scenario: An approval and a decline of the same request never both act
      Given "late@acme.example" is held pending with an open seat request
      When one administrator declines it while another approves it
      Then only the first to close the request acts
      And the other is refused with seat_request_not_found

    @unit
    Scenario: Declining closes the request and leaves the membership as it is
      Given "late@acme.example" is held pending with an open seat request
      When an administrator declines the seat request
      Then the seat request is declined
      And "late@acme.example" is still held pending with no access

    @unit
    Scenario: A person without the seat request permission cannot approve
      Given a member who holds no seatRequests:manage permission
      When they approve a seat request
      Then the approval refuses with permission_denied

  Rule: the approval path follows how the organization pays

    @unit
    Scenario: A live Stripe seat subscription approves through the seats upgrade
      Given the organization pays per seat through a live Stripe subscription
      When an administrator lists the open seat requests
      Then the approval path is "stripe_seats" from the current seats to one more

    @unit
    Scenario: A free or non-seat self-serve plan approves by upgrading the plan
      Given the organization is on the free plan
      When an administrator lists the open seat requests
      Then the approval path is "upgrade_plan" to the subscription settings

    @unit
    Scenario: An account-managed cloud plan approves by contacting LangWatch
      Given the organization is on a negotiated licence on LangWatch Cloud
      When an administrator lists the open seat requests
      Then the approval path is "contact_sales" naming the organization and one more seat

    @unit
    Scenario: An Enterprise subscription billed outside Stripe approves by contacting LangWatch
      Given the organization holds an Enterprise subscription with no Stripe seat billing
      When an administrator lists the open seat requests
      Then the approval path is "contact_sales"

    @unit
    Scenario: A self-hosted Growth licence approves by buying more licence seats
      Given a self-hosted deployment on a Growth licence
      When an administrator lists the open seat requests
      Then the approval path is "upgrade_licence"
      And it links to the licence settings page, where the licence buys more seats

    @unit
    Scenario: Any other self-hosted licence approves by contacting LangWatch
      Given a self-hosted deployment on an Enterprise licence
      When an administrator lists the open seat requests
      Then the approval path is "contact_sales"

    @unit
    Scenario: An organization with a full seat already free approves directly
      Given a full member seat is free
      When an administrator lists the open seat requests
      Then the approval path says a seat is free

    @integration
    Scenario: Approve with a seat free approves at once
      Given a full member seat is free
      When an administrator presses Approve on a seat request
      Then the request is approved without opening the seats upgrade

    @integration
    Scenario: Approve on a live Stripe seat subscription adds the seat, then approves
      Given the approval path is "stripe_seats" from 5 seats to 6 and no full seat is free
      When an administrator presses "Approve and add a seat"
      Then the request is approved with a seat in one call, with no seats upgrade dialog
      And the seat totals and the open requests are read again

    @integration
    Scenario: A failed seat expansion approves nothing
      Given the approval path is "stripe_seats" and no full seat is free
      When an administrator presses "Approve and add a seat" and adding the seat fails
      Then an error says the seat could not be added
      And no approval is announced

    @unit
    Scenario: Sales hear about a seat request from an account-managed organization once
      Given the organization is on a negotiated licence on LangWatch Cloud
      When "late@acme.example" opens a seat request twice
      Then the sales channel is told about the seat request once

    @unit
    Scenario: Sales still hear about a seat request whose notice could not be recorded
      Given the organization is on a negotiated licence on LangWatch Cloud
      And the access notice log is unavailable
      When "late@acme.example" opens a seat request
      Then the seat request is open
      And the sales channel is told about the seat request

  Rule: administrators and Billing members are mailed about each person at once
    Organizations see few of these a day, and each one says an employee wants LangWatch, so there
    is no digest; the only limit is one notice per person, kind and day.

    @unit
    Scenario: The first notice of the day is mailed at once to administrators and Billing members
      When "late@acme.example" opens a seat request
      Then "Ada Admin" and "Bill Payer" are mailed about "late@acme.example" at once

    @unit
    Scenario: Each person's notice is mailed at once
      Given a seat request mail about "first@acme.example" went out an hour ago
      When "second@acme.example" opens a seat request
      Then "Ada Admin" and "Bill Payer" are each mailed about "second@acme.example" at once
      And no mail groups the two people together

    @unit
    Scenario: A seat request mail goes out without a link when no public origin is set
      Given the deployment has no public origin configured
      When a seat request mail is sent
      Then it still goes out, without the "Review the request" button

    @unit
    Scenario: A notice whose mail reached nobody is retried by the next arrival that day
      Given "late@acme.example" opened a seat request and no mail about it could be sent
      And the same holds when there was no administrator or Billing member with an address to mail
      When "late@acme.example" arrives again the same day
      Then "Ada Admin" and "Bill Payer" are mailed about "late@acme.example"

    @unit
    Scenario: A notice that reached one recipient is not mailed again that day
      Given a seat request mail about "late@acme.example" reached "Bill Payer" but bounced for "Ada Admin"
      When "late@acme.example" arrives again the same day
      Then no second mail goes out about "late@acme.example"

    @unit
    Scenario: A Lite joiner waiting for a full seat is mailed about once
      Given "lena@acme.example" joined through the company domain as a Lite Member
      And she holds an open seat request for a full seat
      When the administrators are told she joined
      Then they get the seat request mail about her
      And no "joined automatically" mail goes out about her

    @unit
    Scenario: A joiner with a full seat still gets the joined automatically mail
      Given "mel@acme.example" joined through the company domain on a full seat
      When the administrators are told she joined
      Then the "joined automatically" mail goes out about her

    @unit
    Scenario: The same person is noticed at most once a day per kind
      When "late@acme.example" is refused by the identity provider three times in a day
      Then one identity provider refusal notice names "late@acme.example"

    @unit
    Scenario: The seat request mail says when the identity provider also refused the person
      When "late@acme.example" opens a seat request from a sign-in "okta" refused
      Then the mail says to assign them to the LangWatch app in Okta

    @unit
    Scenario: Each mail names the person in its heading and subject
      When "Gus Growth" opens a seat request
      Then the mail's heading says "Gus Growth is waiting for a seat" and its subject starts with it
      When "gus@acme.example" without a name is refused by Okta
      Then the mail's heading and subject say "gus@acme.example tried to sign in to LangWatch"

  Rule: a person with a membership but no access is told why instead of being onboarded

    @unit
    Scenario: A held person reads the administrators and Billing members to contact
      Given "late@acme.example" is held pending with an open seat request
      When "late@acme.example" reads their held memberships
      Then the organization is answered as over its seat limit
      And the contacts are "Ada Admin" then "Bill Payer"

    @unit
    Scenario: A person whose request was declined is told an administrator turned off their access
      Given "late@acme.example" had their seat request declined
      When "late@acme.example" reads their held memberships
      Then the organization is answered as access turned off

    @integration
    Scenario: The waiting screen names who to contact instead of onboarding
      Given "late@acme.example" is held pending with an open seat request
      When "late@acme.example" lands with no active organization
      Then they read "Your organization is over its seat limits. Please contact an administrator to approve your access:"
      And they see each contact's name and email address

    @integration
    Scenario: Administrators see seat requests beside join requests
      Given "late@acme.example" has an open seat request
      When an administrator opens the requests on the Users page
      Then the seat request is listed with Approve and Decline

  Rule: a Lite Member refused for want of a full seat asks for one from the refusal
    A refusal that a full seat would resolve, such as the workbench, offers Request access.
    Admin-only actions offer none, since a full seat does not open them.
    The request is a seat request like any other, so it lands where admins already answer them.

    @unit
    Scenario: A Lite Member asks for a full seat from a refusal
      Given "lena@acme.example" is a Lite Member
      When she asks for access to run experiments
      Then an open seat request names "lena@acme.example" as requested, for "run and save experiments"
      And "Ada Admin" and "Bill Payer" are mailed that "lena@acme.example" asked for a full seat

    @unit
    Scenario: A member names one of the fixed reasons, never their own words
      Given "lena@acme.example" is a Lite Member
      When she asks for access with a reason of her own wording
      Then the request refuses with validation_error and no seat request is opened
      And a stored request lists its reason in the fixed words, and a value no reason names as the generic one

    @unit
    Scenario: Administrators and Billing members get an in-app push when a member asks
      Given "lena@acme.example" is a Lite Member named "Lena Lite"
      When she asks for access to run experiments
      Then "Ada Admin" and "Bill Payer" each get a push "Lena Lite asked for a full seat"
      And the push says "To run and save experiments" and opens the People tab of the directory
      And it is recorded on the organization's oldest project, never on the organization id
      And asking again the same day pushes nobody again

    @unit
    Scenario: An organization with no project yet gets no push and is still mailed
      Given the organization has no project
      When "lena@acme.example" asks for access
      Then nobody gets a push
      And "Ada Admin" and "Bill Payer" are still mailed

    @unit
    Scenario: A push that cannot be sent leaves the request standing
      Given "lena@acme.example" is a Lite Member
      And pushes cannot be sent
      When she asks for access
      Then her seat request is open
      And "Ada Admin" and "Bill Payer" are still mailed

    @unit
    Scenario: Asking again while a request is open answers the same request
      Given "lena@acme.example" is a Lite Member with an open seat request
      When she asks for access again
      Then exactly one seat request names "lena@acme.example"
      And no second mail goes out about her that day

    @unit
    Scenario: A member can ask again after a decline
      Given "lena@acme.example" is a Lite Member whose seat request was declined
      When she asks for access again
      Then her seat request is open again

    @unit
    Scenario: A member approved earlier and moved back to Lite can ask again
      Given "lena@acme.example" was approved for a full seat
      And an administrator later moved her back to Lite Member
      Then her request reads "none"
      When she asks for access again
      Then her seat request is open again

    @unit
    Scenario: A full member who asks is refused with seat_request_full_member
      Given "mel@acme.example" holds a full member seat
      When she asks for access
      Then the request refuses with seat_request_full_member
      And no seat request names "mel@acme.example"

    @unit
    Scenario: A Lite Member with no email address is refused with seat_request_no_email
      Given a Lite Member whose account has no email address
      When she asks for access
      Then the request refuses with seat_request_no_email
      And no seat request is opened

    @unit
    Scenario: Asking needs only a membership in the organization
      When the request access procedure is declared
      Then it needs members:view, which every organization role holds
      And reading one's own request needs the same

    @unit
    Scenario: A member reads where their own request stands
      Given "lena@acme.example" is a Lite Member
      Then her request reads "none"
      When she asks for access
      Then her request reads "open"
      When an administrator approves it
      Then her request reads "approved"

    @integration
    Scenario: The Lite Member refusal offers Request access
      Given I am on a Lite Member seat
      When a call I make is refused as restricted for that seat
      Then the restriction modal offers "Request access"
      When I press it
      Then a toast says "Access requested" and that the request was saved for the admins
      And it does not claim the admins were told, since their mail or push may not have reached them
      And the button reads "Access requested" in place, with no text added beside it

    @integration
    Scenario: Request access works in a modal drawn outside the organization pages
      Given I am on a Lite Member seat
      When a restriction modal drawn above every page offers Request access
      Then the "Request access" button is shown there too

    @integration
    Scenario: A full member is not offered Request access
      Given I hold a full member seat
      When a page refuses me for a missing permission
      Then no "Request access" button is shown

    @integration
    Scenario: An admin-only refusal offers no Request access
      Given I am on a Lite Member seat
      When a call I make is refused for "project:manage", which a full member does not hold either
      Then no "Request access" button is shown
      But a refusal for a permission a full member holds still offers it

    @integration
    Scenario: Request access says what was answered
      Given my request for a full seat was approved
      Then the button place says my access was approved and offers to reload
      Given instead it was declined
      Then it says an admin declined it and offers to ask again

    @integration
    Scenario: A request that could not be sent keeps the button
      When I press Request access and the request fails
      Then an error says the request could not be sent
      And "Request access" can be pressed again

    @integration
    Scenario: Running the workbench as a Lite Member offers Request access
      Given I am on a Lite Member seat in the experiment workbench
      When I press Run and the server refuses it as restricted for that seat
      Then the restriction modal opens with "Request access" instead of a red error toast

    @integration
    Scenario: A requested seat shows what the member was trying to do
      Given "lena@acme.example" asked for access to "run the workbench"
      When an administrator opens the seat requests
      Then her row reads "Asked for access" and "run the workbench"

    @integration
    Scenario: The member drawer shows the person's open seat request
      Given "lena@acme.example" has an open seat request
      When an administrator opens her member drawer
      Then the drawer shows her seat request with Approve and Decline

  Rule: the person who asked learns the answer

    @unit
    Scenario: Approving mails the person that they have a full seat
      Given "lena@acme.example" is a Lite Member with an open seat request
      And a full member seat is free
      When an administrator approves the seat request
      Then "lena@acme.example" is mailed that her full seat was approved

    @unit
    Scenario: Declining mails the person that it was declined
      Given "lena@acme.example" is a Lite Member with an open seat request
      When an administrator declines the seat request
      Then "lena@acme.example" is mailed that an admin declined her request

    @unit
    Scenario: The member who asked gets an in-app push with the answer
      Given "lena@acme.example" is a Lite Member who asked for access
      When an administrator approves the seat request
      Then she gets a push "Your seat request was approved" that opens LangWatch
      Given instead an administrator declined it
      Then she gets a push "Your seat request was declined"

    @unit
    Scenario: An answer push that cannot be sent leaves the answer standing
      Given "lena@acme.example" is a Lite Member who asked for access
      And pushes cannot be sent
      When an administrator declines the seat request
      Then the seat request is declined

    @unit
    Scenario: A refused sign-in is never mailed the answer
      Given "late@acme.example" has an open seat request from a refused sign-in and no membership
      When an administrator declines the seat request
      Then no answer mail goes to "late@acme.example"

    @unit
    Scenario: An answer mail that cannot be sent leaves the answer standing
      Given "lena@acme.example" is a Lite Member with an open seat request
      And mail cannot be sent
      When an administrator declines the seat request
      Then the seat request is declined

  Rule: Approve buys the full seat it needs in one click, opening Stripe only when Stripe needs the customer

    @unit
    Scenario: Approve with no seat free on a live Stripe seat subscription adds the seat and approves
      Given "lena@acme.example" is a Lite Member with an open seat request
      And the organization pays per seat through a live Stripe subscription with every full seat in use
      When an administrator approves with a seat
      Then one full seat is added to the subscription
      And "lena@acme.example" is a full member

    @unit
    Scenario: When Stripe needs the customer, Approve answers the Stripe page and approves nothing yet
      Given the seat charge needs the customer to confirm the payment
      When an administrator approves with a seat
      Then the answer is the Stripe page to finish
      And the seat request stays open

    @unit
    Scenario: Once the Stripe page is paid, completing the approval approves the request
      Given an approval is waiting on its Stripe page
      When the payment is paid and the administrator completes the approval
      Then "lena@acme.example" is a full member and the seat request is approved

    @unit
    Scenario: A Stripe page still open leaves the request open
      Given an approval is waiting on its Stripe page
      When the administrator completes the approval before paying
      Then the answer is waiting and the seat request stays open

    @unit
    Scenario: A Stripe page that ended unpaid approves nothing
      Given an approval is waiting on its Stripe page
      When the payment failed and the administrator completes the approval
      Then the answer is failed and the seat request stays open

    @unit
    Scenario: A Stripe page from before a decline never approves the request opened again
      Given an approval is waiting on a Stripe page for Lena's request
      And an administrator declines the request and Lena asks again
      When the old Stripe page is completed
      Then it refuses with seat_request_not_found and the new request stays open

    @unit
    Scenario: A request declined and asked again as an approval starts approves nothing
      Given "lena@acme.example" is a Lite Member with an open seat request
      And an administrator declines the request and Lena asks again just as an approval starts
      When the approval claims the request
      Then it refuses with seat_request_not_found, buys no seat and the new request stays open

    @unit
    Scenario: A paid seat invoice approves the waiting request with no tab open
      Given an approval is waiting on its Stripe page
      And the administrator closed the tab
      When billing announces that the seat invoice was paid
      Then "lena@acme.example" is a full member and the seat request is approved in the approver's name
      And a paid fact naming another payment approves nothing

    @unit
    Scenario: A paid seat checkout approves the waiting request with no tab open
      Given an approval is waiting on its Stripe checkout page
      And the administrator closed the tab
      When billing announces that the seat checkout was paid
      Then "lena@acme.example" is a full member and the seat request is approved in the approver's name
      And it approves only while the approver may still answer seat requests
      And the administrator's return after it, or at the same time, answers approved and buys nothing
      And a paid fact after the administrator's return changes nothing

    @unit
    Scenario: A paid seat approval waits for an administrator who may still answer requests
      Given an approval is waiting on its seat invoice
      And the administrator who approved it can no longer answer seat requests
      When billing announces that the seat invoice was paid
      Then nothing is approved, the request stays open and the paid seat stays bought
      And the next administrator's approval takes that seat and charges nothing

    @unit
    Scenario: An approval paid after every record expired still approves the request
      Given an approval is waiting on its seat invoice
      And the purchase kept the request, its opening and the approving administrator on the invoice
      And every record organization kept for the approval expired after a week
      When billing announces that the seat invoice was paid, with that purpose
      Then "lena@acme.example" is a full member and the seat request is approved in the approver's name
      And a second delivery of the fact and the administrator's return approve nothing twice

    @unit
    Scenario: The administrator's return after the paid fact answers approved and buys nothing
      Given billing's paid fact approved the request
      When the administrator comes back to the window
      Then the answer is approved and the payment is not settled again
      And a paid fact after the administrator's return changes nothing

    @unit
    Scenario: A paid fact and the administrator's return at once approve once
      Given an approval is waiting on its Stripe page
      When billing's paid fact approves it while the administrator's return is settling
      Then the request is approved once and the return answers approved

    @unit
    Scenario: A paid fact for a request answered meanwhile approves nothing and keeps the seat
      Given an approval is waiting on its Stripe page
      And an administrator declines the request
      When billing announces that the seat invoice was paid
      Then nothing is approved and the bought seat stays free for the next approval

    @unit
    Scenario: A paid fact whose payment still reads open is delivered again
      Given an approval is waiting on its Stripe page
      When billing announces the payment but still reads it open
      Then the fact is refused so eventing delivers it again
      And the seat request stays open

    @unit @integration
    Scenario: The approval waiting on a payment is found by that payment
      Given an approval with a seat kept its payment for a week
      When billing's paid fact names that payment
      Then the approval is found by it, and by no other organization or payment
      And once approved it keeps its outcome for the rest of the week

    @unit
    Scenario: A held Lite Member with no Lite seat free is refused without buying a full seat
      Given "hana@acme.example" is a held Lite Member with an open seat request
      And no Lite seat is free, whether or not a full seat is
      When an administrator approves with a seat
      Then the approval refuses with member_seat_limit_reached naming the Lite seat limit
      And no full seat is bought

    @unit
    Scenario: Asking again while an approval is giving its seat reopens nothing
      Given an administrator approves with a seat and the purchase is still running
      When Lena asks for access again
      Then the approval stands, one seat is bought and nothing is reopened

    @unit
    Scenario: A payment reference that does not parse is refused
      When an administrator completes an approval with a payment reference that is not one
      Then it refuses with validation_error and nothing is approved

    @unit
    Scenario: Completing an approval settles only the payment that approval recorded
      Given an approval is waiting on its Stripe page
      When an administrator completes it with a payment reference naming another invoice
      Then only the payment the approval recorded is settled
      And a completion for an opening no approval waits on settles nothing and refuses with validation_error

    @unit
    Scenario: Approve with a seat where the organization does not pay per seat in Stripe buys nothing
      Given the organization is on the free plan with every full seat in use
      When an administrator approves with a seat
      Then the approval refuses with member_seat_limit_reached and nothing is bought

    @integration
    Scenario: The approval toast says what the approval did
      Given a seat request from a refused sign-in with no membership and a full seat free
      When an administrator presses Approve
      Then the toast says the address was invited as a full member, not that it has a full seat

    @integration
    Scenario: Approve in one click with no seat free adds the seat without a confirmation dialog
      Given the approval path is "stripe_seats" and no full seat is free
      When an administrator presses "Approve and add a seat"
      Then the request is approved and the toast says a seat was added

    @integration
    Scenario: Approve opens the Stripe page only when Stripe needs the customer, then approves once paid
      Given the approval path is "stripe_seats" and the seat charge needs the customer
      When an administrator presses "Approve and add a seat"
      Then the Stripe page opens in a new tab and the row says it waits on the payment
      When the payment is paid
      Then the request is approved

    @integration
    Scenario: A return while the payment is still being asked about is not lost
      Given an approval waits on its Stripe page
      And the administrator comes back to the window twice while the first ask is still out
      When that ask answers that the payment is still open and the payment has landed since
      Then it asks once more by itself and the request is approved

    @integration
    Scenario: An approval waiting on its Stripe page stops waiting once the request is answered elsewhere
      Given an approval waits on its Stripe page
      And another administrator declines the request
      When the administrator comes back to the window
      Then the row stops waiting, says the request was already answered and the list is read again
