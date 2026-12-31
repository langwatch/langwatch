Feature: Start an online evaluation from templates
  Behind release_online_evaluations_editor, New online evaluation opens on Templates: a gallery of
  evaluator templates grouped by use case, Security among them. Clicking a card opens it in the
  editor, unsaved, so the member sees what it does before turning it on. Your evaluators, under
  Security in the rail, starts from a saved evaluator, reused. The header's middle offers
  Describe it (Langy proposes the evaluation from a plain description); "Build your own" at its right opens the empty editor. The API's Turn on creates one evaluator and one online evaluation per
  template, with the defaults: every match and a 1 USD daily cap each. A template whose query
  names a span needs the caller to name it; the editor offers the names sent in the last 7 days.
  ADR-265.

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

  @integration
  Scenario: The gallery lists templates by use case, Security among them
    When a member opens New online evaluation
    Then the rail lists All templates, then each use case, Security and Your evaluators in one list, each with an icon
    And picking a use case shows its templates with their engine, level and result

  @integration
  Scenario: The rail shows no count before it is read
    Given the templates are still loading
    When a member opens New online evaluation
    Then each entry shows a placeholder where its count goes, never 0
    And once they are read each entry shows how many it lists
    And when they cannot be read no entry of templates shows a count

  @integration
  Scenario: Searching finds templates from every use case
    When a member types "tool" in the template search
    Then the templates whose name or question mention it are listed from every use case

  @integration
  Scenario: Searching finds a template by a word it does not show
    When a member types "hall" in the template search
    Then "Claims not in the sources" is listed, found by "hallucination"
    And typing "jailbreak" lists "Prompt injection"

  @integration
  Scenario: Searching for a language check finds the template on LangWatch Instant
    When a member types "language detection" in the template search
    Then "Replies in the right language" is the only template listed
    And opening it and saving creates an evaluator that judges with LangWatch's decision model

  @integration
  Scenario: A template starts on no decision model that is only for a pick
    Given a self-hosted install whose OpenAI provider names an address other than api.openai.com
    And LangWatch's hosted decision model is not released
    When a member opens a template judged by a decision model
    Then no model is picked, and Save asks to choose one and creates nothing
    And with a second provider that is fully set up, the judge starts on that provider's decision model

  @integration
  Scenario: A search no template matches offers to build your own
    When a member types a word no template carries
    Then no card is listed
    And the page offers to build your own

  @integration
  Scenario: Build your own opens the empty editor
    When a member presses "Build your own" at the right of the header
    Then the editor opens with no template
    And the header's middle offers Templates and Describe it
    And the gallery shows no checkboxes and no Turn on

  @integration
  Scenario: Explain my use case leads the gallery and starts Describe it from the search
    Given a member searched "refund"
    Then "Explain my use case" sits above the templates
    When they press "Describe it" on it
    Then Describe it opens with "refund" written in

  @integration
  Scenario: Describing it opens what Langy proposed in the editor unsaved
    When a member describes what good or bad looks like and presses "Propose it"
    Then Langy proposes the evaluation from the description
    And the editor opens on it, unsaved
    And the editor's address names the proposal without carrying its words
    And saving it creates an evaluator that records no template

  @integration
  Scenario: Back from the proposal returns to the description
    Given a member described an evaluation and the editor opened on what Langy proposed
    When they press Back
    Then Describe it shows the description they wrote
    And its address says Describe it and carries none of the description's words
    And opening Describe it anew starts empty

  @integration
  Scenario: A saved evaluator starts a new online evaluation that reuses it
    Given the project has an evaluator that runs in one online evaluation
    When a member picks Your evaluators in the rail, under Security, and opens it
    Then the editor opens on its judge and that evaluation's query
    And saving it with the judge unchanged creates an online evaluation on the same evaluator

  @integration
  Scenario: Clicking a template card opens it in the editor unsaved
    When a member clicks anywhere on the "Prompt injection" card
    Then the editor opens with its name, level, query and judge filled in
    And no line above the form says which template it came from
    And nothing is turned on until they save it there
    And saving it creates an evaluator that records the template

  @integration
  Scenario: Clicking a template that needs a span asks for the span in the editor
    When a member clicks the "Confirmation code matches" card
    Then the editor opens with the template filled in and the span left to pick

  @integration
  Scenario: A template's LLM judge opens on a model the project can call, which can be changed
    Given a project whose only model provider is Anthropic
    When a member clicks the "Claims not in the sources" card, which an LLM judges
    Then the editor shows an Anthropic model for the judge before anything is turned on
    And picking another model there is the one the saved evaluator judges with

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

  @integration
  Scenario: Switching project starts Describe it afresh
    Given a member described an evaluation and Langy has not answered yet
    When they switch to another project
    Then Describe it starts empty for that project
    And the earlier proposal does not open there

  @integration
  Scenario: Describe it says when Langy could not propose the evaluation
    Given Langy's model call fails
    When a member describes the evaluation and presses Propose it
    Then Describe it shows why, the description stays and the editor does not open
    And editing the description clears the failure

  @integration
  Scenario: Describe it offers Try again only when it could work
    Given Langy's model refuses the request in a way a retry will not fix
    When a member describes the evaluation and presses Propose it
    Then Describe it shows why without Try again
    And picking an example clears the failure

  @integration
  Scenario: Describe it says what is missing when the description is too short
    Given a member wrote "QA" on Describe it
    When they press Propose it, or Ctrl and Enter
    Then the text box says to write at least 3 characters
    And Langy is not asked

  @integration
  Scenario: A saved evaluator is reused with the prompt it holds, whatever its age
    Given a saved evaluator that still holds a default prompt from an earlier version
    When a member starts from it and saves with the judge unchanged
    Then the editor showed that prompt, not today's default
    And no second evaluator is created

  @integration
  Scenario: A saved evaluator edited elsewhere while the editor is open is still reused
    Given a member started from a saved evaluator
    When a teammate changes that evaluator, and the member saves without touching the judge
    Then the online evaluation runs the saved evaluator, with the teammate's change
    And no second evaluator is created

  @integration
  Scenario: A changed judge on a reused evaluator saves a new evaluator
    Given a member started from a saved evaluator
    When they change how to judge before saving, or after a refused save
    Then a new evaluator is created for this online evaluation
    And the saved evaluator is never updated

  @integration
  Scenario: A reused code evaluator is shared only while the query sends its inputs
    Given a member started from a saved code evaluator that takes an input and an output
    When they save with a query that sends only the output
    Then a new evaluator is created with the inputs the query sends
    And with a query that sends both, the saved evaluator is reused
