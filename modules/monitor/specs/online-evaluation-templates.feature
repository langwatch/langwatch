Feature: Start an online evaluation from templates
  Behind release_online_evaluations_editor, New online evaluation opens on Templates: a gallery of
  evaluator templates grouped by use case, Security among them. Clicking a card opens it in the
  editor, unsaved, so the member sees what it does before turning it on; "Skip, build your own"
  opens the empty editor. The API's Turn on creates one evaluator and one online evaluation per
  template, with the defaults: every match and a 1 USD daily cap each. A template whose query
  names a span is filled with the one span name the project has sent in the last 7 days. ADR-265.

  Background:
    Given a project with release_online_evaluations_editor on

  @integration
  Scenario: Turn on creates an evaluator and an online evaluation per template
    Given a member with evaluations:create
    When they turn on "Task resolved", "User frustration" and "Prompt injection" at once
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
  Scenario: The gallery lists templates by use case, Security among them
    When a member opens New online evaluation
    Then the rail lists All templates, then each use case and Security in one list, each with an icon
    And picking a use case shows its templates with their engine, level and result

  @integration
  Scenario: Searching finds templates from every use case
    When a member types "tool" in the template search
    Then the templates whose name or question mention it are listed from every use case

  @integration
  Scenario: Searching finds a template by a word it does not show
    When a member types "hall" in the template search
    Then "Claims not in the sources" and "False success claim" are listed, found by "hallucination"
    And typing "jailbreak" lists "Prompt injection"

  @integration
  Scenario: A search no template matches offers to build your own
    When a member types a word no template carries
    Then no card is listed
    And the page offers to build your own

  @integration
  Scenario: Skip, build your own opens the empty editor
    When a member presses "Skip, build your own" in the header
    Then the editor opens with no template
    And the gallery shows no tabs, no checkboxes and no Turn on

  @integration
  Scenario: Clicking a template card opens it in the editor unsaved
    When a member clicks anywhere on the "Prompt injection" card
    Then the editor opens with its name, level, query and judge filled in
    And nothing is turned on until they save it there
    And saving it creates an evaluator that records the template

  @integration
  Scenario: Clicking a template that needs a span asks for the span in the editor
    When a member clicks the "Confirmation code matches" card
    Then the editor opens with the template filled in and the span left to pick

  @unit
  Scenario: No default judge model is one its provider retired
    Given the provider retired openai/gpt-5-mini and openai/gpt-5-nano
    When a template, the editor or a built-in evaluator picks its default model
    Then the model is a current one, openai/gpt-6-luna
