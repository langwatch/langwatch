@integration
Feature: Links that name the online evaluation drawer
  As a LangWatch user with a link to an online evaluation
  I want the link to open that evaluation
  So that a link in an alert email or an API response is never dead

  The monitors REST API answers every monitor with a `platformUrl`, the address of its own page.
  Earlier releases answered one that named the online evaluation drawer and the monitor's id. Those
  links are still in alert emails and wherever a caller stored them, so they must keep working:
  the address leads to the
  evaluation's page (modules/evaluator/specs/online-evaluation-drawer-address.feature). A name
  that does not resolve would leave the reader on the list with nothing open.

  @integration
  Scenario: A monitor's platform link opens the online evaluation it names
    Given a monitor link that names the online evaluation drawer and a monitor's id
    When the recipient follows that link into the application
    Then that online evaluation's page opens
