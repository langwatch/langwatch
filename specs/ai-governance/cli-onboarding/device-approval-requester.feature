Feature: The device approval page shows where a request came from, and the approver is told after
  As a person asked to approve a CLI or app sign-in on /cli/auth
  I want to see where the request came from before I approve it, and a mail after I did
  So that a link and code someone else sent me cannot quietly sign their device in to my account

  # Anyone can start a device code and send the link to someone else (device-code
  # phishing). Since ADR-212 one approval may reach every organization of the
  # approver, so the page shows the address and country the request came from
  # and how long ago, and says that an app name is only what the request claims.
  # The country is Cloudflare's, read only under the same trust as its address
  # header (specs/security/trusted-client-address.feature).

  Rule: the device code records where it was requested from

    @bdd @cli-onboarding @integration
    Scenario: a device code records the requester's address and country, and the lookup answers them
      Given a device code requested from address "203.0.113.7" in country "NL"
      When the approval page looks the code up
      Then the lookup answers requester_address "203.0.113.7" and requester_country "NL"
      And the lookup answers the time the code was created

    @bdd @cli-onboarding @integration
    Scenario: a device code requested with no resolved address or country answers null for each
      Given a device code requested where the door resolved no address and no country
      When the approval page looks the code up
      Then the lookup answers requester_address null and requester_country null

    @bdd @cli-onboarding @integration
    Scenario: a device code stored before the requester fields reads as unknown
      Given a pending device code stored without requester fields
      When the approval page looks the code up
      Then the lookup answers requester_address null and requester_country null

    @bdd @cli-onboarding @integration
    Scenario: a client outside the known list is still refused
      When a device code is requested with credential_type "project_api_key" and client "acme"
      Then the request is refused with 400 invalid_request
      And no device code is stored

  Rule: the approval page shows the requester before anything is approved

    @bdd @cli-onboarding @integration
    Scenario: the page shows the address, the country and how long ago the code was requested
      Given a signed-in user on /cli/auth with a pending device code requested from "203.0.113.7" in "NL" two minutes ago
      When the page renders
      Then it reads "Only continue if you started this yourself"
      And it reads "Requested from 203.0.113.7, Netherlands, 2 minutes ago."
      And it reads "If someone sent you this link or code, deny it."

    @bdd @cli-onboarding @integration
    Scenario: the page says an unknown address when none was recorded
      Given a signed-in user on /cli/auth with a pending device code that has no requester address or country
      When the page renders
      Then it reads "Requested from an unknown address, just now."

    @bdd @cli-onboarding @integration
    Scenario: an app name is shown as what the request claims, next to where it came from
      Given a signed-in user on /cli/auth with a pending project_api_key device code
      And the device code was requested with client "laze"
      When the page renders
      Then the requester notice reads "The request says it comes from Laze. LangWatch cannot confirm which app sent it."

    @bdd @cli-onboarding @integration
    Scenario: the requester notice is gone once the request is denied
      Given a signed-in user on /cli/auth with a pending device code
      When the user denies the request
      Then the requester notice is not shown

  Rule: the approver is mailed after every approval

    @bdd @cli-onboarding @integration
    Scenario: approving a device login mails the approver what was signed in and from where
      Given a device code requested from address "203.0.113.7" in country "NL"
      When a signed-in member approves it for their organization "Acme"
      Then the member is mailed a sign-in notice naming the LangWatch CLI, "203.0.113.7", "NL" and the approval time
      And the notice says the sign-in reaches "Acme"

    @bdd @cli-onboarding @integration
    Scenario: approving a project connection for an app mails the claimed app and the project
      Given a project_api_key device code requested with client "laze"
      When a signed-in member approves it for a project in their organization
      Then the member is mailed a sign-in notice naming the app as Laze
      And the notice says the sign-in reaches that project in that organization

    @bdd @cli-onboarding @integration
    Scenario: approving a login for every organization says it also reaches organizations joined later
      Given a multi-organization device code
      When a signed-in member approves it for all their organizations
      Then the notice lists every organization the login reaches
      And it says the login also reaches any organization joined later

    @bdd @cli-onboarding @integration
    Scenario: a refused approval mails nothing
      Given a device code
      When a signed-in person who is not a member of the organization tries to approve it
      Then the approval is refused
      And no sign-in notice is sent

    @bdd @cli-onboarding @unit
    Scenario: a notice that fails to send never fails the approval
      Given a device code
      And the mail channel fails
      When a signed-in member approves it
      Then the approval answers ok
      And the failure is reported

    @bdd @cli-onboarding @unit
    Scenario: the notice links to the signed-in devices page
      Given a deployment whose public origin is "https://app.test"
      When a sign-in notice is sent
      Then its devices link is "https://app.test/coding-agents/configure?tab=devices"
