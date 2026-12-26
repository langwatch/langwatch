Feature: An API key reads its organisation's credits
  As a developer or a coding agent holding a LangWatch API key
  I want to read my organisation's credit balance, auto top-up and monthly limit
  So that the CLI and MCP can show them without the Plan & billing page

  # GET /api/credits, beside the Credits box's credits.summary (ADR-250 d. 19). Same permission
  # as the box, organization:view, asked at the organisation: a project-bound key does not hold
  # it and is refused by name. Read only: buying credits and auto top-up stay on the screen.
  # Issue #10860.

  @unit
  Scenario: A key with organization:view reads the organisation's credits
    Given an organisation with a $18.40 balance and auto top-up on at $25 below $5 with a $100 monthly limit
    And an API key that holds organization:view at the organisation
    When the key GETs /api/credits
    Then the answer holds the balance, the payer and what credits paid this month, all in US dollars
    And it holds auto top-up's status, amount, threshold, monthly limit, what it charged this month and whether the limit is reached

  @unit
  Scenario: The credits read never carries the card, the purchases or a payment link
    Given an organisation with purchases, a saved card and a payment waiting for confirmation
    When an API key GETs /api/credits
    Then the answer has no card, no purchase list and no confirmation link

  @unit
  Scenario: A key without organization:view at the organisation is refused by name
    Given an API key bound to one project
    When the key GETs /api/credits
    Then the answer is 403 and names the permission organization:view
    And no credits are read
