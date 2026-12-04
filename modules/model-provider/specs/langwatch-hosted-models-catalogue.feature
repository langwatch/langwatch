Feature: LangWatch's own models are one list with their listed prices
  As LangWatch selling its own models
  I want the four models, their names, aliases and listed prices in one place
  So that the model list, the docs and the pickers read the same numbers
  And so a listed price can never drift from what a call is charged

  # Listed prices are Andrei's reviewed numbers. Instant and PII equal the charge.
  # Evals and Judge are averages of the per-call charge (cost x 1.3, ADR-190).

  @unit
  Scenario: The hosted list holds the four LangWatch models
    When the hosted model list is read
    Then it holds "langwatch/instant-preview", "langwatch/evals-preview", "langwatch/judge-preview" and "langwatch/pii-redaction-1" in that order
    And each has a label, a description and a listed price

  @unit
  Scenario: The listed prices are the reviewed prices
    When the hosted model list is read
    Then Instant is listed at 0.055 USD per 1M input tokens and 0 per 1M output tokens
    And Evals and Judge are each listed at 0.13 USD per 1M input tokens and 0.65 per 1M output tokens, marked as an average
    And PII Redaction 1 is listed at 0.50 USD per 1M characters

  @unit
  Scenario: Instant's listed price is the price Instant Evals charges
    When Instant's listed input price is compared with the Instant Evals rate times its markup
    Then they are equal to three decimal places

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
    And each names the judge route pricing version its average was taken from

  @unit
  Scenario: Only the models a public call can reach are offered on the gateway
    When the hosted model list is read for the gateway
    Then "langwatch/instant-preview", "langwatch/evals-preview" and "langwatch/pii-redaction-1" are offered
    And "langwatch/judge-preview" is not offered until it can answer a public call

  @unit
  Scenario: The hosted models never appear in the chat model pickers
    When the chat model picker options are built
    Then none of the four hosted model ids is among them
