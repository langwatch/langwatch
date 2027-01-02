Feature: How to judge, Test it and Save in the online evaluation editor
  The online evaluation editor (/:project/online-evaluations/new, and
  /:project/online-evaluations/:monitorId/edit for a saved one) holds three sections: What to
  evaluate, How to judge, and When it runs and what happens, which ends on the follow-up actions.
  Test it sits beside them and the cost strip with the daily cap sits under them. How to judge
  picks an engine: an LLM judge, a
  decision model (ADR-240), code (ADR-242),
  Exact checks (online-evaluation-editor-exact-checks.feature), whose Query result reads a column of
  the query (ADR-247), or PII detection (online-evaluation-editor-pii.feature); agent and specialised engines are shown but cannot be picked yet. A judge's result is pass or fail, a score or a category, and the answers marked
  red are its failOn (ADR-238). The query's variables fill {{name}} in a judge's prompt and reach
  code by name (ADR-239). Test it runs the unsaved draft on recent traces through
  evaluations.testOnlineEvaluation (ADR-244). Save writes the evaluator, then the online
  evaluation with its query, sample and daily cap (ADR-275). Editing How to judge on a saved
  evaluation appends an evaluator version with an optional message; the query is saved on the
  evaluation, never on the version.

  Background:
    Given a project with release_online_evaluations_editor on
    And a member who manages evaluations opens the editor

  # How to judge

  @integration
  Scenario: A new evaluation asks to pick an engine first
    When the editor opens
    Then How to judge offers LLM judge, Decision model, Code, Exact checks and PII detection
    And there is no Agent judge choice, since nothing runs an agent judge yet
    And until an engine is picked the section says "Pick how to judge"

  @integration
  Scenario: The form fits its column beside Langy
    Given a window 1280 pixels wide with the Langy panel open
    When the editor opens
    Then no control of the form is cut off at the edge of its column
    And the engine tiles take a second row where one row has no room for all of them
    And a label sits above its controls where the two have no room side by side

  # Query result (ADR-247)

  @integration
  Scenario: Query result says why it is off where checks do not run every minute
    Given the editor is shown where checks that run every minute are not available
    When the editor opens
    Then Query result is dimmed inside Exact checks and cannot be picked
    And hovering it, or moving keyboard focus to it, says Query result needs checks that run every minute

  @integration
  Scenario: Every engine's tile says what the engine is good for
    Given an evaluation where every engine can be picked
    When the member hovers any of the tiles, or moves keyboard focus to it
    Then a tooltip above the tile says in one line what that engine is good for
    And a tile that is switched off says why instead

  @integration
  Scenario: The editor offers Query result
    When the member picks Exact checks
    Then it offers Query result beside Exact match and Text rules

  @integration
  Scenario: Query result over the default query asks for a true or false column
    Given the query selects only the trace's input and output, as a new evaluation does
    When the member picks Query result
    Then the sentence reads "Every trace from your live application, not tests or simulations, needs a true or false column to be matched, such as a condition AS matched."
    And with the result type Score it reads "Every trace from your live application, not tests or simulations, needs a number column to be scored, such as a count AS score."
    And Save says input is text, not true or false, and writes nothing

  @unit
  Scenario: A comparison over a text column counts as true or false
    Given the query selects CapturedOutput = 'BAD' AS matched, with or without brackets
    Then the column can hold the result, so Save raises no text issue
    And a bare CapturedOutput, or a whole tool_names(...) call, still reads as text, a bracket inside quotes included

  @integration
  Scenario: The plain-words sentence fits the engine picked
    Given the query selects TraceId and "TotalPromptTokenCount > 50000 AS matched"
    When the member picks LLM judge, then Code, then Query result
    Then the sentence reads "the judge reads", then "the code reads"
    And with Query result it reads "Every trace is matched when TotalPromptTokenCount > 50000."
    And with the result type Score it reads "Every trace is scored by TotalPromptTokenCount > 50000."

  @integration
  Scenario: Query result reads Matched or No match from a column the query selects
    Given the query selects TraceId and "TotalPromptTokenCount > 50000 AS matched"
    When the member picks Query result
    Then How to judge says no model is called and the query computes the result
    And the result is "Matched or No match" on the column matched, and a match counts as a fail
    And the cost strip shows no model calls and no daily cap

  @integration
  Scenario: A deterministic score reads a numeric column
    Given the query selects TraceId and "TotalPromptTokenCount AS tokens"
    When the member picks Query result and the result type "Score" on the column tokens
    And names it and presses Save
    Then the evaluator is written with the type langwatch/query, reading tokens as a score
    And the online evaluation's check type is langwatch/query

  @integration
  Scenario: A deterministic column follows the query when the query stops selecting it
    Given the member picked Query result on the column tokens
    When the member edits the query to select "TotalPromptTokenCount > 50000 AS matched" instead
    Then the result column is matched
    And saving writes the evaluator reading matched

  @integration
  Scenario: A deterministic column the form moved to stays when the old column comes back
    Given the member picked Query result on the column tokens
    And the member edited the query to select only "TotalPromptTokenCount > 50000 AS matched"
    When the member edits the query to select both tokens and matched
    Then the result column is still matched
    And saving writes the evaluator reading matched

  @integration
  Scenario: A deterministic column the query does not select is refused
    Given the query selects only TraceId
    When the member picks Query result and presses Save
    Then nothing is written
    And How to judge says to select a column for the result in the query

  @integration
  Scenario: A deterministic query without TraceId is refused
    Given the Query tab reads "SELECT TotalPromptTokenCount > 50000 AS matched FROM traces"
    When the member picks Query result and presses Save
    Then nothing is written
    And How to judge shows the refusal the query's parse answers for a deterministic check, to select TraceId

  @integration
  Scenario: A saved deterministic evaluation opens with its column and result type
    Given a saved online evaluation whose evaluator reads the column matched, where a match passes
    When the member opens it to edit
    Then How to judge shows Query result on the column matched, and a match counts as a pass

  @integration
  Scenario: Test it shows Matched and No match without a model call
    Given a deterministic draft on the column matched
    When the member runs Test it
    Then each trace reads Matched or No match
    And the test's cost reads 0 USD

  @integration
  Scenario: Save without an engine points at How to judge
    Given a name and a query that parses
    When the member presses Save without picking an engine
    Then nothing is written
    And How to judge says "Pick how to judge."

  @integration
  Scenario: An LLM judge passes or fails and fails on false by default
    When the member picks LLM judge
    Then the result type is "Pass or fail" with the answers Pass and Fail
    And Fail is marked as a fail

  # The default model of a new LLM judge

  @unit
  Scenario: A judge saved without a model stays on the project's default model
    Given a saved LLM judge that names no model
    When a member opens it
    Then the model shown is the project's default one
    And saving another change keeps it on the project's default model
    And picking a model saves that one

  @integration
  Scenario: A judge on the project's default model shows no other model
    Given a saved LLM judge that names no model
    And a project whose default model is not set, or not offered by its providers
    When a member opens it
    Then no model is shown, and the editor says to pick one or to set a default model
    But with a default model its providers offer, that one is shown

  @unit
  Scenario: A new LLM judge starts on the project's default model
    Given the project's default model setting names a model one of its providers offers
    When a new LLM judge is started
    Then it starts on that model, an alias such as "anthropic/latest" read as the model it stands for

  @unit
  Scenario: A new LLM judge starts on a model one of the project's providers offers
    Given the project's only provider is Anthropic, or Azure with its own deployment
    And its default model setting names no model that provider offers
    When a new LLM judge is started
    Then it starts on that provider's model, and on Azure on the project's own deployment

  @unit
  Scenario: A project with no provider is asked to add one before its LLM judge runs
    Given a project with no enabled model provider
    When a new LLM judge is started
    Then it names no model

  @integration
  Scenario: The editor starts an LLM judge on a model the project can call
    Given a project whose only model provider is Anthropic
    When the member picks LLM judge
    Then the model is an Anthropic one, and Save writes it into the evaluator

  @integration
  Scenario: The editor asks for a model provider when the project has none
    Given a project with no enabled model provider
    When the member picks LLM judge
    Then the model field says to add a provider in Model providers
    And Save asks to pick a model and writes nothing

  @integration
  Scenario: An LLM judge can run on LangWatch Evals
    Given LangWatch's models are released and its judge router answers for the organization
    When the member opens the LLM judge's models and picks LangWatch Evals
    Then the judge stays an LLM judge, priced at what LangWatch Evals costs
    And Save writes "langwatch/evals-preview", which opens again as an LLM judge on LangWatch Evals

  @unit @integration
  Scenario: An LLM judge can run on LangWatch Judge
    Given LangWatch's models are released and the organization has LangWatch Judge
    When the member opens the LLM judge's models and picks LangWatch Judge
    Then the judge stays an LLM judge, priced at what LangWatch Judge costs
    And Save writes "langwatch/judge-preview", which opens again as an LLM judge on LangWatch Judge

  @integration
  Scenario: LangWatch Judge is offered only to an organization that has it
    Given the organization does not have LangWatch Judge, or LangWatch's models are not released
    When the member picks LLM judge
    Then its models do not list LangWatch Judge

  @integration
  Scenario: A judge saved on LangWatch Judge says when the organization no longer has it
    Given an evaluation saved on LangWatch Judge, in an organization that no longer has it
    When the member opens it
    Then it still shows LangWatch Judge, and says it is not turned on and to pick another model
    And the cost strip says LangWatch Judge can't run here, and the saved model does not change

  @integration
  Scenario: LangWatch Evals is listed under LangWatch in the LLM judge
    Given the LLM judge offers LangWatch Evals beside the project's own models
    When the member opens the LLM judge's models
    Then LangWatch Evals stands under the heading "LangWatch", not "Decision models"

  @integration
  Scenario: LangWatch Evals is offered only where it can answer
    Given the judge router is off for the organization, or LangWatch's models are not released
    When the member picks LLM judge
    Then its models do not list LangWatch Evals
    And a judge already saved on LangWatch Evals still lists it

  @integration
  Scenario: An LLM judge in a project with no provider starts on LangWatch Evals
    Given a project with no enabled model provider, where LangWatch Evals is offered
    When the member picks LLM judge
    Then LangWatch Evals is picked, and Save creates the evaluation

  @integration
  Scenario: An LLM judge in a project with no provider starts on LangWatch Judge where that is all it has
    Given a project with no enabled model provider, where LangWatch Judge is offered and LangWatch Evals is not
    When the member picks LLM judge
    Then LangWatch Judge is picked, and nothing asks to add a provider

  @unit
  Scenario: LangWatch Evals reads one prompt, so it offers no messages
    Given an LLM judge in messages mode
    When LangWatch Evals is picked
    Then its prompt shows the text of every message, and is saved with no messages
    And another model brings the messages back, as one message where that prompt was edited

  @integration
  Scenario: The project's models that fail to load can be retried
    Given the project's model providers cannot be read
    When the member picks LLM judge
    Then the model field says the models could not be loaded and offers Retry
    And no model is named until they are read

  @unit
  Scenario: The default score prompt says what each number means
    When a new LLM judge is set to a score, at trace or conversation level
    Then its prompt says in a few words what each number from 1 to 5 means

  @unit
  Scenario: A system message someone wrote stays when the result type changes
    Given a saved LLM judge written as messages whose system message was edited
    When it is opened and its result type is switched
    Then every message stays exactly as written

  @unit
  Scenario: Changing the result type changes the default prompt in both ways of writing it
    Given an LLM judge written as messages, its system message still the default
    When the member changes the result type
    Then the system message and the single prompt both read the new default

  @integration
  Scenario: Marking answers sets what counts as a fail
    Given an LLM judge with the result type "Category"
    And the answers resolved, escalated and wrong_info
    When the member marks escalated and wrong_info
    Then both count as a fail and resolved does not

  @integration
  Scenario: The answers read as coloured chips
    Given an LLM judge with the result type "Pass or fail"
    Then the answers read Pass and Fail, as the result type does, not true and false
    And the answer that counts as a fail is a red chip and the other a green one
    And no Skip chip sits among the answers, and no line under them explains skipping
    And why a trace was skipped shows on its own skipped verdict in Test it

  @integration
  Scenario: A judge that fails on true reads True and False, so no red answer says Pass
    Given an LLM judge with the result type "Pass or fail" whose true answer counts as a fail
    Then the answers read True as a red chip and False as a green one

  @integration
  Scenario: The model shows what it costs per 1,000 decisions
    Given the cost strip has priced the picked model
    Then the model reads its price per 1,000 decisions next to it

  @integration
  Scenario: Every answer counting as a fail is refused
    Given a category judge whose answers are resolved and escalated
    When both are marked as a fail and the member presses Save
    Then nothing is written
    And the answers say a judge needs at least one answer that passes

  @integration
  Scenario: A category judge proposes the answers its prompt names
    Given a category judge whose prompt ends "Answer with one of: resolved, escalated, wrong_info"
    Then the editor offers to use those answers
    When the member takes them
    Then the answers are resolved, escalated and wrong_info

  @integration
  Scenario: A score judge has a range and no failing answers
    When the member picks the result type "Score"
    Then the range reads from 1 to 5
    And no answer can be marked as a fail

  @unit
  Scenario: A saved judge switched to a score starts on 1 to 5
    Given a saved pass or fail judge
    When the member picks the result type "Score"
    Then the range reads from 1 to 5, as its default prompt says
    But a score judge saved without a range reads 0 to 1, which it runs on

  @unit
  Scenario: Changing the result type and back keeps the marks and the reasons
    Given a category judge with escalated marked as a fail and the reason wrong_order_status
    When the member picks Score and then Category again
    Then escalated still counts as a fail and the reason is still there

  @integration
  Scenario: A prompt variable the query does not select is refused
    Given the query selects input and output
    When the prompt reads {{context}} and the member presses Save
    Then nothing is written
    And the prompt says {{context}} is not one of the query's variables

  @integration
  Scenario: The names a prompt reads and the query lacks are added with one press
    Given the evaluation judges whole conversations and the prompt reads {{input}} and {{output}}
    When the member presses Add input and output beside the names
    Then the query selects both, each from the field that usually holds it
    And the prompt no longer names an undefined variable

  @integration
  Scenario: A name with no usual field is handed to Langy
    Given the prompt reads {{refund_policy}}, which no field of a trace holds
    When the member presses Fix with Langy
    Then the Query tab opens with the request to select refund_policy already written

  @unit
  Scenario: A variable's usual field follows the level
    Then input, question and user_input read a trace's input, and the first message of a conversation
    And output, answer and response read a trace's output, and the last trace of a conversation
    And a name with no usual field adds nothing, whatever stands beside it

  @integration
  Scenario: A judge that nothing reaches is given its usual variables with one press
    Given the member removed every variable of the query
    When the member presses Add input and output under the judge
    Then the query selects both again

  @integration
  Scenario: A decision model judge asks only the question in its prompt
    Given the project has a decision model
    When the member picks Decision model and that model
    Then How to judge offers no extra questions and no reasons on fail
    And anything more to ask goes in the question itself, or in another evaluation

  @integration
  Scenario: The prompt is written in the prompt editor the Prompts page uses
    Given the query selects input and output
    When the member picks LLM judge
    Then the prompt is edited in the prompt editor Prompts and Workflows use
    And that editor is handed input and output as the variables it offers after {{

  @integration
  Scenario: An LLM judge's prompt can be written as messages, from its own label
    Given the query selects input and output
    When the member picks LLM judge
    Then the judge has a single prompt
    And "Use messages" shows under the word Prompt only while the pointer or the focus is there
    When the member presses it
    Then the label reads Messages, and the prompt is the system message, edited in the messages editor the Prompts page uses
    And the member can add user and assistant messages that read the query's variables

  @unit
  Scenario: The single prompt follows the system message as it is edited
    Given an LLM judge in messages mode
    When the member edits the system message and then picks Decision model
    Then the decision model's question is the edited system message
    When the member edits that question and picks LLM judge again
    Then the system message is the edited question

  @unit
  Scenario: Messages with no system message are kept when the mode is switched and back
    Given an LLM judge in messages mode with only user and assistant messages
    When the member switches it to Prompt and back to Messages
    Then the messages are as they were, none added
    And a prompt edited in between comes back as one user message

  @unit
  Scenario: A version that only moves a message to another role shows in the prompt's changes
    Given two versions of an LLM judge whose messages have the same text in other roles
    When the model changed between them too
    Then the changes list the model and the prompt

  @integration
  Scenario: An edited message is sent once and stays as written
    Given an LLM judge in messages mode with a user message
    When the member edits the user message
    Then the judge holds the edit, and no earlier text comes back over it

  @integration
  Scenario: An LLM judge written as messages saves them and opens with them
    Given an LLM judge in messages mode with a system message and a user message reading {{output}}
    When the member presses Save
    Then the evaluator's settings hold the messages
    And its prompt holds the messages' text, for any path that reads only a prompt
    When the member opens that evaluation again
    Then How to judge shows the messages, not a single prompt

  @integration
  Scenario: Switching an LLM judge back to a single prompt saves only the prompt
    Given an LLM judge in messages mode
    When the member switches it back to Prompt and presses Save
    Then the prompt is the system message
    And the evaluator's settings hold no messages

  @integration
  Scenario: A decision model judge takes a single question, so it offers no messages
    Given the project has a decision model
    When the member picks Decision model
    Then nothing offers to write its question as messages

  @integration
  Scenario: A message reading a variable the query does not select is refused
    Given an LLM judge in messages mode and a query selecting input and output
    When a user message reads {{context}} and the member presses Save
    Then nothing is written
    And How to judge says {{context}} is not one of the query's variables

  @integration
  Scenario: An empty message is refused
    Given an LLM judge in messages mode
    When one message is left empty and the member presses Save
    Then nothing is written
    And How to judge asks to write that message or remove it

  @integration
  Scenario: Code is written in the workflow code editor
    Given the query selects input and output
    When the member picks Code
    Then the code is edited in the code editor Workflows use
    And that editor is handed input and output as the code's inputs
    And every answer the code may return is offered, and none is asked for

  @integration
  Scenario: Renaming a variable renames it in the judge's prompt
    Given an LLM judge whose prompt reads {{output}}
    When the member renames the variable output to answer in What to evaluate
    Then the prompt reads {{answer}} where it read {{output}}
    And the prompt editor offers answer after {{

  @unit
  Scenario: A rename reaches only the variable's own references
    Given a prompt reading {{ output | upcase }} and {{output_text}}
    And code reading output and the string "output"
    When output is renamed to answer
    Then the prompt reads {{ answer | upcase }} and keeps {{output_text}}
    And the code reads answer and keeps the string "output"
    And the word output in a comment, a longer string or an attribute is kept, but a field of an f-string is renamed
    And a field holding a nested dictionary or a brace in a string is renamed to its last brace
    And adding, removing or reordering variables is not read as a rename

  @unit
  Scenario: A variable replaced by one that reads something else is not a rename
    Given the query selects input and output
    When output is replaced by model, which reads another column
    Then the prompt and the code keep reading output, for the member to change

  @unit
  Scenario: A rename keeps the names of the arguments the code passes to other functions
    Given code calling format(output=output)
    When output is renamed to answer
    Then the code calls format(output=answer)

  @unit
  Scenario: A rename to a name the code already uses leaves the code as it is
    Given code that sets answer from output, or takes answer as another parameter
    When output is renamed to answer
    Then the code stays exactly as written

  @unit
  Scenario: A rename the code cannot follow leaves the code as it is
    Given code that reads its variables through locals or eval, takes output again in a lambda, prints the name in an f-string or has no __call__
    When output is renamed to answer
    Then the code stays exactly as written

  @integration
  Scenario: Code that already uses a variable's name for something else says so
    Given code that sets answer from output
    When the member renames the variable output to answer in What to evaluate
    Then the editor says the code already uses the name answer for something else
    And asks to rename the variable or change that name in the code
    And does not offer to take the variables, which would change the verdict

  @integration
  Scenario: A decision model judge starts on LangWatch's own model
    When the member picks Decision model
    Then LangWatch Instant is picked, also while the project's models are read
    And where LangWatch's model is not offered, the judge starts on the project's own
    And a model filled in this way is no unsaved change of the member's

  @integration
  Scenario: A new decision judge is saved on LangWatch Instant's own id
    When the member picks Decision model and saves
    Then the evaluator holds "langwatch/instant-preview", which always runs LangWatch Instant

  @unit
  Scenario: A judge saved on LangWatch's earlier id is named for what it runs
    Given a decision judge saved as "langwatch/instant-evals"
    When its model is listed
    Then it reads LangWatch Evals where the judge router answers for the organization
    And it reads LangWatch Instant everywhere else, and keeps the id it was saved with

  @integration
  Scenario: A decision model judge without decision models says where to add one
    Given the project has no decision model
    When the member picks Decision model
    Then the section says the project has no decision model yet

  @integration
  Scenario: The decision models that fail to load can be retried
    Given the decision models fail to load
    When the member picks Decision model
    Then the section says it couldn't load them and offers Retry

  @integration
  Scenario: Code takes the variables from What to evaluate by name
    Given the query selects question and answer
    When the member picks Code
    Then the code's __call__ takes question and answer
    And saving writes them as the code evaluator's inputs

  @integration
  Scenario: Code whose parameters differ from the variables is pointed out
    Given code whose __call__ takes question only
    And the query selects input and output
    Then the editor says the code does not take the variables from What to evaluate
    And offers to take them

  @unit
  Scenario: Code refuses a query variable named self
    Given the query selects a variable named self
    When the member picks Code
    Then the editor asks to rename the variable, since Python reserves it

  @unit
  Scenario: Saved code keeps the types of its inputs
    Given a saved code evaluator whose input output is an int
    When the member edits the code and saves
    Then output is still written as an int, and a new input as a string

  @unit
  Scenario: Dotted prompt placeholders count as variables
    Given a prompt reading {{metadata.customer_tier}}
    Then How to judge reads metadata.customer_tier as a variable

  @integration
  Scenario: The cost strip prices the engine How to judge picked
    When the member picks LLM judge
    Then the estimate is asked for the LLM judge's model and prompt
    And the strip says it is priced as the LLM judge's model

  @unit
  Scenario: The estimate is told each question a save asks, in its own words
    Given a Decision model draft
    When the estimate is asked for it
    Then it is told what the verdict answers, each written question in its own words and the reasons

  @unit
  Scenario: The estimate counts every question a save asks, up to the most it keeps
    Given a Decision model draft with the most extra questions and a reason
    When the estimate is asked for it
    Then the question count is the verdict, those questions and the reason
    And every one of those questions is named

  @unit
  Scenario: The estimate counts the questions a save keeps
    Given a Decision model draft with a blank extra question
    When the estimate is asked for it
    Then the question count leaves the blank question out, as a save drops it

  @integration
  Scenario: The cost strip names no engine before one is picked
    Given an estimate for the default statement
    When no engine is picked yet
    Then the icon beside Estimated cost says only the window it was estimated on
    And it names an engine's price once How to judge picks one

  # Test it

  @integration
  Scenario: Test it runs the draft on recent traces and shows each verdict
    Given an LLM judge and a query that parses
    When the member runs Test it
    Then evaluations.testOnlineEvaluation is asked with the draft's query, level and settings
    And each trace shows its verdict, and the panel counts the fails and the cost

  @integration
  Scenario: Test it judges with the examples the saved judge learns from
    Given a saved evaluation whose judge holds an example of a corrected result
    When the member runs Test it
    Then evaluations.testOnlineEvaluation is asked with the example, as a live run judges with it

  @integration
  Scenario: Test it judges with the examples as the member changed them
    Given a saved evaluation whose judge holds two examples of corrected results
    When the member removes one and runs Test it before saving
    Then evaluations.testOnlineEvaluation is asked with the other example alone
    And nothing is saved

  @integration
  Scenario: Test it reads the editor's own examples until the whole save is done
    Given a save that wrote a version without an example and then could not move the label
    When the member puts the example back and runs Test it
    Then evaluations.testOnlineEvaluation is asked with that example, not the saved version's

  @integration
  Scenario: Picking another version clears the verdicts its examples did not judge
    Given a tested evaluation whose judge holds an example
    When the member picks a label in History
    Then the earlier verdicts are cleared

  @integration
  Scenario: Picking another version shows the examples it holds
    Given an evaluation on the latest version, and a label on an older one that holds an example
    When the member adds an example and picks that label in History
    Then the editor lists the label's example and the added one
    And Test it judges with both
    And saving writes both

  @integration
  Scenario: An example taken out stays out after looking at another version
    Given an evaluation on a label whose judge holds an example
    When the member takes the example out, picks another version in History and comes back
    Then the example is still out, and Test it judges without it
    And an example the member added is still there

  @integration
  Scenario: Test it names the saved judge only when it holds examples
    Given a saved evaluation whose judge holds no example at the version that runs
    When the member runs Test it
    Then the test names no evaluator to read examples from

  @unit
  Scenario: A test leaves out an example the draft can no longer answer
    Given a saved category judge that holds an example for each of two categories
    When the member removes one category
    Then a test judges with the example of the other category alone
    And a draft turned into a pass or fail judge is tested without both

  @integration
  Scenario: A judge call that errored is counted apart from the fails
    Given Test it returned a failing trace and a trace whose judge call errored
    When the panel shows the result
    Then the errored trace is marked as an error
    And the panel counts one fail and one error, not two fails

  @integration
  Scenario: A judge call that errored says why in its row
    When Test it returns a trace whose judge call errored
    Then hovering its verdict says why, before anyone opens the row
    And opening the row shows the same words in full

  @integration
  Scenario: Test it says when a spent budget skips the live runs
    Given Test it was answered with a budget that is spent
    When the panel shows the verdicts, of one trace or of all
    Then it names the budget and says live runs are skipped until the day it resets
    And for a budget that never resets it says until it is raised
    And it says nothing once a later request finds room in the budget

  @integration
  Scenario: Opening a tested trace shows what the judge read and why
    Given Test it returned a trace
    When the member opens it
    Then one block shows the verdict, the reason, and the time and cost of this evaluation
    And what the judge read is folded under "Data sent"
    And unfolding it shows each variable the trace gave the judge, in a box that scrolls

  @integration
  Scenario: Hovering a verdict shows its reason, time and cost
    Given Test it judged a trace, which took 1.2 seconds and cost $0.0003
    When the member hovers its verdict
    Then it reads the judge's reason, "1.2s" and "$0.0003" without the row opening
    And a member without cost:view reads the reason and the time alone

  @integration
  Scenario: The listed rows stay in place while another list is read
    Given Test it lists the matching traces
    When the member picks another range, or changes the query
    Then the rows listed before stay, dimmed and with their Run off, until the new ones are there
    And before the first list is read, as many empty rows stand as the member picked
    And the line above the list keeps its place while it has nothing to say

  @integration
  Scenario: Run on a row says why it is off
    Given Test it lists the matching traces and the judge misses something it needs
    Then each row's Run is off and says why on hover, as Test it says under its button

  @integration
  Scenario: A saved question is not called incomplete while its query is read
    Given a saved evaluation whose question reads a variable of its query
    When the editor opens and the query is still being read
    Then the question shows no warning of a missing variable, and nothing moves once it is read

  @integration
  Scenario: Test it hides cost from a member without cost:view
    Given a member who may test drafts but does not hold cost:view
    When Test it runs
    Then the verdicts show and the total reads "cost hidden"
    And an opened trace shows no cost

  @integration
  Scenario: Test it leaves the cost out where no run reported one
    Given a member who holds cost:view
    When Test it runs and every judge call stops before it costs anything
    Then the total shows the verdicts alone, with no word of a hidden cost

  @integration
  Scenario: Test it waits for a query that parses and a finished judge
    Given no engine is picked
    Then Run is disabled and the panel says to finish How to judge

  @integration
  Scenario: Code is tested before it is saved
    Given a new evaluation with code
    When Test it runs
    Then evaluations.testOnlineEvaluation is asked for the code as written

  @integration
  Scenario: Code is tested as the editor shows it
    Given a saved code evaluation whose label shows version 1
    When Test it runs
    Then evaluations.testOnlineEvaluation is asked for the code on screen, not the latest version's

  @integration
  Scenario: A test with no matching traces says so
    When Test it finds no trace in its window the query matches
    Then the panel says no trace in this window matches, whether the window is the last 7 days or a batch

  @integration
  Scenario: An empty Test it list says what would fill it
    Given Test it finds no trace in its window the query matches
    And the project holds older matches, matches from outside the live application, or both
    When the member opens Test it
    Then it says which of them match and offers one click to list them
    And the click picks the last 90 days, takes the live application out of the query, or does both
    And a click that changes the query says it removes the live application filter
    And conversations older than the range are offered though its own traces carry no conversation id
    And of a range of two picked dates it says other traces match, not older ones
    And picked dates the project no longer keeps still offer the last 90 days
    And traces are said to have no conversation id only when the picked dates hold none either
    But nothing is offered when neither would list a trace

  # --- Sample data ---

  @integration
  Scenario: Test it offers sample data when no trace matches, and always in its menu
    Given an evaluation that reads input and output
    When Test it finds no trace the query matches
    Then the empty list offers Generate sample data
    And the menu beside Test it offers it whether or not traces matched
    And no row is made before the member asks for it

  @integration
  Scenario: Sample data takes the place of the traces and is marked as such
    When the member generates sample data
    Then the rows made for the variables the evaluation reads are listed under "Sample data"
    And Test it judges them as rows, not as traces
    And a value the member changes is judged as changed
    And the member's own traces are one click back

  @integration
  Scenario: Sample data that cannot be made says why
    Given an evaluation that groups traces into topics, or a query that gives no variables
    When the member opens the menu beside Test it
    Then Generate sample data is off and says why on hover

  @integration
  Scenario: Sample data without a model says where to choose one
    Given the project has no model for quick work
    When the member generates sample data
    Then the panel says to choose a model first and links to the project's models
    And once a model is chosen the member can try again in place

  @integration
  Scenario: Changing the draft clears the results of an earlier test
    Given Test it showed verdicts for the draft
    When the member changes the prompt
    Then the verdicts are gone and Run tests the new draft

  @integration
  Scenario: A failed test can be run again
    When Test it fails
    Then the panel says it couldn't run the test and offers Retry

  @integration
  Scenario: Test it lists the matching traces before anything runs
    Given a new evaluation whose query parses
    When the editor opens Test it
    Then Test it lists the traces of the last 7 days the query matches, the first variable as the title and the second under it
    And no judge runs until the member presses Run on a trace or Test

  @integration
  Scenario: Test it reads the range the member picks
    Given Test it reads the last 7 days by default
    When the member picks the last 24 hours, 30 days or 90 days, or a custom start and end date
    Then Test it lists the latest traces of that range the query matches, and runs over it

  @integration
  Scenario: A custom range that cannot be read says why
    When the member picks a start after the end, an unfinished date or more than 90 days
    Then Test it says what to change, reads nothing and Test it is disabled

  @integration
  Scenario: Test it runs on as many examples as the member picks
    Given Test it lists 5 matches by default
    When the member picks 10, 20 or 50
    Then that many of the latest matches are listed and Test it runs every one
    And at most 10 are judged at once, each verdict showing as its request answers

  @integration
  Scenario: Test it says how many matched and what a run is expected to cost
    Given more traces matched than Test it lists
    Then it says how many it lists, of about how many where the cost estimate already counted them
    And it says what running the listed ones is expected to cost when a judge call has a price
    And no read is made for either

  @unit @integration
  Scenario: Test it says its calls are billed when a judge call has no price
    Given a judge whose model has no known price, and traces the query matches
    Then the line above the list says each call is billed as a test
    And it does not for a judge that costs nothing

  @integration
  Scenario: Listed traces that did not run are counted
    Given a run whose request failed, or a listed trace the query no longer matches
    Then the summary says how many did not run beside the verdicts
    And a range that starts before the project's retention says how many days the project keeps

  @integration
  Scenario: Test it says when it cannot list the matching traces and offers Retry
    When reading the traces the query matches fails before any was listed
    Then Test it says it couldn't list them and Retry reads them again without running the judge

  @integration
  Scenario: Test it runs one listed trace on its own
    Given Test it lists the matching traces
    When the member presses Run on one trace
    Then only that trace is judged and its verdict shows on its row
    And the other traces keep their Run

  @integration
  Scenario: Test it says when a listed trace no longer matches the query
    Given Test it lists a trace the query has since stopped matching
    When the member presses Run on that trace
    Then its row says it no longer matches the query instead of offering Run again

  @integration
  Scenario: Test runs every listed trace side by side
    Given Test it lists the matching traces
    When the member presses Test it
    Then the list stays and every row shows that it is running
    And each verdict shows on its own row as its trace answers

  # --- Traces picked by hand ---

  @integration
  Scenario: Test it runs on traces picked in the Trace Explorer
    When the member presses "Select from Trace Explorer"
    Then the Trace Explorer opens over the page and asks for the traces to use for testing
    When the member picks some and uses them
    Then Test it lists those traces in place of the latest matches, under "Your 3 traces"
    And Test it judges them
    And "Back to the latest matches" lists the query's own matches again

  @integration
  Scenario: Picked traces are judged though they do not match the evaluation
    Given an evaluation that runs only on some traces
    When the member picks traces that do not meet its conditions
    Then Test it reads the picked traces without the query's conditions and without "Only when"
    And what the query gives the judge stays the same

  @integration
  Scenario: A conversation evaluation judges the conversations of the picked traces
    Given an evaluation that judges conversations
    When the member picks three traces, two of them of one conversation
    Then Test it reads that conversation once
    And it says that one trace has no conversation id and is left out

  @integration
  Scenario: Traces cannot be picked where a run reads its whole window
    Given an evaluation that runs in batches
    Then "Select from Trace Explorer" is off and hovering it says a batch reads its whole window
    And "Switch to traces" there lets the member pick them

  @unit
  Scenario: The picked traces take the place of the query's own conditions
    Given a query with conditions, a grouping or an order
    When it is read for picked traces
    Then it reads those traces alone, and keeps its variables, grouping and order
    And a query that reads conversations reads theirs
    And nothing is read when no picked trace has a conversation

  @unit
  Scenario: The range read holds every picked trace
    Given traces picked from several days
    Then the range starts as far before the first as a live check reads: 3 days for a trace, 7 for a conversation
    And it ends after the last, and is 90 days at most
    And for conversations it ends when the traces were picked
    And picked traces that could not be read are counted, with every reason a trace may be missing for

  @integration
  Scenario: Test it lists traces as the Trace Explorer draws them
    Given Test it lists the matching traces
    Then each row is drawn by the trace list row of the Trace Explorer, with its input and output
    And a trace row carries no text of its own beside them

  @integration
  Scenario: An opened Test it row opens its trace or its conversation
    Given Test it judged a trace, and at conversation level a conversation
    When the member opens the row and presses "Open trace" or "Open conversation"
    Then the trace opens over the editor
    And a conversation opens on its conversation view

  @integration
  Scenario: A decision model is picked from the picker the other models use
    Given the project has a decision model and the hosted one is released
    When the member picks Decision model
    Then the picker names the model in full with its provider's logo and price
    And its list says in a line what each model is

  @integration
  Scenario: A variable the prompt never names is marked on its own row
    Given an LLM judge whose prompt reads {{output}} only
    When the member opens Variables
    Then "Not in the prompt yet" shows under the row of {{input}} and not under the row of {{output}}
    And hovering it says the judge does not see the variable until its prompt has it
    And nothing under the prompt says so

  @integration
  Scenario: A variable is added to the prompt from its row
    Given an LLM judge whose prompt reads {{output}} only
    When the member presses "Add to the prompt" under the row of {{input}}
    Then the prompt ends with {{input}} under its own label
    And the row of {{input}} no longer says it is not in the prompt

  @unit
  Scenario: A variable added to a judge written as messages goes in the last user message
    Given a judge with a system message and a user message
    When a variable is added to its prompt
    Then the user message ends with the variable and the system message is unchanged

  @integration
  Scenario: A skipped row says why on hover
    Given Test it judged a trace and the judge skipped it because there was nothing to judge
    When the member hovers its "skipped" verdict
    Then it reads that the judge had nothing to read, in plain words

  @integration
  Scenario: A verdict the member disagrees with goes to Langy with a note
    Given Test it judged a trace
    When the member presses Disagree on it and writes why
    And presses "Ask Langy to improve it"
    Then Langy is asked with the prompt, the disagreed verdict and the note
    And the message calls the note "Why I disagree"
    And it asks Langy to make the change in the editor, where the member keeps or undoes it
    And it asks for the smallest change, so that the check still fails what it failed for other reasons
    And it asks for a rule that names its result, so that a fast judge follows it too

  @integration
  Scenario: Pressing Disagree asks why, in view and ready to type
    Given Test it judged a trace
    When the member presses Disagree on it
    Then "Why do you disagree?" opens in that row, scrolled into view, with the cursor in its box

  @integration
  Scenario: Langy is asked about what the judge runs on
    Given Test it judged a trace and the member disagreed with it
    When the member presses Ask Langy
    Then a Code judge sends its code, and PII detection the kinds of data it looks for
    And a query result check and Topic clustering send the query
    And none of them sends a prompt it never reads

  @integration
  Scenario: A disagreement does not carry over to a new verdict
    Given the member disagreed with a trace's verdict and wrote a note
    When the trace is judged again
    Then the new verdict is not marked as disagreed and the note is gone

  @integration
  Scenario: Test it runs on the member's own traces or on a dataset
    Then Test it has two tabs, "Your traces" and "Dataset", and opens on Your traces
    When the member runs the judge on Your traces, opens Dataset, picks one and comes back
    Then the verdicts and the picked dataset are still there

  @integration
  Scenario: Test it on a dataset runs the unsaved judge and counts how often it agrees
    Given a dataset with columns named after the query's variables and a label column
    When the member opens Dataset, picks the dataset and picks label as the expected answer
    Then each variable already points at the column with its name
    And Test it sends the unsaved draft, the dataset, each variable's column and label
    And each row shows its expected answer beside the judge's verdict
    And the tab says how many verdicts match label

  @integration
  Scenario: A long dataset or column name is cut with an ellipsis
    Given a dataset whose name is longer than its picker
    When the member picks it
    Then the picker ends the name in "..."
    And so does a column's picker

  @integration
  Scenario: The Dataset tab says what it still needs before it can run
    When the member opens Dataset
    Then Test it is off there and the tab asks for a dataset
    When the member picks a dataset whose columns do not match the variables
    Then the tab names the variables that still need a column

  @integration
  Scenario: A variable's column can be cleared
    Given a dataset with columns named after the query's variables
    When the member picks no column for one variable
    Then it stays without one and the tab asks for it

  @unit
  Scenario: A run's verdicts are counted, and its scores read as their spread
    Given a run that scored three traces from 0.2 to 0.9, skipped four and had an error on one
    Then its summary reads "scores 0.2 to 0.9, skipped 4, error 1"
    And passes and fails are counted, the most frequent first

  @unit
  Scenario: A dataset row's verdict named true or false reads as its answer
    Given a category verdict labelled "true" with no pass or fail
    Then its row reads "true", while a pass or fail verdict reads pass or fail

  @unit
  Scenario: A dataset row's fail is red and its pass green, whether or not it agrees
    Given verdicts compared with an expected answer
    Then a fail is red and a pass is green, and one that disagrees is outlined
    And an answer that is neither is green when it agrees and red when it does not

  @integration
  Scenario: A run on a dataset says why it failed and offers Retry
    Given the run is refused because the dataset was not found
    When the member runs it
    Then the tab says the dataset was not found and offers Retry

  @integration
  Scenario: A test of a saved evaluation counts how many verdicts agree with the current version
    Given the member edits a saved online evaluation
    When the member runs Test it on Your traces
    Then the saved evaluation is sent so each verdict is compared with its stored one
    And the panel says how many of the compared verdicts agree with the current version
    And a trace whose verdict changed shows the stored verdict struck through, as "was fail"
    And a new evaluation names none and compares nothing

  @integration
  Scenario: The Dataset tab says when the project has no datasets
    Given the project has no datasets
    When the member opens Dataset
    Then the tab says to create one on the Datasets page

  @integration
  Scenario: Test it off for the project says so
    When Test it answers that it is unavailable
    Then the panel says Test it is not on for this project

  # Header

  @integration
  Scenario: The name is the page title, with an Edit button
    Given a saved evaluation named "Polite answers"
    When the member opens its edit address
    Then the header shows "Polite answers" as the page title, at the breadcrumb's size
    And an Edit button turns it into a field of the same size, which a press on Enter closes
    And the header holds History and Save changes as small header buttons, with no Cancel button

  @integration
  Scenario: A new evaluation with no name opens on the name field
    When the member opens a new evaluation
    Then the name shows as a field with "Name this evaluation"
    And saving with no name marks the field

  @integration
  Scenario: A new evaluation is on from its first save
    When the member opens a new evaluation
    Then the header button reads "Turn on", where a saved evaluation reads "Save changes"
    And pressing it creates the evaluation switched on

  @integration
  Scenario: The daily cap sits right after the estimated cost
    When the member opens the editor
    Then the cost strip shows the daily cap right after the estimated cost, clear of the Ask Langy button
    And When it runs and what happens has no daily cap

  # Save

  @integration
  Scenario: The Sample slider sets the share of matches judged
    Given an LLM judge on Every match, where the slider is off
    When the member picks Sample and moves the slider two steps up from 50%
    Then the share field reads 52 and Save writes a sample of 0.52

  @integration
  Scenario: Saving a new evaluation writes its evaluator and the online evaluation
    Given a name, a query that parses and an LLM judge
    And the daily cap is 5 dollars and the sample is 50%
    When the member presses Save
    Then the evaluator is created with the judge's settings
    And the online evaluation is created with the query, trace level, the evaluator, a daily cap of 5 and a sample of 0.5
    And the member returns to the online evaluations page with "Online evaluation saved"

  @integration
  Scenario: The editor has no Cancel button
    When the member opens the editor
    Then the header offers Save and no Cancel, because leaving without saving is just going back

  @integration
  Scenario: Save names what is missing
    When the member presses Save without a name
    Then nothing is written
    And the name says "Name this evaluation."

  @integration
  Scenario: Save while the query is still being checked waits and then saves
    Given the query's check has not answered yet
    When the member presses Save
    Then Save shows as busy and nothing is written yet
    And the evaluation saves by itself once the check accepts the query

  @integration
  Scenario: A save that waits stops when the judge becomes PII detection
    Given Save is waiting for the query's check, with an LLM judge
    When the member changes the judge to PII detection
    Then the save stops and nothing is written
    And the next Save shows the price of PII detection first

  @integration
  Scenario: Save while the query is still being checked shows the issue if the check refuses it
    Given the query's check has not answered yet
    When the member presses Save and the check then refuses the query
    Then nothing is written
    And the query reads "Fix the query in What to evaluate before saving."
    And Save is no longer busy

  @integration
  Scenario: Save while the query is still being checked shows a prompt issue the checked query brings
    Given the prompt reads {{output}}
    And the member edits the query to drop output and presses Save before its check answers
    When the check accepts the new query
    Then nothing is written
    And the prompt reads "The prompt reads {{output}}, which the query does not select."
    And Save is no longer busy

  @unit
  Scenario: Reordering the query's variables writes no new code evaluator version
    Given a saved code evaluator whose inputs are output, then input
    When the query selects input before output and nothing else changes
    Then the judge counts as unchanged and Save writes no new evaluator version
    And a variable the query adds is listed after the saved inputs

  @integration
  Scenario: A new evaluation starts with a daily cap of 1 USD
    When the member starts an evaluation from blank and picks an engine that costs money
    Then the daily cap reads 1 and can be changed or cleared
    And Save sends a cap of 1
    And a saved evaluation opens with the cap it has, none included

  @integration
  Scenario: The daily cap says what happens when it is reached
    When the member points at the help next to the daily cap
    Then it says the evaluation stops for the rest of the UTC day
    And that calls already running, and calls that start before the latest spend is read, still finish and are charged, so a day can end over the cap

  @integration @regression
  Scenario: The daily cap says it cannot count a judge model with no price
    Given an LLM judge whose model has no price, from a cost rule or the catalogue
    When a daily cap is set, the 1 USD a new evaluation starts with or one the member types
    Then the cost strip says under the cap that the cap cannot count this model
    And it says nothing for a priced model, when no model is picked or when the cap is empty

  @integration
  Scenario: The daily cap says what it counts when the evaluator is a workflow
    Given a saved online evaluation whose evaluator is a workflow
    When the member points at the help next to the daily cap
    Then it says only the workflow's LLM nodes count toward the cap
    And that its evaluator nodes and nested workflows count toward budgets

  @integration
  Scenario: A daily cap that is not an amount is refused
    When the daily cap reads "abc" and the member presses Save
    Then nothing is written
    And the cap says it is a dollar amount above zero

  @integration
  Scenario: A daily cap of zero is refused in words that fit the form and the API
    When the daily cap reads "0" and the member presses Save
    Then nothing is written
    And the cap says "A daily cap is more than 0 USD. Clear it, or send null, for no cap."

  @integration
  Scenario: Retrying a save whose online evaluation failed reuses the saved evaluator
    Given the evaluator saved and the online evaluation did not
    When the member presses Save again
    Then no second evaluator is created
    And the online evaluation is created with the first one

  # Edit

  @integration
  Scenario: Retrying a save after changing How to judge writes the change into the saved evaluator
    Given a new evaluation whose evaluator saved and whose online evaluation did not
    When the prompt changes and Save is pressed again
    Then the saved evaluator is updated with the new prompt
    And the online evaluation is created with that evaluator, with no second evaluator

  @integration
  Scenario: A saved evaluation opens with its query, judge, sample and cap
    Given a saved evaluation with a query, an LLM judge, a sample of 0.25 and a daily cap of 10
    When the member opens its edit address
    Then the name, the statement, the judge's prompt, the sample and the cap are filled in

  @integration
  Scenario: A saved evaluation sampling 0% saves without changing its sample
    Given a saved evaluation with a sample of 0
    When the member renames it and presses Save
    Then the evaluation is saved with the new name and a sample of 0

  @integration
  Scenario: The edit screen says while it loads and when the evaluation cannot be read
    When the saved evaluation is loading
    Then the screen shows placeholders
    When reading it fails
    Then the screen says it couldn't load it and offers Retry
    When it does not exist
    Then the screen says it does not exist anymore

  @integration
  Scenario: An evaluation at a level the editor does not know is not edited here
    Given a saved evaluation without a query at an unknown level
    When the member opens its edit address
    Then the screen says why it cannot be edited here
    And the form is not shown

  @unit
  Scenario: A saved judge keeps its reasons on fail through an edit
    Given a saved decision judge with reasons on fail
    When a member changes its prompt and saves
    Then the saved judge still holds the same reasons

  @unit
  Scenario: A decision judge whose reasons carry descriptions is kept as it is
    Given a saved decision judge whose reasons on fail have descriptions
    When the member opens its edit address
    Then Decision model shows it picked and says why, so a save cannot drop the descriptions

  @unit
  Scenario: Compare shows what a deterministic version changed
    Given two versions of a deterministic judge, the newer reading another column
    And two more, the newer passing a match where the older failed it
    When the member compares each newer one
    Then the first shows the Column before and after, the second what counts as a fail
    And a version that moved from an LLM judge reads its engine as Query result

  @unit
  Scenario: Compare shows the stored settings of a judge the editor cannot read
    Given two versions of a judge this editor shows read only
    When the member compares the newer one
    Then the change shows as the stored settings before and after, not as nothing changed

  @unit
  Scenario: Compare shows a change in a setting the editor keeps but does not show
    Given two versions of a PII detection judge that differ only in a kept setting such as its language
    When the member compares the newer one
    Then the change shows as the stored settings before and after, not as nothing changed

  @unit
  Scenario: Compare names a LangWatch model as the picker does
    Given two versions of a judge, the older on LangWatch Evals and the newer on LangWatch Instant
    When the member compares the newer one
    Then each side reads the model's name, never its stored id

  @unit
  Scenario: Compare shows the examples a version added and removed
    Given two versions of a judge, the newer holding another example than the older
    When the member compares the newer one
    Then the added example and the removed one each show what was judged, the answer and the note

  @unit
  Scenario: A judge's examples count in its estimated cost
    Given a judge that holds an example it can answer and one it cannot
    Then the cost estimate is asked with the size of the first alone
    And a judge without examples sends no size

  @integration
  Scenario: A changed set of examples saves a new version
    Given a saved evaluation whose judge holds an example
    When the member removes the example and presses Save changes
    Then the save dialog says 1 example removed
    And saving tells the evaluator which example was removed

  @integration
  Scenario: A save on a label writes the examples the editor shows
    Given an evaluation that follows production at v1, and a v2 whose judge holds other examples
    When the member changes the prompt and presses Save changes
    Then the save dialog says how the examples shown differ from v2
    And saving adds the ones v2 lacks and removes the ones only v2 holds

  @integration
  Scenario: A save on a label compares with the version that is latest by then
    Given an evaluation that follows production, open in the editor
    When another person saves a newer version of its evaluator and the member saves
    Then the examples written are the ones the editor shows

  @integration
  Scenario: The save dialog names an example taught in Review before the editor opened
    Given an evaluation that follows production, and an example taught in Review on a newer version
    When the member opens the editor, which still holds the versions from before, and saves
    Then the versions read again are compared, and the dialog says 1 example removed

  @integration
  Scenario: An example added while the save dialog is open stays
    Given an evaluation that follows production at a version older than the latest
    And the member removed an example and opened the save dialog
    When another person adds an example to the evaluator and the member saves
    Then only the example the member removed is removed

  @integration
  Scenario: The save dialog waits until the examples are compared
    Given an evaluation that follows production at a version older than the latest
    When the save dialog opens and the latest version is still being read
    Then it says so and Save version is off
    And once it is read the dialog says what changes and saves

  @unit
  Scenario: An example taken out and added again is sent with its new answer
    Given a saved judge that holds an example whose correction changed since
    When the member takes the example out and adds it again
    Then the save sends it and the dialog says 1 example updated
    And a save compared with a later version sends nothing of it

  @unit
  Scenario: The editor shows the answers a save stored
    Given a save that stored a newer answer for an example than the one sent
    Then the editor holds the stored answer
    And an example edited while the save ran keeps that edit

  @integration
  Scenario: A save on a label writes nothing while the latest version cannot be read
    Given an evaluation that follows production at a version older than the latest
    When the member saves and the evaluator's versions cannot be read
    Then the editor says so and nothing is written
    And pressing Save again saves

  @integration
  Scenario: An example taken out after a save stopped half way leaves the new version
    Given a save that wrote a version with an added example and then failed on the evaluation
    When the member takes the example out and saves again
    Then the save dialog says 1 example removed
    And the evaluator is told to remove it

  @unit
  Scenario: The save dialog names the version the examples are compared with
    Given v2 lacks one example shown, holds one that is not, and holds a third newly corrected
    Then the dialog says 1 example added, 1 removed, compared with v2
    And it says 1 example keeps its newer correction from v2
    And it says nothing when no example changes

  @integration
  Scenario: An example whose correction is gone leaves the draft
    Given a judge being edited whose added example's correction another person deleted
    When the member saves and the save is refused
    Then the example leaves the draft and the corrections are read again
    And the next save goes through without it

  @integration
  Scenario: An example added elsewhere stays when the evaluation is saved
    Given a saved evaluation open in the editor
    When another person adds an example to its judge and the member saves a changed prompt
    Then the save leaves that example alone

  @integration
  Scenario: A judge that becomes a new evaluator keeps its examples
    Given an online evaluation whose evaluator was deleted, its judge holding an example
    When the member saves it with a new evaluator
    Then the new evaluator is written with the example Test it used

  @integration
  Scenario: A new evaluator keeps its examples as they were stored
    Given a judge saved on a new evaluator, whose example's correction has a newer note by then
    When the evaluator is created and the online evaluation fails to save
    Then the editor shows the example with the note that was stored
    And saving again writes the online evaluation alone

  @integration
  Scenario: Changing How to judge saves a new version with a message
    Given a saved evaluation at evaluator version 2
    When the member edits the prompt and presses Save changes
    Then the editor asks to save as v3 with an optional message
    When the member writes "Fail on partial answers" and saves the version
    Then the evaluator is updated with that commit message
    And the online evaluation keeps its query, conditions and mappings

  @integration
  Scenario: A member who cannot deploy evaluators saves a version without moving the label
    Given a saved evaluation that follows production
    And a member without evaluators:deploy
    When the member changes How to judge and saves
    Then the save dialog offers no label move and says why
    And the version is saved with production left where it was

  @integration
  Scenario: Without analytics:view the decision models are the project's own
    Given a member without analytics:view
    When the member picks Decision model
    Then the project's own decision models are listed and the hosted one is not asked for

  @integration
  Scenario: Retrying the decision models without analytics:view asks only for the project's own
    Given a member without analytics:view
    And the project's decision models fail to load
    When the member presses Retry
    Then the project's own decision models are asked for again
    And the hosted one is still not asked for

  @integration
  Scenario: Saving a How to judge change keeps the evaluator's own name
    Given a saved evaluation named "Checkout politeness" whose evaluator is named "Politeness"
    When the member changes How to judge and saves
    Then the evaluator update carries no name, so "Politeness" keeps its name

  @integration
  Scenario: A version saved from a judge without extra questions clears the ones the latest version has
    Given a saved evaluation whose label shows a version with no extra questions
    And a later version of its evaluator asks extra questions
    When the member changes How to judge and saves
    Then the new version is written with no decision asks and with the judge's own failing answers

  @integration
  Scenario: Saving a version can move the label the evaluation uses
    Given a saved evaluation that uses the production label
    When the member changes How to judge and saves with "Move production to v3" ticked
    Then production is assigned to the new version

  @integration
  Scenario: A label move that fails keeps the save open and retries only the move
    Given a saved version whose label move to it fails
    Then the failure names the label and the version, and the editor stays open
    When Save is pressed again
    Then only the label move is retried, with no second version

  @integration
  Scenario: A label move that fails on a judge already running says only that
    Given an evaluation on a label that points at no version, so it runs the latest one
    And its new version was written and the label move to it failed
    Then the failure names the label and the version, and does not say the new judge is not in use
    When the evaluator was read again and Save is pressed again
    Then only the label move is retried, with no second version

  @integration
  Scenario: A failed move of a label picked in the same save says which judge runs
    Given a saved evaluation on the latest version, and a label that points at an older one
    When the member picks that label, changes How to judge and saves, and the label move fails
    Then the failure says the new judge is not in use

  @integration
  Scenario: An evaluation on the latest version is saved before its new judge
    Given a saved evaluation that runs the latest version of its evaluator, or a label that points at none
    When the member changes the query and How to judge and saves
    Then the online evaluation is updated first and the evaluator version is written after it
    And so the new judge never runs over the old query

  @integration
  Scenario: An evaluation on a label moves the label last
    Given a saved evaluation that uses the production label
    When the member changes How to judge and saves with "Move production to v3" ticked
    Then the evaluator version is written, then the online evaluation, then production is moved

  @integration
  Scenario: A judge that could not be saved says so, and Save again writes it
    Given a save whose online evaluation was updated and whose evaluator version failed
    Then the failure says the judge was not saved, and the editor stays open with the change
    When Save is pressed again
    Then one evaluator version is written and the save ends

  @integration
  Scenario: An evaluation that could not be saved leaves its judge alone
    Given a saved evaluation that runs the latest version of its evaluator
    When its update fails
    Then no evaluator version is written

  @integration
  Scenario: An evaluation on a label that fails to save keeps the version it wrote
    Given a saved evaluation on the production label whose update fails after the version was written
    Then production is not moved
    When Save is pressed again
    Then no second version is written, and production moves to the first

  @integration
  Scenario: Changing only the query writes no evaluator version
    Given a saved evaluation
    When the member edits only the statement and presses Save changes
    Then the online evaluation is updated with the new query
    And the evaluator is not updated

  @integration
  Scenario: An edit that leaves How to judge alone keeps the evaluation's stored settings
    Given a saved online evaluation with stored settings
    When only its name changes and it is saved
    Then the stored settings are written back as they were

  @integration
  Scenario: The judge's prompt and answers say what to do in plain words
    When LLM judge is picked
    Then no line under the prompt or the answers explains how they work
    And that holds when the prompt stops reading {{input}}
    And a score judge's range and a Query result column have no line under them either

  @integration
  Scenario: Follow-up actions say they cannot be set up yet
    When the editor opens
    Then the follow-up actions are shown but cannot be ticked
    And a line under them says they cannot be set up here yet
    And the row is labelled Follow-up, which reads right for one action or several

  @integration
  Scenario: Uses version picks the label the evaluation follows
    Given a saved evaluation whose evaluator has the labels production and staging
    Then the editor itself shows no Uses version picker
    When the member opens History, presses Pin a version, picks staging and saves
    Then the online evaluation is updated to follow staging

  @integration
  Scenario: History lists the versions and compares one with the version before
    Given a saved evaluation with versions 1 and 2, where version 2 changed the prompt
    When the member opens History and compares v2
    Then the dialog shows the prompt's words before and after

  @unit
  Scenario: A judge's price per 1,000 reads in dollars, or under a cent
    Given a judge's estimated cost per call
    Then its price reads as dollars per 1,000 judged traces
    And a price below one cent per 1,000 reads "under $0.01 per 1,000"

  @unit
  Scenario: A Test it row with no text in its variables is named by its trace
    Given a matched trace whose variables are only numbers, booleans or empty, such as matched 0
    Then its row reads "trace" and the trace id's last 8 characters, past any "trace_" prefix
    And the line under it reads each variable by name, such as "matched 0 · tokens 48,210"
    And a trace with text variables reads its first two texts, or one text over the short trace id and the other values

  @unit
  Scenario: A skip reason reads in plain words
    Given a skipped verdict whose details name the reason nothing_to_judge
    Then the hover reads that the judge had nothing to read
    And details naming no known reason read as they are

  @unit
  Scenario: A conversation row shows the message the query matched
    Given a query over conversations that filters on the text "refund"
    And a conversation whose second user message asks for a refund
    Then its row shows that message under its role, from a little before the matched words
    And the system prompt, the transcript's heading and its role marks never show
    And a text the judge reads beside the conversation, such as a tool's output, shows under its name
    But with neither, the row shows the last user message as its input
    And a trace row adds nothing to its trace

  @unit
  Scenario: A conversation row shows what was said, not the steps between
    Given a conversation read with the tools its turns used, listed or named in a line
    Then its row shows the last user message alone, even where the query names one of those tools
    And the opened row shows the steps apart, between the messages

  @unit
  Scenario: The default prompt puts each variable under its own label
    When the member picks LLM judge at trace level
    Then the default prompt states the task first, then "Input:" over {{input}} and "Output:" over {{output}}
    So the judge sees where the input ends and the output starts
    And a prompt saved with an earlier default still follows the level, as one nobody edited

  @unit
  Scenario: An opened Test it row reads its variables for a person
    Given a judged row whose variables are a conversation transcript, a JSON object and a plain text
    Then the transcript reads as its messages, each with its role, without the heading, totals or turn headers
    And the JSON reads as a tree rather than one line of text
    And the plain text reads as it is, an empty one as "empty"

  @integration
  Scenario: Leaving the editor with unsaved changes asks first
    Given an open online evaluation whose name the member changed
    When they follow a link to another page or press the browser's back button
    Then the editor asks "Discard unsaved changes?"
    And Keep editing stays with the change kept
    And Discard goes on to the other page
    And reloading the page asks too
    And a saved judge whose label could not be moved counts as a change until it is

  @integration
  Scenario: Leaving the editor with nothing changed asks nothing
    Given an open online evaluation
    When the member clicks around without changing it, or changes a name and puts it back
    Then a link to another page opens at once
    And so does the list after a save
    And a default model that arrives after a click is no change of theirs

  @integration
  Scenario: A save that stopped half way counts from what it stored
    Given an evaluation whose new name was stored and whose new judge was not
    When the member puts the old judge back
    Then nothing counts as unsaved
    But putting the old name back does

  @integration
  Scenario: A ticked follow-up action that is not saved counts as an unsaved change
    Given an open online evaluation
    When the member ticks a follow-up action
    Then leaving the editor asks first

  @integration
  Scenario: Test it says the judge reads text only when a listed trace holds an image
    Given Test it lists traces and one of them holds an image
    When the member picks a judge that reads a prompt
    Then Test it says the judge reads text only
    But it says nothing when no listed trace holds an image
    And the line goes once the member switches to a judge that reads no prompt
