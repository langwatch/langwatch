Feature: LinkedIn sign-up conversion
  As the team running LinkedIn ads for LangWatch cloud
  I want a LinkedIn conversion reported when a person signs up on app.langwatch.ai
  So that LinkedIn counts the sign-ups each campaign brings

  Background:
    Given a sign-up completes when a person creates their first organization in the welcome flow
    And creating it requires ticking the agreement to the Terms and the Privacy Policy
    And onboarding emits the sign-up through the one browser analytics capability, never a vendor
    And the LinkedIn destination loads the Insight Tag only at that moment, never on page views

  # ---------------------------------------------------------------------------
  # The sign-up event
  # ---------------------------------------------------------------------------

  @unit
  Scenario: Creating the first organization emits one sign-up event
    Given a person with no organization finishes the welcome flow
    When the organization is created
    Then one sign-up completed event is tracked

  @unit
  Scenario: Creating another organization is not a sign-up
    Given a person who already belongs to an organization asks for a new one, or their organizations could not be read
    When the new organization is created
    Then no sign-up completed event is tracked

  @integration
  Scenario: Both welcome variants report whether the created organization is the first
    When a person with no organization creates one in the guided or the classic welcome
    Then the sign-up is recorded as their first organization
    And a member creating another organization is recorded as not their first

  # ---------------------------------------------------------------------------
  # The LinkedIn destination
  # ---------------------------------------------------------------------------

  @unit
  Scenario: A sign-up on LangWatch cloud reports the LinkedIn conversion
    Given the deployment is LangWatch cloud in a production build
    When a sign-up completed event is tracked
    Then the LinkedIn Insight Tag is loaded with partner id "6946442"
    And the conversion 32519322 is tracked through lintrk

  @unit
  Scenario: Other events never reach LinkedIn
    Given the deployment is LangWatch cloud in a production build
    When any event other than sign-up completed is tracked
    Then the LinkedIn Insight Tag is not loaded

  @unit
  Scenario: A self-hosted deployment never loads the LinkedIn tag
    Given the deployment is self-hosted
    When a sign-up completed event is tracked
    Then the LinkedIn Insight Tag is not loaded

  @unit
  Scenario: A development build never loads the LinkedIn tag
    Given the deployment is LangWatch cloud in a development build
    When a sign-up completed event is tracked
    Then the LinkedIn Insight Tag is not loaded

  @unit
  Scenario: A browser that asks not to be tracked is never reported
    Given the browser sends the Global Privacy Control signal
    When a sign-up completed event is tracked
    Then the LinkedIn Insight Tag is not loaded

  @unit
  Scenario: A LinkedIn tag that fails never breaks the sign-up
    Given lintrk throws or the Insight Tag script fails to load
    When a sign-up completed event is tracked
    Then tracking returns normally and the other destinations still receive the event

  @unit
  Scenario: A sign-up followed at once by a page change still reports the conversion
    Given a sign-up completed event was tracked and the page changed before the Insight Tag loaded
    When the next page in the same tab starts
    Then the conversion is tracked through lintrk again
    And once the Insight Tag has loaded nothing is left to send

  @unit
  Scenario: Every try of one sign-up carries the same event id, so LinkedIn counts it once
    Given a sign-up completed event was tracked and LinkedIn counted the conversion
    And the page changed before LinkedIn's answer arrived, so the conversion is still pending
    When the next page in the same tab sends the conversion again
    Then lintrk receives the event id of the first try
    And a later sign-up in the same tab gets a new event id

  @unit
  Scenario: A conversion the Insight Tag never sends is given up after three page loads
    Given the Insight Tag never loads
    When three pages in the same tab have tried to send the conversion
    Then the next page does not load the Insight Tag

  # ---------------------------------------------------------------------------
  # Content security policy
  # ---------------------------------------------------------------------------

  @unit
  Scenario: The app's policy admits the LinkedIn Insight Tag and its collector
    When the app's content security policy is built
    Then script-src admits "https://snap.licdn.com"
    And img-src and connect-src admit "https://px.ads.linkedin.com"
