# The door's email check (packages/api/src/access): ADR-220. An account whose address is not
# confirmed can read, but cannot spend, mint a credential or reach outside until it confirms.
# Scenario ids (ECD-nn) are the handles spec/red.log and the build rows use.
Feature: The door refuses costly and outbound declarations to an unconfirmed owner
  Sign-up can leave an address unconfirmed. The door already knows which declarations spend the
  organization's money, mint a credential or send to a URL the caller names, because they carry
  the marks `spends`, `mintsCredential` and `sendsToUrl`. After the permit and the second-factor
  step, the door asks whether the person behind the caller has confirmed their address for every
  declaration carrying one of those marks, on REST and on tRPC alike. The one refusal is
  `email_confirmation_required`, HTTP 403. Everything unmarked stays open, so reading never stops.

  Background:
    Given an installation that sends email

  Rule: A gated declaration is refused to an unconfirmed owner on every runtime

    # ECD-01
    @unit
    Scenario: The door refuses an unconfirmed owner a gated procedure of every declaration kind on tRPC
      Given a person in a browser session whose address is unconfirmed
      And three procedures that mint a credential, declared with a permission, with no permission and as service-authorized
      When the person calls each procedure
      Then each call is refused with email_confirmation_required and HTTP 403
      And no handler runs

    # ECD-02
    @unit
    Scenario: tRPC procedures carry the spends and sendsToUrl marks REST routes have
      Given a person in a browser session whose address is unconfirmed
      And a procedure marked as spending and a procedure marked as sending to a URL the caller names
      When the person calls each procedure with a URL to send to
      Then each call is refused with email_confirmation_required and HTTP 403
      And no handler runs

    # ECD-03
    @integration
    Scenario: The door refuses an unconfirmed owner a gated route of every access kind on REST
      Given a person whose address is unconfirmed
      And a route with a permission that spends, an authenticated route that mints a credential and a deferred-scope route that sends to a URL
      When the person calls each route
      Then each answer is HTTP 403 with code email_confirmation_required
      And no handler runs

  Rule: Only an unconfirmed person is refused, and only at a gated door

    # ECD-04
    @integration
    Scenario: A confirmed owner passes the email check on a gated route
      Given a person whose address is confirmed
      When the person calls a route that spends
      Then the door asks about that person once
      And the route answers HTTP 200

    # ECD-05
    @integration
    Scenario: System and internal callers pass a gated route with no person to check
      Given a gated route that refuses an unconfirmed person
      When an unattended run's system caller and an internal caller call the route
      Then both are answered HTTP 200
      And the door asks about no person for either

    # ECD-06
    @unit
    Scenario: An unconfirmed owner still reads through an unmarked procedure
      Given a person in a browser session whose address is unconfirmed
      When the person calls a procedure carrying no gating mark, and then one that mints a credential
      Then the unmarked procedure answers
      And the gated one is refused with email_confirmation_required

    # ECD-07
    @integration
    Scenario: A route that sends to a URL only for some inputs gates only those inputs
      Given a person whose address is unconfirmed
      And a route that sends to a URL only when the input names one
      When the person calls it without a URL and then with one
      Then the call without a URL answers HTTP 200
      And the call with a URL is refused with email_confirmation_required

  Rule: A key is judged by the person behind it

    # ECD-08
    @integration
    Scenario: An api key, a project key or a CLI token resolving to an unconfirmed owner is refused
      Given a project key, an organization api key and a CLI token, each owned by a person whose address is unconfirmed
      When each calls a route that sends to a URL the caller names
      Then each answer is HTTP 403 with code email_confirmation_required
      And the door asks about the owning person each time

    # ECD-09
    @integration
    Scenario: An ownerless project key is refused when its organization holds no confirmed member
      Given a legacy project key that belongs to no person
      And the organization holding its project has no member with a confirmed address
      When the key calls a route that spends
      Then the door asks about the key's project
      And the answer is HTTP 403 with code email_confirmation_required

    # ECD-10
    @integration
    Scenario: An ownerless project key passes when its organization holds a confirmed member
      Given a legacy project key that belongs to no person
      And the organization holding its project has a member with a confirmed address
      When the key calls a route that spends
      Then the route answers HTTP 200

  Rule: Confirming takes effect on the next request

    # ECD-11
    @integration
    Scenario: Confirming the address unlocks the same request at once
      Given a person whose address is unconfirmed is refused a route that spends
      When the person confirms their address
      And sends the same request again to the same running process
      Then the route answers HTTP 200

    # ECD-12
    @unit
    Scenario: A tRPC batch asks the email check once and the next request asks again
      Given a person in a browser session whose address is confirmed
      When one batch calls two gated procedures, and a second request calls one again
      Then the door asks about the person once for the batch
      And asks again for the second request

  Rule: An installation that sends no email exempts everyone

    # ECD-13
    @unit
    Scenario: An installation with no email configured refuses nobody for an unconfirmed address
      Given an installation with no way to send email
      And a person whose address is unconfirmed
      When the door asks whether the person may pass a gated declaration
      Then the person passes

  Rule: Onboarding creates the first organization and project; anything beyond is gated

    # ECD-14
    @unit
    Scenario: Creating another project is refused to an unconfirmed owner
      Given a person whose address is unconfirmed and who belongs to an organization
      When the person creates a project
      Then the call is refused with email_confirmation_required
      And no project is created

    # ECD-15
    @unit
    Scenario: Creating a second organization is refused while onboarding's first is not
      Given a person whose address is unconfirmed
      When the person creates their first organization through onboarding
      Then the organization is created
      When the person creates a second organization
      Then the call is refused with email_confirmation_required

  Rule: The product's costly and outbound doors carry their marks

    # ECD-16
    @integration
    Scenario: Organization create, project create and the image proxy refuse an unconfirmed person at their real declarations
      Given a signed-in person whose address is unconfirmed
      When the person creates an organization, creates a project or asks the image proxy for a picture
      Then each is refused with email_confirmation_required and HTTP 403
      And no organization or project is created and no picture is fetched

    # ECD-17
    @unit
    Scenario: The tRPC twins of costly and outbound routes carry the same marks
      Given a tRPC procedure that runs a model, a scenario, a suite, a workflow or an evaluator, or sends to an address the caller names
      When its declaration is read
      Then it carries spends, or sendsToUrl for exactly the inputs that name an address

    # ECD-18
    @unit
    Scenario: The door the workflow studio posts its run events to carries spends
      Given the REST door the studio editor posts execute_flow, execute_component and execute_evaluation events to
      When its declaration is read
      Then it carries spends, as the studio's code-completion door does

  Rule: A key with no owner and no project is judged by its own organization

    # ECD-19
    @integration
    Scenario: An ownerless organization key is judged by its organization
      Given an organization api key that belongs to no person and names no project
      When the key calls a route that mints a credential
      Then it passes when its organization holds a member with a confirmed address
      And it is refused with email_confirmation_required when its organization holds none
      And a key the door knows no person, project or organization for is refused

  Rule: A deployment-secret caller is judged by the tenant its signed body names (ADR-220 decision 11)

    # ECD-28
    @integration
    Scenario: A deployment-secret call is judged by the organization of the project its signed body names
      Given a gated route behind a deployment-secret door that reads its tenant from the signed body
      And one organization holds a confirmed member and another holds none
      When the door's caller calls the route for a project of each organization
      Then the call for the confirmed organization's project answers HTTP 200
      And the call for the other project is refused with email_confirmation_required and no handler runs

    # ECD-29
    @unit
    Scenario: The signed tenant's organization is handed to both account gates
      Given a gated route behind a deployment-secret door that reads its tenant from the signed body
      When the door's caller calls it for a project
      Then the address check and then the review are asked about that project's organization

    # ECD-32
    @unit
    Scenario: The people behind a signed key are handed to the review, read only when it asks
      Given a gated route that reads its tenant, and the people behind the key, from the signed body
      When the door's caller calls it for a project
      Then the review is handed a read of those people, and nothing is read before it asks
      And a route that reads those people but no tenant is refused when it is built

    # ECD-30
    @unit
    Scenario: A deployment-secret call naming no tenant is still refused
      Given a gated route behind a deployment-secret door
      When the door's caller calls it with a signed body that names no tenant, or the route reads none
      Then the address check is asked about no person, project or organization
      And the call is refused with email_confirmation_required

    # ECD-31
    @unit
    Scenario: Only a deployment-secret route may read its tenant from the signed body
      Given a route declared on a credential other than the deployment secret, or with no raw text body
      When it declares that it reads its tenant from the signed body
      Then the declaration is refused when the route is built

  Rule: The door fails closed when it cannot read the input a mark reads

    # ECD-20
    @integration
    Scenario: A REST route that sends to a URL and reads no input is gated for every call
      Given a person whose address is unconfirmed
      And a REST route marked as sending to a URL that declares no input
      When the person calls it
      Then the answer is HTTP 403 with code email_confirmation_required
      And no handler runs

  Rule: A procedure that hears of its refusals hears of the email refusal too

    # ECD-21
    @unit
    Scenario: A procedure's refusal hook hears an email refusal once and a pass never
      Given a gated procedure that declares a refusal hook
      When an unconfirmed person and then a confirmed person call it
      Then the hook hears the unconfirmed person's refusal once
      And it hears nothing of the confirmed person's call

  Rule: Every change to a delivery address is gated

    # ECD-22
    @unit
    Scenario: A webhook endpoint update that changes only its queue address is gated
      Given the webhook endpoint update door on tRPC and on REST
      When an update names a new HTTP address, a new queue address or any other queue field
      Then the door marks it as sending to a URL the caller names
      And an update that changes no delivery address stays unmarked

  Rule: A save that asks a stored provider address is gated whatever it names

    # ECD-23
    @unit
    Scenario: A model provider save is gated even when it names no address
      Given the model provider update door on tRPC and the provider write route on REST
      When a save names a custom address, names only a key, or leaves its keys out
      Then the door marks each as sending to a URL, since the save asks the stored provider's model list

  Rule: The address is asked before the sign-up review, each at its own marks (ADR-220 decision 10)

    # ECD-24
    @unit
    Scenario: An account both unconfirmed and under review is told to confirm its address first
      Given a person in a browser session whose address is unconfirmed and whose account waits on sign-up review
      When the person calls a procedure marked as spending
      Then the call is refused with email_confirmation_required and HTTP 403
      And the review is not asked
      When the person has confirmed their address and calls it again
      Then the call is refused with account_under_review

    # ECD-25
    @unit
    Scenario: Creating a tenant asks the address and never the review
      Given a person whose account waits on sign-up review
      When the person calls a procedure marked as creating a tenant, first unconfirmed and then confirmed
      Then the unconfirmed call is refused with email_confirmation_required
      And the confirmed call runs
      And the review is never asked

    # ECD-26
    @unit
    Scenario: A procedure that reaches the workflow runner asks the review and not the address
      Given a person whose address is unconfirmed and whose account does not wait on review
      When the person calls a procedure marked only as reaching the workflow runner
      Then the call runs
      And only the review is asked

    # ECD-27
    @unit
    Scenario: An ownerless key is judged by one organization for both gates
      Given a project key with no person behind it, on a project of one organization
      When the key calls a route marked as spending
      Then the door resolves the organization holding the project
      And hands it to the address check and then to the review, so neither reads it again
