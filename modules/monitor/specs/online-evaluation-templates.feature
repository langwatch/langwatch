Feature: Start an online evaluation from templates
  Behind release_online_evaluations_editor, New online evaluation opens on one page. At its top
  the member says what evaluator to build and Langy proposes it. Under that come the project's own
  evaluators, reused, then the templates. The rail lists the templates by use case, Security among
  them; picking one, or a search, shows only that list. Clicking a card opens it in the editor,
  unsaved, so the member sees what it does before turning it on. "Build your own" at the right of
  the header opens the empty editor. The API's Turn on creates one evaluator and one online evaluation per
  template, with the defaults: every match and a 1 USD daily cap each. A template whose query
  names a span needs the caller to name it; the editor offers the names sent in the last 7 days.
  ADR-265.

  Background:
    Given a project with release_online_evaluations_editor on

  @integration
  Scenario: Turn on creates an evaluator and an online evaluation per template
    Given a member with evaluations:create
    When they turn on "Problem solved", "User frustration" and "Prompt injection" at once
    Then three evaluators are created, each carrying its template id and version
    And three enabled online evaluations are created, each running its evaluator
    And each one runs on every match with a 1 USD daily cap at the template's level

  @integration
  Scenario: A conversation-level template turns on with the default end rule
    When a member turns on "Problem solved"
    Then its online evaluation runs at conversation level
    And it ends on the ended attribute or after 30 quiet minutes

  @integration
  Scenario: A safety template turns on judging with the decision model
    When a member turns on "Harmful content" with no decision model named
    Then its evaluator judges with LangWatch's decision model, on the id the editor saves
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
    When a member turns on "Problem solved"
    Then it is refused with monitor_templates_not_enabled
    And the span names for a template slot are refused the same way

  @integration
  Scenario: Turning on templates needs evaluations:create
    Given a member without evaluations:create
    When they turn on "Problem solved"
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
    Then the rail lists All templates, then each use case and Security, each with an icon in the same quiet colour
    And a card shows its engine, name, description and whom it is for
    And picking a use case shows its templates without saying whom they are for

  @integration
  Scenario: The start page asks what to evaluate over the templates
    When a member opens New online evaluation
    Then the page's question sits over "Or choose a template"
    And picking a category or searching shows only the list
    And going back to All templates shows the question again, with what the member had written

  @integration
  Scenario: The project's own evaluators come first
    Given the project has 5 evaluators
    When a member opens New online evaluation
    Then the rail starts with Your evaluators
    And the 4 most used are listed over the templates, with a way to see all 5

  @unit
  Scenario: Every evaluator an online evaluation can run starts a new evaluation
    Given the project has an LLM judge, a code evaluator, an exact match, a deterministic evaluator and a personal data evaluator
    When a member opens Your evaluators
    Then each of them is listed
    And a workflow evaluator is not, for it is picked in How to judge
    And a saved ready-made check is listed too
    And one that compares two outputs, or whose service is not set up, is not

  @integration
  Scenario: A saved ready-made check starts a new online evaluation that runs it as it is
    Given the project has a ready-made content safety check
    When a member starts from it under Your evaluators
    Then How to judge shows it as a Ready-made check with nothing to edit there
    And saving creates the online evaluation on that evaluator, and no evaluator is created or changed

  @integration
  Scenario: A project with no evaluator is offered none
    Given the project has no evaluator
    When a member opens New online evaluation
    Then neither the rail nor the page mentions Your evaluators

  @integration
  Scenario: Evaluators that cannot be read stay in the rail
    Given the project's evaluators cannot be read
    When a member picks Your evaluators in the rail
    Then the page says why and offers to try again

  @integration
  Scenario: A template LangWatch tested says so
    Given a test result for the version of "Prompt injection" that ships
    Then its card says "Tested by LangWatch" beside the name and its accuracy at the top right
    And a template judged by a model the project chooses names the model it was tested with
    And a template with no result says neither

  @integration
  Scenario: The box suggests what the project's own traces call for
    Given the project sent traces in the last 7 days
    When a member clicks into the box
    Then three suggestions written from those traces take the place of the examples
    And picking one writes it into the box
    And nothing is asked for before the click

  @integration
  Scenario: The box keeps its examples when there is nothing better
    Given the project sent no trace, or the suggestions could not be made
    When a member clicks into the box
    Then the examples stay and no error is shown

  @integration
  Scenario: A member who may not read traces keeps the examples
    Given a member with evaluations:manage and without traces:view
    When they click into the box
    Then the examples stay, no suggestion is asked for and no error is shown

  @unit
  Scenario: Suggestions need the permission to read traces
    Given a member with evaluations:manage and without traces:view
    When suggestions are asked for
    Then the request is refused as forbidden and no trace is read

  @unit
  Scenario: A project that hides a text from anyone gets no suggestions
    Given a privacy rule hides the input, the output, tool calls or an attribute from some members
    When suggestions are asked for
    Then none are answered, no trace is read and no model is called
    And the same goes while the privacy rules cannot be read

  @unit
  Scenario: A privacy rule switched on hides the suggestions kept before it
    Given suggestions kept earlier the same day
    When a privacy rule then hides the input, the output or tool calls from some members
    Then none are answered

  @unit
  Scenario: Suggestions are written once a day for a project
    When suggestions are asked for twice on one day
    Then the project's fast model reads the start of a few of the latest application traces once
    And the second answer is the first one, kept
    And a day later the traces are read again

  @unit
  Scenario: A project with no trace calls no model for suggestions
    Given the project sent no trace in the last 7 days
    When suggestions are asked for
    Then none are answered, no model is called and nothing is kept

  @unit
  Scenario: Suggestions that could not be made are asked for again
    When the model times out or answers without suggestions
    Then it is refused with ai_call_failed for "Evaluator suggestions"
    And nothing is kept, so the next member's click asks again

  @unit
  Scenario: Suggestions are refused without the online evaluations editor
    Given a project with release_online_evaluations_editor off
    When suggestions are asked for
    Then it is refused with monitor_templates_not_enabled and no trace is read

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
    Then "Missing sources" is listed, found by "hallucination"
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
    And the gallery shows no checkboxes and no Turn on

  @integration
  Scenario: Describing it opens what Langy proposed in the editor unsaved
    When a member writes what evaluator they want and presses "Propose it"
    Then Langy proposes the evaluation from the description
    And the editor opens on it, unsaved
    And the editor's address names the proposal without carrying its words
    And saving it creates an evaluator that records no template

  @integration
  Scenario: Back from the proposal returns to the description
    Given a member described an evaluation and the editor opened on what Langy proposed
    When they press Back
    Then the box shows the description they wrote
    And the page's address carries none of the description's words
    And opening New online evaluation anew starts empty

  @integration
  Scenario: A saved evaluator starts a new online evaluation that reuses it
    Given the project has an evaluator that runs in one online evaluation
    When a member picks Your evaluators in the rail and opens it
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
    When a member clicks the "Missing sources" card, which an LLM judges
    Then the editor shows an Anthropic model for the judge before anything is turned on
    And picking another model there is the one the saved evaluator judges with

  @integration
  Scenario: Turn on judges with a model the project can call
    Given a project whose only model provider is Anthropic, or Azure with its own deployment
    When a member turns on "Problem solved", which an LLM judges
    Then its evaluator names a model of that provider

  @integration
  Scenario: Turn on asks for a model provider when an LLM judge has none
    Given a project with no enabled model provider
    When a member turns on "Prompt injection" and "Problem solved", which an LLM judges
    Then it is refused with model_not_configured and nothing is created
    And "Prompt injection" alone turns on, since it calls no model of the project

  @unit
  Scenario: No default judge model is one its provider retired
    Given the provider retired openai/gpt-5-mini and openai/gpt-5-nano
    When a project with only OpenAI starts an LLM judge, or a built-in evaluator picks its default
    Then the model is a current one

  @integration
  Scenario: A proposal still opens after a category or a search is picked
    Given a member described an evaluation and Langy has not answered yet
    When they pick a category or search the templates, and Langy answers
    Then the editor opens on what Langy proposed

  @integration
  Scenario: Switching project starts the description afresh
    Given a member described an evaluation and Langy has not answered yet
    When they switch to another project
    Then the box starts empty for that project
    And the earlier proposal does not open there

  @integration
  Scenario: The page says when Langy could not propose the evaluation
    Given Langy's model call fails
    When a member describes the evaluation and presses Propose it
    Then the page shows why, the description stays and the editor does not open
    And editing the description clears the failure

  @integration
  Scenario: Try again is offered only when it could work
    Given Langy's model refuses the request in a way a retry will not fix
    When a member describes the evaluation and presses Propose it
    Then the page shows why without Try again
    And picking an example clears the failure

  @integration
  Scenario: The box says what is missing when the description is too short
    Given a member wrote "QA" in the box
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
