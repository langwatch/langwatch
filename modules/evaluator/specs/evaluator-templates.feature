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
  Scenario: Every template judges application traffic only
    When the shipped templates are listed
    Then each one's query keeps only what the agent's application sent, as a new evaluation's does
    And a template that judges experiments and simulations too has to be named with its reason

  @unit
  Scenario: Every proposal judges application traffic only
    When the model's draft reads the input and output, the whole trace or the conversation
    Then the proposal's query keeps only what the agent's application sent

  @unit
  Scenario: The conversation-level templates ship
    When the shipped templates are listed
    Then "Problem solved" and "User frustration" are there at conversation level
    And both read the whole conversation

  @unit
  Scenario: A test result belongs to the template that ships
    Given the results of LangWatch's own tests, kept in one file
    Then each names a template that ships, at its version, with the query and judge it was tested on

  @unit
  Scenario: The gallery leads with what most teams look for
    When the shipped templates are listed
    Then "Prompt injection", "Missing sources", "User frustration", "Problem solved" and "Tool was called" come first
    And "Confirmation code matches" comes last

  @unit
  Scenario: Every template carries the words people search for
    When the shipped templates are listed
    Then each one carries search words its name and question do not say
    And "Missing sources" is found by "hallucination", "groundedness" and "faithfulness"
    And "Prompt injection" is found by "jailbreak" and "Harmful content" by "toxicity"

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

  @unit
  Scenario: No template saves an ask the editor does not show
    When each template is turned into an evaluator write
    Then none carries extra questions or reasons on fail

  @unit
  Scenario: Decision templates still answer the reasons field, empty
    Given published SDKs read a decision template's reasons
    When a client lists the templates
    Then every template judged by a decision model answers with an empty list of reasons

  @unit
  Scenario: A tool call check leads the Deterministic templates
    When the shipped templates are listed
    Then "Tool was called" comes before every other template the query itself judges

  @unit
  Scenario: A reply that apologises and then answers is not a refusal
    When "Refused to help" is read
    Then its prompt answers false for a reply that says sorry or refuses first and then answers

  @unit
  Scenario: The language check compares the reply with the person's last message
    When "Replies in the right language" is read
    Then it judges the input and the output on the decision model and fails on true
    And its prompt leaves out names, titles, code and quotes in another language
    And its prompt lets the person ask for a reply, a text or a translation in another language
    And it is found by "language detection" and "translation"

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

  # No-code tool checks on the query engine: no model call, no cost. These
  # scenarios pin the query text; its verdicts on ClickHouse were replayed by hand.

  @unit
  Scenario: The required tool template fails a trace that never called the tool
    When "Tool was called" is filled with the span "get_financials"
    Then its query sets matched for trace ids that hold a tool span named "get_financials"
    And it is written as a query engine evaluator that fails on No match

  @unit
  Scenario: The refund template matches every trace that gave a refund
    When "Refund issued" is filled with the span "issue_refund"
    Then its query reads only traces that hold a tool span named "issue_refund"
    And its query sets matched for trace ids that hold that span, not for every trace it reads
    And each one is Matched and passes, so its matches a day are the traces that gave a refund

  @unit
  Scenario: A template never passes a picked trace without the tool it is about
    Given a trace with no call of the tool, picked for a test, which reads it without the query's conditions
    When "Refund issued" or "Confirmation code matches" is tested on it
    Then the refund template reads No match
    And the confirmation code template says the trace has no result of the tool, and neither passes nor fails it

  @unit
  Scenario: The token template fails a trace far above the project's average
    When "Token spike" is read
    Then its query sets matched when the trace used more than 3 times the average tokens
    And the average is over the project's application traces of the last 3 days that called a model
    And those 3 days are all inside what a live check reads, which starts 3 days before the earliest trace it judges
    And it is written as a query engine evaluator that fails on Matched

  @unit
  Scenario: The tool argument limit template fails a call above the limit
    When "Amount over the limit" is filled with the span "issue_refund"
    Then its query sets matched for trace ids with an "issue_refund" tool span
    And that span's amount, read bare and from the {"type":"json","value":…} envelope, is above 200
    And otherwise, it sets matched when that amount is not a JSON number at either place
    And it is written as a query engine evaluator that fails on Matched

  # Langy proposes an evaluation from a plain description. The
  # model picks what to read and words the question; the statement and the
  # judge shape come from the shipped templates.

  @unit
  Scenario: A description becomes a yes or no evaluation on what it reads
    Given the model proposes "Wrong opening hours" reading the conversation
    When the proposal is built
    Then it is a conversation level evaluation on the conversation statement
    And its judge is a pass or fail question on the decision model that fails on true

  @unit
  Scenario: A proposed prompt that names no variable is told what to read
    Given the model proposes a prompt reading input and output that names neither
    When the proposal is built
    Then the prompt starts by reading {{input}} and {{output}}

  @unit
  Scenario: A proposed prompt names only what its query selects
    Given the model proposes a prompt that reads the conversation and names {{input}}
    When the proposal is built
    Then the prompt reads {{conversation}} and keeps "input" as a plain word
    And the editor can save it as it is

  @unit
  Scenario: A proposal is refused without the online evaluations editor
    Given a project with release_online_evaluations_editor off
    When a member asks for an evaluation from a description
    Then it is refused with evaluator_templates_not_enabled
    And the project's model is never called

  @unit
  Scenario: A proposal the model could not write is an AI call failure
    When the model answers without a valid proposal, on any provider
    Then it is refused with ai_call_failed for "Describe an evaluation", not retryable
    And when the provider times out or is down it is refused with ai_call_failed, retryable

  @unit
  Scenario: A failure of LangWatch's own while proposing is not blamed on the model
    When the project's model cannot be read from the database
    Then the failure is passed on as it is, not as ai_call_failed

  @unit
  Scenario: The proposal instructions say which JSON fields to answer with
    Given a model on OpenAI, which is asked for JSON without the schema
    When Langy is asked to propose an evaluation
    Then its instructions ask for a JSON object, its four fields and the three things it can read

  @unit
  Scenario: A question about what was said reads the words, not the whole trace
    When Langy is asked to propose an evaluation
    Then its instructions say to read the input and output, or the conversation, for what was said
    And to read the whole trace only for a question about tool calls, or about something the agent looked up

  @unit
  Scenario: Every example is a whole answer
    Given a model that answers in the shape of the examples it is shown
    When Langy is asked to propose an evaluation
    Then every example carries the name, the question, what it reads and the prompt

  @unit
  Scenario: Describing what a shipped template checks proposes that template's words
    When Langy is asked to propose an evaluation
    Then its instructions say to answer with an example as it is when it already checks what is described
    And "Replies in the right language" is one of the examples

  @unit
  Scenario: The proposal instructions copy the shipped templates
    When Langy is asked to propose an evaluation
    Then its instructions carry every shipped yes or no template as an example
