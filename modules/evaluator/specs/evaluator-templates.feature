Feature: Evaluator templates
  LangWatch ships evaluator templates as code files: an id, a version, the question it answers,
  the level it runs at, the query it reads and how it judges. Every template judges with an LLM
  judge, a decision model question, code or the query itself; none runs a langevals evaluator.
  An evaluator made from a template records the template's id and version and is never
  re-synced with it. Behind release_online_evaluations_editor. ADR-265.

  @unit
  Scenario: Every shipped template is complete and judges on an engine LangWatch runs itself
    When the shipped templates are listed
    Then each one has a unique id, a positive version, a name, a question and a level
    And each one judges with an LLM judge, a decision model, code or the query
    And none names a langevals evaluator type

  @unit
  Scenario: The conversation-level templates ship
    When the shipped templates are listed
    Then "Task resolved" and "Caller frustration" are there at conversation level
    And both read the whole conversation

  @unit
  Scenario: The safety templates judge on the decision model
    When the shipped templates are listed
    Then "Prompt injection" and "Harmful content" are in the Security section
    And both judge with the decision model and fail when the problem is found

  @unit
  Scenario: Every template's prompt reads only variables its query selects
    When each template's prompt or code is read against its query
    Then every variable it reads is one the query selects

  @unit
  Scenario: A template that names a span says so
    When a template's query holds the span slot
    Then the template names the kind of span it needs and an example name
    And a template without the slot needs no span

  @unit
  Scenario: A span name fills the slot as a quoted literal
    When the slot is filled with a span name holding a quote or a backslash
    Then the query holds the name escaped inside its quotes
    And filling a template that needs a span with no span name is refused

  @unit
  Scenario: A template becomes the evaluator fields the editor writes
    When each template is turned into an evaluator write
    Then an LLM judge or decision model template writes its prompt, model, result type and failing answers
    And a code template writes its code with one input per selected variable
    And a query template writes the column it reads and whether a match fails

  @integration
  Scenario: An evaluator made from a template records the template
    Given a member creates an evaluator from template "task-resolved" version 1
    When the evaluator is read back
    Then it carries templateId "task-resolved" and templateVersion 1

  @unit
  Scenario: Templates are listed only with the online evaluations editor on
    Given a project with release_online_evaluations_editor off
    When its evaluator templates are listed
    Then none are listed
    And with the flag on every shipped template is listed in gallery order

  @unit
  Scenario: An evaluator made from an unknown template is refused
    When a member creates an evaluator naming a template id no template carries
    Then it is refused with evaluator_template_not_found
    And no evaluator is written

  @integration
  Scenario: A previous release reads an evaluator made from a template
    Given an evaluator row with templateId and templateVersion set
    When it is read the way the previous release reads it, without those columns
    Then it parses as an evaluator with every other field intact

  @integration
  Scenario: Editing a template-born evaluator keeps its template
    Given an evaluator made from template "harmful-content"
    When a member saves a new version with a changed prompt
    Then the evaluator still carries templateId "harmful-content"
    And the new version holds the changed prompt

  # No-code tool checks on the query engine: no model call, no cost.

  @unit
  Scenario: The required tool template fails a trace that never called the tool
    When "Required tool called" is filled with the span "get_financials"
    Then its query matches a trace that holds a tool span named "get_financials", in any order
    And it is written as a query engine evaluator that fails on No match

  @unit
  Scenario: The tool argument limit template fails a call above the limit
    When "Tool argument over a limit" is filled with the span "issue_refund"
    Then its query matches a trace where an "issue_refund" tool call has an amount above 200
    And the amount is read from a bare JSON input and from the SDK's {"type":"json","value":…} envelope
    And a call whose amount is missing, null or not a number matches too, so it is never passed unchecked
    And it is written as a query engine evaluator that fails on Matched
    And a trace that never called "issue_refund" does not match, so it passes
