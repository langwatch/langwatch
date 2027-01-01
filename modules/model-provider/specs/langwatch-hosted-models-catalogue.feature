Feature: LangWatch's own models are one list with their listed prices
  As LangWatch selling its own models
  I want the four models, their names, aliases and listed prices in one place
  So that the model list, the docs and the pickers read the same numbers
  And so a listed price can never drift from what a call is charged

  # Listed prices are Andrei's reviewed numbers. Instant and PII equal the charge.
  # Evals and Judge list what a typical call is charged (cost x 1.3, ADR-190), output included.

  @unit
  Scenario: The hosted list holds the four LangWatch models
    When the hosted model list is read
    Then it holds "langwatch/instant-preview", "langwatch/evals-preview", "langwatch/judge-preview" and "langwatch/pii-redaction-1" in that order
    And each has a label, a description and a listed price

  @unit
  Scenario: The listed prices are the reviewed prices
    When the hosted model list is read
    Then Instant is listed at 0.0546 USD per 1M input tokens and 0 per 1M output tokens
    And PII Redaction 1 is listed at 0.50 USD per 1M characters

  @unit
  Scenario: Evals is listed at two prices, split at 8,000 input tokens
    When the hosted model list is read
    Then Evals is listed at 0.073 USD per 1M input tokens for a call under 8,000 input tokens
    And at 0.27 USD per 1M input tokens for a call of 8,000 input tokens or more
    And at 0 per 1M output tokens, marked as an average

  @unit
  Scenario: Judge is listed at two prices, split at 8,000 input tokens
    When the hosted model list is read
    Then Judge is listed at 0.35 USD per 1M input tokens for a call under 8,000 input tokens
    And at 0.20 USD per 1M input tokens for a call of 8,000 input tokens or more
    And at 0 per 1M output tokens, marked as an average

  @unit
  Scenario: Every listed price reads as the listed price shape
    When each listed price is read with the listed price schema
    Then it reads back unchanged
    And tiers that do not rise to one unbounded tier, or whose first tier is not the input price, are refused

  @unit
  Scenario: Instant's listed price is the price Instant Evals charges
    When Instant's listed input price is compared with the Instant Evals rate times its markup
    Then they are equal to the nano-USD

  @unit
  Scenario: PII Redaction 1's listed price is the price a redaction call charges
    When PII Redaction 1's listed price is compared with the per-character price a redaction call is charged
    Then 1M characters cost exactly the listed 0.50 USD

  @unit
  Scenario: The old Instant id still resolves to the current one
    When "langwatch/instant-evals" is looked up in the hosted model list
    Then it resolves to "langwatch/instant-preview"

  @unit
  Scenario: Evals and Judge listed prices name the route pricing they average
    When the hosted model list is read
    Then Evals and Judge are each marked as an average
    And each of their prices names the judge route pricing version it was taken from
    And neither Evals nor Judge names one as a whole

  @unit
  Scenario: A tiered average names where each step comes from
    When a tiered average is read with the listed price schema
    Then each step may name a route pricing version, or the day calls start to be charged it
    And a tiered price that names one route pricing version for all its tiers is refused
    And a tiered average with a tier that names neither a version nor a day is refused

  @unit
  Scenario: Every model a public call can reach is offered on the gateway
    When the hosted model list is read for the gateway
    Then "langwatch/instant-preview", "langwatch/evals-preview", "langwatch/judge-preview" and "langwatch/pii-redaction-1" are offered

  @unit
  Scenario: The hosted models never appear in the chat model pickers
    When the chat model picker options are built
    Then none of the four hosted model ids is among them
