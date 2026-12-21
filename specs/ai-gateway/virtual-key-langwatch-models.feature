Feature: A virtual key with its own budget calls LangWatch models
  As an admin who splits and caps spend per app with gateway virtual keys
  I want a virtual key to call LangWatch models when I switch them on for it
  So that the key's budget caps that app's spend on our models like any other provider

  # ADR-270. The organisation's payer pays (credits, monthly bill or licence, ADR-252);
  # the key's budget is only a cap, charged by each call's price. Off by default.
  # The key needs a trace project its scopes reach: that project carries the call.
  # Every key written today names one (virtual-key-creation.feature), so no save refuses it.
  # PII routes stay LangWatch API key only. Issue #10830.

  Background:
    Given the release flag "release_langwatch_models_api" is on for the organization

  @unit
  Scenario: A new virtual key has LangWatch models switched off
    When a virtual key is created without naming LangWatch models
    Then its config has LangWatch models switched off

  @unit
  Scenario: Switching LangWatch models on keeps the key's providers and adds the LangWatch models
    Given a virtual key with an OpenAI provider and a trace project its scopes reach
    When LangWatch models are switched on for the key
    Then the key's gateway config lists the LangWatch models that answer System One and Decisions beside its OpenAI provider
    And Judge and PII, which those routes do not answer, are not listed
    And the hosted calls carry the trace project

  @unit
  Scenario: A key whose scopes do not reach its trace project is offered no LangWatch models
    Given a virtual key with LangWatch models switched on
    And its scopes no longer reach its trace project, or it has none from before trace projects were required
    Then the key's gateway config lists no LangWatch model

  @unit
  Scenario: A changed LangWatch model price moves a switched-on key's config version
    Given a virtual key with LangWatch models switched on
    When a LangWatch model's price changes
    Then the key's config version changes

  @unit
  Scenario: A virtual key with LangWatch models switched on calls System One
    Given a virtual key with LangWatch models switched on and a budget
    When the client POSTs /v1/systemone with model "langwatch/instant-preview"
    Then the call goes to the LangWatch models door as operation "systemone"
    And the door is told the key's id

  @unit
  Scenario: A virtual key with LangWatch models switched on calls Decisions
    Given a virtual key with LangWatch models switched on
    When the client POSTs /v1/decisions with model "langwatch/instant-preview"
    Then the call goes to the LangWatch models door as operation "decisions"

  @unit
  Scenario: The model list shows LangWatch models to a key with them switched on
    Given a virtual key with LangWatch models switched on and an OpenAI provider
    When the client GETs /v1/models
    Then the list holds the LangWatch models and the OpenAI models
    And the list holds no PII model

  @unit
  Scenario: A virtual key at its budget is refused before any model runs
    Given a virtual key with LangWatch models switched on
    And its blocking budget is spent
    When the client POSTs /v1/systemone with model "langwatch/instant-preview"
    Then the call is refused with status 402 and code "budget_exceeded"
    And the LangWatch models door is not asked

  @unit
  Scenario: A virtual key without LangWatch models switched on is refused as today
    Given a virtual key with an OpenAI provider and LangWatch models switched off
    When the client POSTs /v1/systemone with model "langwatch/instant-preview"
    Then the call is refused with code "model_not_allowed"
    And the LangWatch models door is not asked

  @unit
  Scenario: A virtual key's PII calls stay refused
    Given a virtual key with LangWatch models switched on
    When the client POSTs /v1/pii/detect or /v1/pii/redact
    Then the call is refused with code "model_not_allowed"
    And the LangWatch models door is not asked

  @unit
  Scenario: The door hands the key's id to the judge
    Given a System One call from a virtual key through the LangWatch models door
    When the door asks the judge
    Then the judge call names the key's id

  @unit
  Scenario: A LangWatch API key's call charges its budgets as before
    Given a System One call from a LangWatch API key through the LangWatch models door
    When the door asks the judge
    Then the judge call names no virtual key

  @unit
  Scenario: The organisation's payer pays a virtual key's call
    Given an organisation with prepaid credits
    And a System One call from a virtual key with a budget
    When the door answers the call
    Then the payer is asked for the organisation
    And the call is billed as a model call

  @unit
  Scenario: A virtual key's call is refused while its organisation has no LangWatch models
    Given an organisation without the LangWatch models release
    And a System One or Decisions call from a virtual key with LangWatch models switched on
    When the door answers the call
    Then the call is refused with code "model_not_allowed"
    And the judge is not asked and nothing is charged

  @unit
  Scenario: A release read that outlasts the call's deadline refuses with a retry
    Given the LangWatch models release read has not answered when the door's deadline passes
    When a virtual key's System One call is at the door
    Then the call is refused with 503 "hosted_service_unavailable"
    And neither the payer nor the judge is asked

  @integration
  Scenario: The drawer offers LangWatch models only where the organisation has them
    Given an organisation without the LangWatch models release
    When an admin edits a virtual key
    Then the drawer shows no "LangWatch models" switch

  @unit
  Scenario: The spend row of a virtual key's call names the key
    Given a judged call from a virtual key priced at 0.10 USD
    When the judge's priced call is recorded as spend
    Then the row names the key's id
    And the row's cost is the customer price of 0.10 USD

  @unit
  Scenario: A virtual key's call charges its owner's budgets too
    Given a personal virtual key with LangWatch models switched on
    When the judge's priced call is recorded as spend
    Then the row names the key's owner
    And the spend confirm carries the owner as the principal the budget debit looks up

  @integration
  Scenario: The key's budget rises by the call's price
    Given a virtual key with LangWatch models switched on and a 1 USD budget
    When a judged call from the key is priced at 0.10 USD
    Then the key's budget spend rises by 0.10 USD

  @integration
  Scenario: The virtual key drawer switches LangWatch models on
    Given an admin edits a virtual key with a trace project
    Then the drawer shows a "LangWatch models" switch, off
    When the admin switches it on and saves
    Then the key is saved with LangWatch models switched on

  @unit
  Scenario: A key moved to another project calls with the project its config names
    Given a virtual key with LangWatch models switched on, signed in while its trace project was A
    And its config was refreshed after the key moved to trace project B
    When the client POSTs /v1/systemone with model "langwatch/instant-preview"
    Then the LangWatch models door is asked for project B
