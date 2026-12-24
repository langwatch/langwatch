@integration
Feature: Internal Slack notifications for new signups
  As a LangWatch ops team member
  I want to receive a Slack notification when a new organization completes signup
  So that I can follow up on new accounts promptly

  Background:
    Given a user signs up with name "Jane Doe" and email "jane@example.com"
    And the new organization is named "Acme Corp"

  # Bound in modules/organization/process/src/services/__tests__ (the onboarding ceremony).

  # A new organisation is a chip and a thread line on the founder's #new-signups card, not its
  # own post (ADR-228): specs/internal-notices/sign-up-cards.feature.

  Scenario: Slack delivery failure does not block onboarding completion
    Given the signup Slack webhook is configured
    And the Slack webhook request fails
    When the onboarding flow completes successfully
    Then the organization is created successfully
    And the failure is captured for observability

  Scenario: The signup notice carries the message and none of the client's options
    Given the signup Slack webhook is configured
    When the notice is posted
    Then the body the webhook receives has no "timeout" field
