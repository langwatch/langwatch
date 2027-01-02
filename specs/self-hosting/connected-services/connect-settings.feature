Feature: Connect on a self-hosted install
  A self-hosted install can use the LangWatch-hosted services its license
  names, and no others. There is no deployment switch that grants one: an
  install on an offline license reaches nothing, and an operator proves that
  from the license blob. Each entitled service is on, the page states exactly
  what leaves the install for it, and an admin can switch any of them off.

  As an admin of a self-hosted install
  I want to know which hosted services my install calls and what each one sends
  So that no data leaves my install without my decision

  Background:
    Given a self-hosted install whose deployment configuration names no Connect variable
    And an organization with a valid license that LangWatch has registered with "instant_evals" entitled

  # ============================================================================
  # Opt-in
  # ============================================================================

  @integration
  Scenario: A service the license names is on without anyone switching it on
    When an admin opens Settings, Connect for the first time
    Then "Instant Evals" is listed as included in the license and switched on

  @unit
  Scenario: A license that names no hosted service reaches nothing
    Given the license names no hosted service
    When the install resolves what it may call
    Then no hosted service is named
    And no client is built and no request is sent to either LangWatch host

  @unit
  Scenario: An install on an offline license keeps its telemetry destination
    Given the license names no hosted service
    When the daily jobs run
    Then the product statistics are posted to the app host they have always been posted to
    And no license sync is sent

  @integration
  Scenario: LangWatch Cloud shows no license wording on the Connect page
    Given the deployment is LangWatch Cloud
    When someone opens Settings, Connect by its address
    Then the page says hosted services are built in
    And it talks of no license and offers no way to open the License page

  @integration
  Scenario: The page states what leaves the install for each service
    When an admin opens Settings, Connect
    Then the "Instant Evals" entry states that the judged text and the questions asked about it are sent to LangWatch
    And it states that they are not stored
    And it states that traces, prompts and datasets are never sent

  @integration
  Scenario: Switching a service off is an admin decision that is recorded
    When an admin switches "Instant Evals" off
    Then the service is off for the organization
    And the audit log records who switched it off and when

  @unit
  Scenario: A service switched off stays off when the license is reissued
    Given an admin switched "Instant Evals" off
    When the license is reissued with the same entitlement
    Then "Instant Evals" is still off

  @integration
  Scenario: A member who is not an admin cannot switch a service on
    When a member without organization management rights opens Settings, Connect
    Then they can see the status
    But they cannot switch a service on or change the cap

  @integration
  Scenario: The page marks a service the license does not include
    Given the license is not entitled to "instant_evals"
    When an admin opens Settings, Connect
    Then "Instant Evals" is shown as not included in the license
    And it cannot be switched on

  @integration
  Scenario: The page explains a deployment where an operator switched Connect off
    Given a self-hosted install whose deployment configuration sets the Connect off switch
    When an admin opens Settings, Connect
    Then the page says hosted services are switched off for this deployment
    And it says nothing is sent to LangWatch from this install

  @unit
  Scenario: Switching a service on leaves an audit record
    When an admin switches "Instant Evals" on
    Then the change is recorded in the audit log

  @unit
  Scenario: A service the license is not entitled to cannot be switched on
    Given the license is not entitled to "instant_evals"
    When an admin switches "Instant Evals" on
    Then the change is refused with code "connect_service_not_entitled"
    And the service stays switched off

  @unit
  Scenario: Connect disabled in the deployment configuration sends nothing
    Given a self-hosted install whose deployment configuration sets the Connect off switch
    When an admin reads the Connect settings
    Then the settings say that hosted services are off for this deployment
    And no request is sent to either LangWatch host
    And the entitlement the license names is refused, because the switch only ever refuses

  @unit
  Scenario: A Connect endpoint must be https unless it is a loopback host
    Given a deployment configuration that names a Connect endpoint over plain http
    When the app reads its configuration at boot
    Then the endpoint is refused and the boot fails naming the variable
    But an http endpoint on localhost is accepted, for a developer running both sides on one machine

  # ============================================================================
  # The classifier
  # ============================================================================

  @unit
  Scenario: An install with the service on judges through the hosted service
    Given "Instant Evals" is switched on
    When an eval function runs
    Then each judged text is sent to the hosted classify route with the license token and the instance id
    And the verdicts come back in the shape every other classifier returns

  @unit
  Scenario: A connected install receives the original shortening evidence
    Given the hosted judge returned a verdict after shortening its input
    When the install reads the hosted classify response
    Then the judgement retains the estimated token sizes before and after shortening
    And the verdict and charge are unchanged

  @unit
  Scenario: A connected install accepts a legacy hosted classify response
    Given a hosted response says the text was truncated but does not carry the sizes
    When the install reads the hosted classify response
    Then it retains the verdict and truncation flag without inventing shortening evidence

  @unit
  Scenario: A self-hosted install never judges with a judge key it sets
    Given a self-hosted install that sets a judge key
    Then eval functions are never judged with that key
    And they are judged through the hosted service only when "Instant Evals" is switched on

  @unit
  Scenario: A development checkout judges with LangWatch's key directly
    Given a development checkout (NODE_ENV "development") that is not LangWatch Cloud
    And LangWatch's judge key is set
    Then eval functions and search routing are judged with that key, as on LangWatch Cloud
    And nothing is judged through Connect

  @unit
  Scenario: An install with the service off publishes eval functions as unavailable
    Given "Instant Evals" is switched off
    And the install has no judge key of its own
    Then eval functions are published as unavailable
    And nothing is sent to the hosted services host

  @unit
  Scenario: An install that sets nothing new keeps the classifier it had
    Given an install with no Connect configuration
    And the install has no judge key of its own
    Then the deployment judges with the classifier for an install that has no judge key
    And no request is sent to either LangWatch host

  @unit
  Scenario: Switching the service on takes effect without a restart
    Given eval functions are published as unavailable
    When an admin switches "Instant Evals" on
    Then the next eval function is judged through the hosted service

  @unit
  Scenario: Hosted calls go through the configured outbound proxy
    Given the deployment sets an HTTPS proxy
    When an eval function is judged through the hosted service
    Then the request is sent through that proxy

  # ============================================================================
  # Spend and cap
  # ============================================================================

  @integration
  Scenario: The page shows spend, cap and remaining credit
    Given the hosted usage route reports 120 USD spent of a 1000 USD cap
    When an admin opens Settings, Connect
    Then the page shows 120 USD spent, a cap of 1000 USD and 880 USD remaining
    And it shows the period those figures cover

  @integration
  Scenario: The page says when spend cannot be read
    Given the hosted usage route cannot report spend
    When an admin opens Settings, Connect
    Then the page says spend is not available right now
    And it still shows the cap

  @integration
  Scenario: An admin changes the cap
    When an admin sets the cap to 400 USD
    Then the hosted budget route is asked for 400 USD
    And the page shows the new cap

  @integration
  Scenario: A cap above the contract maximum is shown on the field
    When an admin sets a cap above what the contract allows
    Then the field shows that the contract maximum is lower, with the maximum
    And the cap is unchanged

  @unit
  Scenario: The cap an admin sets is carried to the hosted budget route
    When an admin sets the cap to 400 USD
    Then the hosted budget route is asked for 400 USD
    And the cap it confirms is what the settings report

  @unit
  Scenario: A cap above the contract maximum is refused with the maximum
    When an admin sets a cap above what the contract allows
    Then the change fails with code "connect_budget_above_contract_maximum"
    And the error carries the maximum the contract allows

  @unit
  Scenario: Spend the hosted usage route reports is read into the settings
    Given the hosted usage route reports 120 USD spent of a 1000 USD cap
    When an admin reads the Connect settings
    Then the settings report 120 USD spent, a cap of 1000 USD and 880 USD remaining
    And they report the services the license includes

  # ============================================================================
  # Named failures
  # ============================================================================

  @unit
  Scenario: A spent budget surfaces as a named error
    Given the hosted service answers 402 because the budget is spent
    When an eval function runs
    Then it fails with code "connect_budget_exhausted"
    And the error names the cap and says an organization admin can raise it in Settings, Connect

  @unit
  Scenario: A usage read that cannot reach LangWatch shows usage as unavailable
    Given the hosted usage route is blocked, times out or fails
    When an admin reads the Connect settings
    Then the settings report usage as unavailable
    And reading them does not fail and reports no refusal
    And the services the license names keep their switches

  @integration
  Scenario: The page shows usage as unavailable when LangWatch cannot be reached
    Given the usage read could not reach LangWatch
    When an admin opens Settings, Connect
    Then the spend section says usage is unavailable
    And no error alert or toast is shown

  @unit
  Scenario: An unregistered license surfaces as a named error
    Given the hosted service refuses the license as not registered
    When an admin reads the Connect settings
    Then the settings report code "connect_license_not_registered" and reading them does not fail

  @unit
  Scenario: A revoked license surfaces as a named error
    Given the hosted service refuses the license as revoked
    When an eval function runs
    Then it fails with code "connect_license_revoked"

  @unit
  Scenario: A license bound to another instance surfaces as a named error
    Given the hosted service refuses the call as coming from the wrong instance
    When an admin reads the Connect settings
    Then the settings report code "connect_wrong_instance"

  @unit
  Scenario: A service that is not entitled surfaces as a named error
    Given the hosted service refuses the call because the service is not entitled
    When an eval function runs
    Then it fails with code "connect_service_not_entitled"

  @unit
  Scenario: An unreachable host surfaces as a named error
    Given the hosted services host cannot be reached
    When an eval function runs
    Then it fails with code "connect_unreachable"
    And the error names the host and port that must be allowed outbound

  @unit
  Scenario: A failure on the LangWatch side is not blamed on the customer
    Given the hosted service answers with a server error
    When an eval function runs
    Then the failure is reported as a problem on the LangWatch side
    And the install keeps working for everything that does not need the hosted service

  @unit
  Scenario: An install without a license cannot use Connect
    Given an organization with no license
    When an admin reads the Connect settings
    Then the settings say that Connect needs a license

  @integration
  Scenario: The page sends an organization with no license to the license page
    Given an organization with no license
    When an admin opens Settings, Connect
    Then the page says hosted services need a license
    And it links to the license page

  @integration
  Scenario: A member with no license is told to ask an admin
    Given an organization with no license
    When a member who may not manage the organization opens Settings, Connect
    Then the page says hosted services need a license
    And it says "Ask an organization admin to activate a license."
    And it neither tells them to activate a license nor links to the license page

  @integration
  Scenario: The page shows a refusal in place of the hosted services
    Given the hosted service refuses the license
    When an admin opens Settings, Connect
    Then the page says what the refusal means and what to do about it

  @integration
  Scenario: A revoked license shows its refusal once and every service as unavailable
    Given LangWatch revoked the license
    When an admin opens Settings, Connect
    Then the page says once that the license is no longer active
    And every hosted service is marked unavailable, with its switch off and disabled
    And no service reads "On"

  @unit
  Scenario Outline: Every refusal of the license itself closes the hosted services
    Given the license is refused with "<code>", live or on the last sync
    When the Connect page reads the status
    Then every hosted service is closed
    And only "connect_license_revoked" reads as revoked by LangWatch

    Examples:
      | code                           |
      | connect_license_revoked        |
      | connect_license_expired        |
      | connect_license_not_registered |
      | connect_wrong_instance         |

  @unit
  Scenario: A refusal that is not about the license leaves the hosted services open
    Given the last sync failed because LangWatch could not be reached
    When the Connect page reads the status
    Then the hosted services are not closed
