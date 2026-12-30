Feature: Personal access token on the onboarding setup screens
  As a new LangWatch user following the manual setup
  I want to create a personal access token from the integration info card
  So that I can paste it into my code without opening the project settings

  # Bound in
  # modules/onboarding/browser/src/ui/sections/__tests__/product-screen.api-key.integration.test.tsx
  # and modules/onboarding/browser/src/behavior/__tests__/onboarding-organization-graph.integration.test.ts.

  @integration
  Scenario: Manual setup offers a personal access token for the project named in the address, shown once
    Given I may mint a key on the project "acme-agent"
    When I open the manual setup with projectSlug "acme-agent"
    Then the integration info card shows "<YOUR_LANGWATCH_API_KEY>" and has minted nothing
    When I click "Create a key"
    Then the host mints a personal key with one member grant on that project
    And the token fills the card, is copied from it, and is held in memory only

  @integration
  Scenario: Manual setup fills in no token when the mint is refused
    Given I may not mint a key on the project "acme-agent"
    When I open the manual setup with projectSlug "acme-agent" and click "Create a key"
    Then the card still shows "<YOUR_LANGWATCH_API_KEY>" and nothing is copied

  @integration
  Scenario: Manual setup sends a reader with no organization to create one first
    Given I am signed in and belong to no organization
    When I open the manual setup
    Then I am sent to the welcome flow
    And no "Create a key" button is offered

  @integration
  Scenario: A failed organization read does not send the reader to the welcome flow
    Given the organization list could not be read
    When I open the manual setup
    Then I stay on the manual setup

  @integration
  Scenario: An empty organization list restored from disk waits for the fresh one
    Given an empty organization list was restored from disk
    When I open the manual setup and the fresh list carries my organization
    Then I stay on the manual setup
    And I am never sent to the welcome flow

  @integration
  Scenario: The organization graph carries no project key and keeps each creation time
    Given the organization graph lists two projects
    When the onboarding host reads the graph
    Then it offers no project key
    And each project keeps its creation time, so the newest can be picked when no projectSlug is given

  @integration
  Scenario: Manual setup drops a token when the signed-in user changes
    Given a personal access token is shown on the manual setup card
    When the signed-in user, the organization or the project changes
    Then the card shows the placeholder again

  @integration
  Scenario: Manual setup drops a token whose mint finishes after the user changed
    Given the reader asked for a personal access token
    And the signed-in user, the organization or the project changes before the mint finishes
    When the mint completes
    Then the card shows the placeholder and no token
