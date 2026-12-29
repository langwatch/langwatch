Feature: An online evaluation's LLM judge runs in TypeScript
  As a LangWatch user
  I want one LLM judge that answers pass/fail, a score or a category, and that fails a run on
  the answers I mark as bad
  So that a judge's verdict follows what I mean, and each run records what it cost

  An online evaluation whose evaluator version resolves to the LLM judge engine is judged in the
  evaluation module through `ModelProviderApi.judgeStructured` (ADR-236, ADR-238), whatever the
  project's release_online_evaluations_editor says (ADR-292). The variables are the trace data
  the monitor maps today.

  # --- Routing ---

  @unit
  Scenario: An LLM judge engine runs in TypeScript
    Given a monitor whose evaluator version is the LLM judge engine with a pass/fail result
    When an evaluation runs for a trace
    Then the judge is asked through judgeStructured with the evaluator's model
    And langevals is never called

  @unit
  Scenario: The editor flag does not decide where an LLM judge runs
    Given a project with release_online_evaluations_editor off, or one whose flag read fails
    When an LLM judge evaluation runs for a trace
    Then the judge is asked through judgeStructured and langevals is never called
    And it reads the corrections saved with its evaluator

  @unit
  Scenario: A judge written as messages reads the fields its messages name
    Given an LLM judge whose user message names {{expected_output}}, which its mapping fills
    When an evaluation runs for a trace, whatever the editor flag says
    Then the judge is asked with that field
    And a trace that has no expected output is skipped, the skip names the field and no model is asked

  @unit
  Scenario: A judge model the project did not enable is refused online too
    Given an online evaluation whose judge model is not enabled for the project
    When it runs with the editor flag on or off
    Then the run is refused before any model is asked

  @unit
  Scenario: A judge saved with no engine runs as the judge its settings name
    Given an online evaluation of an earlier release whose saved version names no engine
    When it runs an LLM judge for a trace
    Then the judge is asked through judgeStructured with the model its settings name

  @unit
  Scenario: A judge on a decision model and a specialised check do not run as an LLM judge
    When a judge on a decision model, or a specialised check, evaluates a trace
    Then judgeStructured is never called

  @unit
  Scenario: An LLM judge on a server with no NLP service says so
    Given a server that names no NLP service, or one whose name does not resolve
    When an LLM judge evaluates a trace
    Then the evaluation is an error that says LLM judges need the NLP service
    And it names no model provider, and langevals is not asked
    And a queued run is tried again, and ends with the same text

  @unit
  Scenario: An LLM judge whose model host the server does not allow says who can allow it
    Given a judge whose model provider has an address the server's outbound policy refuses
    When the judge evaluates a trace
    Then the evaluation is an error that says this server does not allow the address, and to ask the administrator
    And it names neither the host nor the setting

  # It is set up but fails. A guardrail that was never set up lets the text through.
  @integration
  Scenario: A guardrail whose model address the server refuses blocks
    Given a guardrail whose judge has a model address the server's outbound policy refuses
    When the guardrail is called
    Then the call answers passed false, and its hint says to check the address first

  @unit
  Scenario: The online run hands the execution the engine of the version it resolved
    Given a monitor whose label points at an LLM judge version
    When an evaluation runs for a trace
    Then the execution is handed that version's engine on the monitor it runs for

  # --- The judge call ---

  @unit
  Scenario: The judge reads the prompt as instructions and the mapped trace data as content
    Given an LLM judge whose prompt names {{output}}
    When it judges a trace with an input and an output
    Then the system turn holds the evaluator's own prompt, with "the output below" in place of {{output}}
    And the user turn carries the input section and the task with {{output}} filled
    And the output is sent once, inside the task, not again as its own section

  # A model that reads "{{output}}" in its instructions can judge those letters as the content. The
  # pointer is the same on every run, so the system turn stays a prefix a provider can cache.
  @unit
  Scenario: The system turn holds no unfilled placeholder
    Given a pass/fail, a score and a category judge whose prompts name the input, the output and a variable of their own
    When each judges two traces
    Then the system turn says the user turn holds the instructions with the content filled in
    And it points at each name in the user turn and holds none in braces
    And the system turn is the same for both traces

  @unit
  Scenario: A judge that names no placeholder keeps its system turn
    Given an LLM judge whose prompt names no placeholder
    When it judges a trace
    Then the system turn holds the prompt word for word

  @unit
  Scenario: A system message reads a content field the run does not carry as empty
    Given a judge written as messages whose system message names {{input}}
    When it judges a trace with only an output that itself holds the text "{{input}}"
    Then the system turn holds no {{input}}, and the output is sent as it is

  @unit
  Scenario: A missing value is sent empty
    Given a judge whose prompt names {{output}}, {{expected_output}} and {{my_template}}
    When it judges a trace with an input and no value for any of them
    Then the user turn holds the first two empty, and no braces for them
    And {{my_template}}, which the evaluation does not declare, stays as it was typed

  @unit
  Scenario: The judge's schema and deadline survive the model provider's call
    When a pass/fail, a score and a category judge each run
    Then the schema handed to judgeStructured names the boolean, the number or the category labels as an enum
    And the request carries its deadline
    And a label outside the categories records an error, not a verdict
    And the model provider's own suite proves such a schema and deadline reach the model call

  # A rerun of the same trace drifted at the provider's default temperature (a score moved by 0.13
  # across five reruns, a wrong answer passed one time in three); at temperature 0 it did not.
  @unit
  Scenario: The judge asks for a deterministic verdict
    When a pass/fail, a score and a category judge each run
    Then each judgeStructured request asks for a deterministic verdict
    And the model provider's own suite proves that runs at temperature 0 only where the model accepts one

  # With the pass/fail wording, long content scored about 0.2 higher here than in langevals.
  @unit
  Scenario: A score judge asks in the words langevals asks in
    Given a score judge with the range 1 to 5
    When it judges a trace
    Then the system turn and the verdict tool's fields use langevals llm_score's wording, so a judge moved off langevals keeps its scores
    And the system turn and the task name the range

  @unit
  Scenario: A category judge lists its categories and may only answer one of them
    Given a category judge with the categories "solved" and "unsolved"
    When it judges a trace
    Then the task lists both categories with their descriptions
    And the system turn and the verdict tool's fields use langevals llm_category's wording, so a judge moved off langevals keeps its labels
    And the verdict schema only accepts "solved" or "unsolved"

  @unit
  Scenario: A category label in other case, spacing or quotes is read as that category
    Given a category judge with the categories "not applicable" and "Pass"
    When the judge answers "Not Applicable", " pass " or "\"Pass\""
    Then the run records "not applicable" or "Pass", the category's own name
    And an answer that matches no category, or two of them, is still refused

  @unit
  Scenario: A label outside the categories records which field the judge got wrong
    Given a category judge whose model answers a label that is not one of its categories
    When the LLM judge runs
    Then the run records an error saying the judge returned no verdict
    And the error names the label field and the categories it had to pick from, never the judged content

  @unit
  Scenario: A paid judge call without a valid verdict records its cost on the error
    Given a judge whose model answers at a cost, without a valid verdict
    When the LLM judge runs
    Then the run records an error that carries the call's cost
    And a call that cost nothing records zero, and a call the provider refused records none

  @unit
  Scenario: A judge written as messages sends them in order with the variables filled
    Given an LLM judge whose settings hold a system message, a user message reading {{output}},
      an assistant message and a last user message
    When it judges a trace with an output
    Then the system turn is the system message with the verdict framing
    And the user and assistant turns follow in their order, with {{output}} filled
    And the output is sent once, where the user message names it

  @unit
  Scenario: A judge written as messages still sends the content its messages do not name
    Given an LLM judge whose messages name {{output}} but not the input
    When it judges a trace with an input and an output
    Then the last user turn opens with the input section

  @unit
  Scenario: A judge whose messages end on an assistant message asks for the verdict last
    Given an LLM judge whose last message is an assistant message
    When it judges a trace
    Then a user turn follows it, so the verdict is asked of a user turn

  @unit
  Scenario: Messages with no text read as the prompt
    Given an LLM judge whose saved messages are empty or not a list of messages
    When it judges a trace
    Then the judge reads its prompt as a judge without messages does

  @unit
  Scenario: A judge with nothing to read is skipped without a call
    Given a trace whose mapped input, output and contexts are all empty
    When the LLM judge runs
    Then the run is skipped with "No content to evaluate" and no model is called

  @unit
  Scenario: A judge whose prompt names a filled variable reads it as its content
    Given a trace whose input, output and contexts are empty
    And the prompt names {{conversation}}, which the query fills with the conversation transcript
    When the LLM judge runs
    Then the model is called with the transcript in the task

  @unit
  Scenario: A category judge with no categories is skipped without a call
    Given a category judge whose saved settings list no categories
    When it runs
    Then the run is skipped and no model is called
    And the catalogue default categories are read only when the setting is unset

  @unit
  Scenario: Content over the judge's max tokens is cut keeping both ends
    Given a judge whose max tokens is far below the length of a trace's output
    When it judges the trace
    Then the output is cut keeping its opening and its ending
    And the run's details say how many tokens were left out

  @unit
  Scenario: A prompt that leaves no room within the max tokens skips the run
    Given a judge whose prompt alone fills its max tokens
    When it runs
    Then the run is skipped saying the prompt leaves no room, and no model is called

  @unit
  Scenario: A prompt variable never takes the room of the content
    Given a judge whose prompt names a variable and content that together are over its max tokens
    When it runs
    Then the content keeps the room it needs, or half when it needs more
    And a variable the prompt names twice counts twice
    And variables that fit beside a long output are filled in while the output is cut
    And a variable is left out, and named in the details, only when no useful part of it fits

  @unit
  Scenario: A prompt variable a little too large is cut keeping both ends
    Given a judge with an output and a policy that are together over its max tokens
    When the policy does not fit in the room the output leaves
    Then the judge reads the output whole and the policy cut keeping its opening and its ending
    And the run's details name the variable that was cut

  @unit
  Scenario: A name and the text that fills it are not both counted
    Given a judge whose prompt names {{answer}} 80 times
    When the prompt filled with a short answer fits its max tokens
    Then the judge is asked with every {{answer}} filled

  @unit
  Scenario: A run with only variables too large to cut is skipped
    Given a judge whose prompt leaves room for no useful part of its only variable
    When it runs with no input, output or contexts
    Then the run is skipped saying the max tokens leave no room, and no model is called

  @unit
  Scenario: Max tokens of 0 reads as the default budget
    Given a judge whose max tokens is 0
    When it judges a short trace
    Then the run is judged within the default budget, not skipped

  @unit
  Scenario: The judge's budget is capped by its model's window less room for the answer
    Given a judge on a model whose input window is 128000 tokens, with no max tokens set
    When it judges a trace longer than that window
    Then the content is cut to 128000 tokens less the 8192 kept for the answer
    And the run's details name that budget

  @unit
  Scenario: Content the prompt names is fitted to the budget and sent once
    Given a judge whose prompt names {{output}} and a trace whose output is over its max tokens
    When it judges the trace
    Then {{output}} is filled with the output cut keeping both ends, counted once in the budget
    And the output stays out of the system turn

  @unit
  Scenario: Content the prompt names twice is counted twice
    Given a judge whose messages read {{output}} in two turns and a trace with a long output
    When both copies together are over its max tokens
    Then each copy is cut so the two fit the budget
    And the run's details say what was left out

  @unit
  Scenario: A long system message is counted once
    Given a judge written as messages whose system message takes over a third of its max tokens
    When it judges a trace with an output that fits in what is left
    Then the output is sent whole

  @unit
  Scenario: A messages judge's stable variable leaves room for every message
    Given a judge written as messages that reads a stable variable
    When its user message is long
    Then the stable variable is cut to leave room for it, and the output is sent whole
    And a long system message is counted once, so a stable variable that fits beside it is kept

  @unit
  Scenario: A variable the system message reads is counted in the budget
    Given a judge written as messages whose system message reads {{policy}}
    When it judges a trace whose policy and output together pass its max tokens
    Then the output is cut to what the filled system message leaves, with a note
    And the policy is whole while it fits in the room the output leaves it, about half beside a long output
    And a longer policy is cut keeping both ends, with a note that names it

  @unit
  Scenario: A system message holding the trace's own text marks no cached prefix
    Given a judge written as messages with a stable variable
    When its system message reads {{output}}
    Then its stable block carries no cache marker, since every trace would write a new prefix
    And with a system message that reads nothing of the trace the marker stays

  @unit
  Scenario: Contexts over the budget keep whole contexts from both ends with a marker
    Given ten contexts over their share of the judge's budget
    When they are fitted
    Then whole contexts are kept from the start and the end, with one marker for those left out
    And a single context over its half is cut keeping its own ends

  # --- The verdict ---

  @unit
  Scenario: A pass/fail judge fails on false unless the evaluator marks another answer
    Given a pass/fail judge with no failing answers marked
    Then a true answer passes with score 1 and a false answer fails with score 0
    And a judge whose failOn is "true" fails a true answer and passes a false one

  @unit
  Scenario: A category answer marked as failing fails the run
    Given a category judge whose failOn is "unsolved"
    Then an "unsolved" answer records that label and fails
    And a "solved" answer records that label and passes

  @unit
  Scenario: A category judge with no failing answers records its label with no verdict
    Given a category judge with no failOn
    When it answers "solved"
    Then the run records the label and no pass or fail

  @unit
  Scenario: A decision model's answer reads the judge's failing answers too
    Given a decision model judge whose failOn is "unsolved", or "true" for pass/fail
    When the decision model answers "unsolved", or true
    Then the run is reported as failed, with the answer kept as its label
    And applying the failing answers again to that result changes nothing

  @unit
  Scenario: A score judge records its score with no verdict
    Given a score judge
    When it answers 0.7
    Then the run records the score 0.7 and no pass or fail

  @unit
  Scenario: A score judge that answers its number as text still records the score
    Given a score judge whose model sends the score as the text "7", as gpt-6-luna on Bedrock does
    When it answers
    Then the run records the score 7 rather than an error
    And the schema the model is sent still names the score as a number

  @unit
  Scenario: The judge's justification and cost are recorded on the run
    Given a judge call that answered with a justification and cost 0.0004 USD
    Then the run's details carry the justification
    And the run carries a cost of 0.0004 USD, the cost its CostUsd column reads
    And an unpriced call records no cost, not zero

  @unit
  Scenario: The verdict goes through the shared result augmenter
    Given a trace whose ingestion dropped a PII category
    When the LLM judge answers
    Then the run records the result the shared augmenter returns for that category

  @unit
  Scenario: The evaluate API and guardrails read the judge's failing answers too
    Given an LLM judge evaluator whose failOn is "true"
    When the evaluate API runs it, by its slug or by a monitor's, a gateway guardrail checks it, or a scenario run grades it
    Then the run is handed the judge engine its evaluator version resolved
    And a true answer fails the run, and the guardrail blocks the call

  # --- Errors ---

  @unit
  Scenario: A provider failure records an error result, not an unknown failure
    Given a judge call that fails at the provider after its retries
    When the LLM judge runs
    Then the run records an error with a reference to the logged provider message
    And the provider's own text, which can echo a key, is not stored on the run

  @unit
  Scenario: A queued run hands a passing provider failure back to its queue
    Given a queued online run whose judge provider cannot be reached
    When the LLM judge runs
    Then it makes one model call and asks the model provider for no retries of its own
    And it throws a retryable evaluator_execution_error, so the queue runs it again later without holding a slot while it waits
    And a provider refusal that answers the same every time still records an error result

  @unit
  Scenario: A refusal the customer can fix is thrown to be reported as a skip
    Given no provider serves the evaluator's model
    When the LLM judge runs
    Then the model provider's refusal is thrown, and the online run reports it as skipped

  # --- Prompt caching (ADR-249) ---
  # Caching is automatic: nothing to switch on and nothing to mark in the mapping.

  @unit
  Scenario: The agent's system instructions are sent ahead of the per-trace content
    Given an online evaluation whose query selects Attributes['app.system_prompt'] AS system_prompt
    And selects the captured input and output
    When its stable variables are read from the query
    Then system_prompt is stable and the input and output are not
    And a selection that also reads a per-trace column, another attribute or an app function is not stable
    And the alias, in either case, is read as the variable's name and not as a column

  @unit
  Scenario: The cache lifetime follows the monitor's matches in the last hour
    Given an LLM judge monitor and the count of its settled runs in the last hour
    When it judges a trace
    Then 12 or more runs (one every five minutes) ask for a five-minute cache
    And 4 to 11 runs ask for an hour-long cache
    And 3 or fewer ask for no cache marker at all
    And the judge always receives the stable variables to send first

  @integration
  Scenario: The match rate a judge reads is the hour's settled runs, read without counting one
    Given a monitor revision whose runs two workers recorded in Redis
    When the judge reads its runs in the last hour
    Then it reads the same total the error rate counts
    And reading it records no run

  @unit
  Scenario: A match rate that does not arrive in time reads as no runs
    Given the Redis read of a monitor's runs in the last hour hangs or fails
    When the judge asks for it
    Then it reads 0 runs within half a second and the judge runs with no cache marker

  @unit
  Scenario: A judge run that is never counted gets no cache marker
    Given an LLM judge monitor that runs only by hand or as a guardrail
    When it judges a trace, however many runs it had in the last hour
    Then its stable variables still go first
    And the match rate is not read and no cache marker is sent

  @unit
  Scenario: Trace system instructions that change on every trace get no cache marker
    Given an LLM judge monitor whose rate earns a cache marker
    And traces whose system instructions differ, such as one with the user's name in it
    When the judge sends each trace's stable block
    Then it records the block's digest for an hour and sends no marker on a block it has not sent before
    And the same block sent again within the hour carries the marker
    And a store that hangs or fails reads as not sent before, within half a second

  @unit
  Scenario: The judge call asks for prompt caching under the online evaluation's own key
    Given a monitor whose output is stable and whose last hour earns an hour-long cache
    When it judges a trace
    Then judgeStructured is asked for prompt caching under the key "<projectId>:<monitorId>" for an hour
    And the user turn opens with the stable block, marked as the end of the cached prefix
    And the per-trace content follows it and never repeats the stable value
    When a monitor with nothing stable and too few runs judges a trace
    Then it still sends the same key, with no lifetime and one unmarked user part

  @unit
  Scenario: The cached prefix is byte-identical across traces that share their stable content
    Given two traces with the same system prompt and different inputs and outputs
    When the judge builds both calls
    Then the system turns and the stable parts are byte for byte the same
    And only the part after the stable block differs

  @unit
  Scenario: A stable variable is sent once, in the stable block, and the task points at it
    Given a judge prompt that names {{system_prompt}}, a stable variable
    When it judges a trace
    Then the task names "system_prompt" in the stable context instead of repeating its value

  @unit
  Scenario: The trace's own system instructions join the stable context with no query change
    Given a matched trace whose agent span carries gen_ai.system_instructions
    And a query that selects only the captured input and output
    When the LLM judge builds its request
    Then the instructions of the earliest span carrying any are sent as "system_instructions" in the marked stable block
    And they are read from the trace's spans, so the LangWatchQL content gating is unchanged
    And a selected stable variable carrying the same text sends them only once

  @unit
  Scenario: A trace with only system instructions has nothing to evaluate
    Given a matched trace whose agent span carries gen_ai.system_instructions
    And whose input, output and contexts are empty
    When the LLM judge builds its request
    Then the run is skipped with "No content to evaluate" and no model is called

  @unit
  Scenario: A stable variable a built-in judge does not declare still reaches the stable block
    Given a built-in LLM judge that declares only input, output and contexts
    And its query selects the agent's system prompt as system_prompt, a stable variable
    When it judges a trace
    Then the system prompt is sent as the marked stable block, ahead of the input and output

  @unit
  Scenario: A stable variable the run does not carry sends no stable block
    Given system_prompt is stable
    When a trace has no system prompt, or an empty one
    Then the call carries one unmarked user part, as a judge with nothing stable does

  @unit
  Scenario: A stable value too large for the budget is cut, and the judge still asks
    Given a stable system prompt larger than the judge's token budget
    When it judges a trace
    Then the stable value is cut to half of what the system turn and the task leave, keeping both ends
    And the per-trace content keeps the other half, never under its minimum, and the judge asks
    And with too little room for both, the stable block is left out and the run judges as if nothing were stable
    And two traces with that same value still send a byte-identical prefix

  @unit
  Scenario: A judge whose only content is stable still asks
    Given a judge whose only content is stable
    When it judges a trace
    Then it asks the model instead of skipping with "No content to evaluate"

  @unit
  Scenario: A stable-only judge whose budget leaves no room for the stable content says so
    Given a judge whose only content is stable
    And a token budget that leaves no room for any of its stable values
    When it judges a trace
    Then it skips with a reason naming the token budget, not "No content to evaluate"
