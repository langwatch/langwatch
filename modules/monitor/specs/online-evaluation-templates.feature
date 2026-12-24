Feature: Start an online evaluation from templates
  Behind release_online_evaluations_editor, New online evaluation opens on Templates: a gallery of
  evaluator templates grouped by use case, with a Security section. Ticking several and pressing
  Turn on creates one evaluator and one online evaluation per template, with the defaults: every
  match and a 1 USD daily cap each. A template whose query names a span is filled with the one
  span name the project has sent in the last 7 days; with none or several, it opens in the
  editor to pick one. Clicking a card opens it in the editor, unsaved. ADR-265.

  Background:
    Given a project with release_online_evaluations_editor on

  @integration
  Scenario: Turn on creates an evaluator and an online evaluation per template
    Given a member with evaluations:create
    When they turn on "Task resolved", "Caller frustration" and "Prompt injection" at once
    Then three evaluators are created, each carrying its template id and version
    And three enabled online evaluations are created, each running its evaluator
    And each one runs on every match with a 1 USD daily cap at the template's level

  @integration
  Scenario: A conversation-level template turns on with the default end rule
    When a member turns on "Task resolved"
    Then its online evaluation runs at conversation level
    And it ends on the ended attribute or after 30 quiet minutes

  @integration
  Scenario: A safety template turns on judging with the decision model
    When a member turns on "Harmful content" with no decision model named
    Then its evaluator judges with LangWatch's decision model
    And a decision model named in the request is used instead
    And a request naming a model that is not a decision model is refused with nothing created

  @integration
  Scenario: A template that needs a span turns on with the span named
    When a member turns on "Confirmation code matches" naming span "book_appointment"
    Then the online evaluation's query reads the span "book_appointment"

  @integration
  Scenario: A template that needs a span is refused without one
    When a member turns on "Confirmation code matches" naming no span
    Then it is refused with monitor_template_needs_span
    And nothing is created for any template in the request

  @integration
  Scenario: An unknown template is refused before anything is created
    When a member turns on a known template and a template id no template carries
    Then it is refused with evaluator_template_not_found
    And nothing is created

  @integration
  Scenario: A template refused while turning on undoes the ones before it
    When a member turns on two templates and the second is refused while it is created
    Then the refusal is returned
    And the first template's online evaluation and evaluator are removed

  @integration
  Scenario: Turning on templates is refused with the editor flag off
    Given release_online_evaluations_editor is off for the project
    When a member turns on "Task resolved"
    Then it is refused with monitor_templates_not_enabled
    And the span names for a template slot are refused the same way

  @integration
  Scenario: Turning on templates needs evaluations:create
    Given a member without evaluations:create
    When they turn on "Task resolved"
    Then the request is refused as forbidden

  @integration
  Scenario: The span names a project sent are listed for the slot
    Given the project sent tool spans "book_appointment" and "cancel_appointment" in the last 7 days
    When the span names for the slot are asked for
    Then both names are listed, the most sent first

  @integration
  Scenario: A failed span name read is an error, not an empty list
    Given the project's spans cannot be read
    When the span names for the slot are asked for
    Then the request fails, so the editor offers Retry rather than saying no spans were sent

  @unit
  Scenario: A ticked template that needs a span fills it only when one span name fits
    When Turn on reads a ticked template that needs a span
    Then with exactly one span name seen it turns on with that name
    And with none or several it opens in the editor instead

  @integration
  Scenario: The gallery lists templates by use case and Security
    When a member opens New online evaluation
    Then the Templates tab lists the use cases and Security
    And picking a use case shows its templates with their engine, level and result

  @integration
  Scenario: Searching finds templates from every use case
    When a member types "tool" in the template search
    Then the templates whose name or question mention it are listed from every use case

  @integration
  Scenario: Ticking templates and pressing Turn on turns them all on
    When a member ticks "Task resolved" and "Caller frustration" and presses Turn on
    Then both are turned on in one request
    And the list of online evaluations opens with a notice naming how many went live

  @integration
  Scenario: A failed Turn on keeps the selection and says why
    When Turn on is refused
    Then the selection stays ticked
    And the reason is shown

  @integration
  Scenario: A ticked template that needs an ambiguous span opens in the editor
    Given the project sent two tool span names in the last 7 days
    When a member ticks "Confirmation code matches" and presses Turn on
    Then the editor opens with the template filled in and the span left to pick

  @integration
  Scenario: Clicking a template card opens it in the editor unsaved
    When a member clicks the "Prompt injection" card
    Then the editor opens with its name, level, query and judge filled in
    And saving it creates an evaluator that records the template

  @integration
  Scenario: Turn on judges with a model the project can call
    Given a project whose only model provider is Anthropic, or Azure with its own deployment
    When a member turns on "Task resolved", which an LLM judges
    Then its evaluator names a model of that provider

  @integration
  Scenario: Turn on asks for a model provider when an LLM judge has none
    Given a project with no enabled model provider
    When a member turns on "Prompt injection" and "Task resolved", which an LLM judges
    Then it is refused with model_not_configured and nothing is created
    And "Prompt injection" alone turns on, since it calls no model of the project

  @unit
  Scenario: No default judge model is one its provider retired
    Given the provider retired openai/gpt-5-mini and openai/gpt-5-nano
    When a project with only OpenAI starts an LLM judge, or a built-in evaluator picks its default
    Then the model is a current one
