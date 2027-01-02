Feature: What to evaluate in the online evaluation editor
  Behind release_online_evaluations_editor the online evaluations page opens a new editor at
  /:project/online-evaluations/new. Its "What to evaluate" section shows one LangWatchQL
  statement three ways: Simple (one sentence of tokens), Variables (filters and variables
  as rows) and Query (the statement itself). Every view edits the same statement. Each edit is
  parsed through monitor.describeQuery after a short pause (parse only, no ClickHouse), and the
  sentence and rows are drawn from that parse. A condition the vocabulary does not know shows as
  one "Custom condition" token. Under the section the cost strip shows matched traces, model
  calls and cost a day from evaluations.estimateOnlineEvaluationCost (ADR-243). ADR-235.

  Background:
    Given a project with release_online_evaluations_editor on

  @integration
  Scenario: The online evaluations page opens the new editor
    When a member who manages evaluations opens the online evaluations page
    Then "New online evaluation" opens /<project>/online-evaluations/templates instead of the drawer
    And the page offers no "More evaluation types" button that opens the old drawer

  @integration
  Scenario: With the editor on, every evaluation opens in the editor
    When a member edits a trace-level evaluation whose judge the editor can write, a conversation-level one without a query, one with a workflow evaluator, one with a specialised model or a trace-level one set up before queries
    Then each opens /<project>/online-evaluations/<id>/edit, and no drawer opens

  @integration
  Scenario: Without the flag the page offers only the drawer
    Given release_online_evaluations_editor is off for the project
    When a member opens the online evaluations page
    Then the header offers no new editor
    And the editor address is not found, because its screen declares the flag

  @integration
  Scenario: A new evaluation starts from a statement that reads the input and the output
    When the editor opens
    Then Simple reads "Every trace from your live application, not tests or simulations, the judge reads the input and the output."
    And the Query tab holds the same statement over traces

  @integration
  Scenario: Typing in the Query tab is parsed after a pause
    Given the Query tab is open
    When the member types a condition on a metadata attribute
    Then monitor.describeQuery is asked once, for the last statement typed, after the pause
    And Simple reads the condition as a token, such as "Metadata channel = web"

  @integration
  Scenario: A condition the vocabulary does not know is one Custom condition token
    When the statement holds a condition that describe marks as custom
    Then Simple shows it as one "Custom condition" token
    And the token shows the condition's SQL

  @integration
  Scenario: Adding a condition in Simple prints it into the query
    When the member adds the condition "Input mentions refund" from the sentence
    Then the Query tab holds "positionCaseInsensitive(CapturedInput, 'refund') > 0" in its WHERE
    And the sentence shows the new token at once, before describe answers

  @integration
  Scenario: A condition form that cannot be printed names the input it is about
    When the member presses Done on a metadata condition with no key
    Then the form says "Name the metadata key."
    And the Metadata key input is marked invalid and described by that message

  @integration
  Scenario: Removing a filter in Variables removes it from the query
    Given a statement with two conditions
    When the member removes one in the Variables tab
    Then the Query tab keeps only the other condition

  @integration
  Scenario: Adding a variable in Variables selects it in the query
    When the member adds "The trace as readable text" as a variable from the field picker
    Then the Query tab selects "llm_readable_trace(TraceId, 8000) AS trace"
    And Simple reads it among what the judge reads
    And the picker offers no conversation-level field at trace level

  @integration
  Scenario: Add variable offers every field the project's traces carry
    Given the project's recent traces carry the metadata key "customer_tier" and the span "get_order"
    And the project runs the one-minute micro-batch
    When the member opens Add variable in the Variables tab
    Then the field picker offers the trace's fields, Metadata and Spans, as the dataset mapping does
    When the member picks Metadata, then customer_tier
    Then the Query tab selects "Attributes['metadata.customer_tier'] AS customer_tier"
    When the member picks Spans, then get_order, then Output
    Then the Query tab selects "span_output(TraceId, 'get_order', '$') AS get_order"
    And typing an expression and picking it as a value selects that expression

  @integration
  Scenario: A variable's details say what it reads in words, not the column
    Given the default statement
    When the member opens the input variable in Simple
    Then it reads "The judge reads {{input}} from the input."
    And no column name like CapturedInput shows

  @integration
  Scenario: Variables has no second copy of the query
    When the member opens the Variables tab
    Then no Show query switch shows, since the Query tab already edits the statement

  @integration
  Scenario: A condition the field's form cannot write shows its SQL instead of a form
    When the statement holds "TotalCost = 0", an operator the Cost form does not offer
    Then Simple names it by its kind, "Trace condition"
    And opening it shows the condition's SQL, not a form showing another operator

  @integration
  Scenario: A query the words cannot show in full opens in Query with Simple closed
    When the statement holds an ORDER BY, GROUP BY, comment or unaliased selection
    Then the Query tab is open and Simple cannot be opened
    And Variables shows the level and leaves out its filters and variables
    When the member removes that part
    Then Simple can be opened again and Query stays open

  @integration
  Scenario: Saving a query the words cannot show in full keeps all of it
    Given a saved evaluation whose query has an ORDER BY
    When the member opens it, renames it and saves
    Then the saved query still has the ORDER BY

  @integration
  Scenario: A statement that does not parse keeps the last good sentence and names the issue
    When the member types a statement that describe refuses with an issue at a line and column
    Then the Query tab shows the issue's message and its line and column
    And Simple and Variables keep the last statement that parsed and say where the issue is

  @integration
  Scenario: A statement written in words that does not parse names the issue where it was written
    Given the editor is open in Simple
    When a variable is added that the parse refuses
    Then Simple says the query cannot be saved and names the issue
    And the sentence stays editable so the variable can be removed
    And the cost strip waits for a statement that parses
    And Open Query shows the same issue in the Query tab

  @integration
  Scenario: An empty statement is not sent
    When the member clears the Query tab
    Then nothing is sent to describe
    And the editor asks for a statement

  @integration
  Scenario: A parse that fails to answer says so and offers a retry
    When monitor.describeQuery fails
    Then the section says the query could not be checked and offers Retry

  @integration
  Scenario: The cost strip estimates the statement after a pause
    When a statement parses
    Then the strip shows matched traces, model calls and cost a day, and an icon beside Estimated cost says on hover the window they were counted on

  @integration
  Scenario: The cost strip counts only a statement describe has accepted
    When an edit in words is drawn at once but describe has not answered when the strip's pause ends
    Then nothing is counted for that statement
    And the strip waits for the query to parse

  @integration
  Scenario: The cost strip says when a figure is a floor, under a cent or not priced
    When the estimate was counted on the last 24 hours, with counts that are floors
    Then the strip shows "at least" before the counts and the cost, and the icon beside Estimated cost says the last 24 hours
    And calls that cost nothing show "$0.00 a day" without "at least"
    And an exact cost under a cent shows "under $0.01 a day"
    And an estimate with no price shows "Not priced"

  @integration
  Scenario: The cost strip says how a routed Decision model is priced
    When the estimate was priced at the expected charge of a routed check
    Then the strip says it is priced at the rate of the model picked, named as its picker names it
    And an estimate priced at the decision rate says it is priced as the Decision model

  @integration
  Scenario: The cost strip names the hosted model once, as the picker does
    When a Decision model is picked and the estimate was priced at a routed price
    Then the strip names LangWatch's model as the picker does, LangWatch Instant (preview)
    And it says so on hover of the icon beside Estimated cost, not in a sentence of its own

  @integration
  Scenario: The cost strip prices no Decision model while there is none to start on
    When the Decision model engine is picked and the list of decision models cannot be loaded
    Then the cost reads "None yet" and the strip says to choose a model
    And the icon beside Estimated cost is not shown, as there is no cost to explain
    And no price per 1,000 shows, and Test it says nothing of what a run costs

  @integration
  Scenario: The matches stay on screen while only the judge changes
    Given the cost strip has counted what the statement matches
    When the member picks another way to judge
    Then the matched traces and the model calls keep their figures, and only the cost is worked out again
    And a change of the sample keeps the matched traces
    But a change of what is matched counts them again

  @integration
  Scenario: A picked hosted model keeps its price for a member who cannot read its release
    Given a saved judge on LangWatch's hosted model and no decision model of the project's own
    When a member without analytics:view opens it
    Then the hosted model is not listed for them, and the cost of the saved judge still shows

  @integration
  Scenario: The cost strip prices no LLM judge model the project cannot call
    When the LLM judge's model belongs to a provider the project has not enabled
    Then the cost reads "None yet" and the strip says to choose a model the project can call
    And no price shows beside the model
    And the matches and calls are still shown
    And the price stays when the project's providers cannot be read

  @integration
  Scenario: The cost strip bridges a per call price to a per token one
    When a hosted Decision model is picked and priced
    Then the price beside the model reads per 1,000 decisions
    And the strip names the size of a call, about so many tokens a call

  @integration
  Scenario: An own decision model is not priced at the hosted rate
    When the picked Decision model is the project's own
    Then the cost reads "Not priced" and the strip says its provider bills it, from the estimate's own-model basis
    And no price per 1,000 shows beside the model
    And Test it shows no price and does not say the calls are billed

  @integration
  Scenario: The cost strip says hosted models are off for the organization
    When the picked Decision model is hosted and hosted models are off for the organization
    Then the cost reads "Not priced" and the strip says "Hosted models are off for this organization"
    And Test it does not say the calls are billed

  @unit
  Scenario: A draft at its saved limits is estimated
    Given a Decision model draft with its prompt, questions, categories and reasons at the saved limits
    When the strip asks for the estimate
    Then the estimate takes the draft, which is sent in the body of a request and not in its URL

  @integration
  Scenario: A call whose size could not be read is not billed to an own model
    When a hosted Decision model's estimate is unpriced because the call's size could not be read
    Then the strip says the size of a call could not be read
    And it does not say the provider bills it
    And Test it says each call is billed as a test

  @integration
  Scenario: The cost strip says an own decision model that is off cannot run
    When the picked Decision model is the project's own and its provider is off or has no key
    Then the cost reads "Not priced" and the strip says "This model can't run here"
    And it says so too once no decision model is left to pick
    And Test it does not say the calls are billed

  @integration
  Scenario: A model with no known price says so
    When an LLM judge's model has no known price
    Then the strip says this model has no known price

  @integration
  Scenario: A project with no decision model shows no cost for one
    When the Decision model engine is picked and the project has no decision model
    Then the cost reads "None yet" and the strip says to set up a decision model
    And the model row says where one is turned on or set up
    And the matches and calls are still shown

  @integration
  Scenario: A draft with no engine yet is priced as a yes or no Decision model
    When a statement parses before an engine is picked
    Then the estimate is asked for a Decision model with no kind named, which is priced as one yes or no question

  @integration
  Scenario: The cost of PII detection never reads as a floor
    Given PII detection, priced at the most a call can cost, on counts that are floors
    Then the strip shows "at least" before the counts and not before the cost

  @integration
  Scenario: The cost strip says when it cannot estimate
    When the estimate answers an issue, or fails
    Then the strip shows no figures and says why

  @integration
  Scenario: A member writes a custom condition
    When the member picks "Custom condition" in the condition form and writes "TotalCost > 0.01 OR TraceName = 'checkout'"
    Then the Query tab holds "(TotalCost > 0.01 OR TraceName = 'checkout')" in its WHERE
    And Simple shows it as one "Custom condition" token

  @integration
  Scenario: A custom condition opens as editable SQL
    Given the statement holds a condition that describe marks as custom
    When the member opens its token
    Then the form shows its SQL in an editable box
    And Done writes the edited SQL back into the query

  @integration
  Scenario: A custom condition with no SQL names the box
    When the member presses Done on a custom condition with no SQL
    Then the form says "Write the condition in SQL."

  @integration
  Scenario: A member keeps only traces that called a tool
    When the member picks "Tool called" in the condition form and writes "issue_refund"
    Then the Query tab holds "TraceId IN (SELECT TraceId FROM spans WHERE SpanAttributes['langwatch.span.type'] = 'tool' AND SpanName = 'issue_refund')" in its WHERE
    And Simple shows it as "Tool called = issue_refund"

  @integration
  Scenario: A member keeps only traces whose conversation ended
    When the member picks "Conversation ended" in the condition form
    Then the form asks for no value and shows that the agent marks it ended, on, and that it goes quiet, off
    And Done puts "TraceId IN (SELECT TraceId FROM spans WHERE SpanAttributes['langwatch.conversation.ended'] = 'true')" in the WHERE
    And Simple shows it as "Conversation ended"

  @integration
  Scenario: A conversation that ends when it goes quiet is judged as a conversation
    Given an evaluation that judges each trace
    When the member picks "Conversation ended" in the condition form and turns on that it goes quiet for 10 minutes
    Then the form says it judges each conversation once it ends
    And Done moves the evaluation to the conversation level, ended by the agent's mark or 10 quiet minutes
    And with neither way on, Done says to pick at least one

  @integration
  Scenario: A condition changed into a conversation that goes quiet leaves the statement
    Given an evaluation that judges each trace where the tool issue_refund was called
    When the member changes that condition to "Conversation ended", going quiet after 10 minutes
    Then the evaluation judges each ended conversation
    And the statement no longer holds the tool condition

  @integration
  Scenario: Conversation ended keeps the conditions the member sees, not those the level had before
    Given an evaluation that judged each conversation, and judges each trace again
    When the member keeps the channel web and then picks "Conversation ended", going quiet
    Then the evaluation judges each ended conversation of the channel web

  @integration
  Scenario: A condition left half written is there when the form opens again
    When the member picks a field and types a value, then closes the condition form without Done
    Then opening it again shows the same field and value
    And after Done the form opens empty for the next condition

  @integration
  Scenario: The form offers Tool called and Conversation ended wherever the editor is on
    When the member opens the condition form
    Then "Tool called" and "Conversation ended" are among its fields

  @unit
  Scenario: A Tool called or Conversation ended condition is judged on the micro-batch
    When describe plans a Tool called or a Conversation ended condition
    Then each reads the spans of the trace and runs on the micro-batch, as no streaming filter says it

  @unit
  Scenario: A Tool called condition with no tool named names the value
    When the member presses Done on a Tool called condition with no tool
    Then the form says "Name the tool." beside the value

  @integration
  Scenario: A member adds the tools a trace called as a variable
    When the member adds "Tools called" as a variable
    Then the Query tab selects "tool_names(TraceId) AS tools"
    And Simple reads "the tools called"

  @integration
  Scenario: The variable menu offers Tools called wherever the editor is on
    When the member opens the variable menu
    Then "Tools called" is among its sources

  @unit
  Scenario: Each vocabulary condition reads as plain words and prints back to the same condition
    When a condition on metadata, a model, the trace name, the cost, the duration, a text search, a span name, a tool called or a conversation end is read as words
    Then it reads as its field, operator and value
    And printing those words gives back the condition

  @unit
  Scenario: A value with a quote prints as a safe string literal
    When the member writes the value "it's" for a metadata condition
    Then the printed condition escapes the quote

  @unit
  Scenario: Variables print as aliased selections and keep their names unique
    When a variable is added whose name is already taken
    Then it gets the next free name
    And the statement selects TraceId first, then each variable as "<expression> AS <name>"

  @unit
  Scenario: A custom condition prints as written and reads back as custom
    When a custom condition is printed from the words "TotalCost > 0.01 OR TraceName = 'checkout'"
    Then it is the condition of kind custom with that text
    And a statement holding it wraps it in parentheses

  @integration
  Scenario: A member adds a span output variable
    When the member adds "Span output" as a variable with the span "get_order" and the path "$.status"
    Then the Query tab selects "span_output(TraceId, 'get_order', '$.status') AS status"
    And the Variables tab shows it as the span output of get_order at $.status
    And Simple reads "the get_order output at $.status as status"

  @integration
  Scenario: A span output form with no span name names the input it is about
    When the member adds a span output with no span name
    Then the form says "Name the span." beside the span name and adds nothing

  @unit
  Scenario: A span output variable prints as span_output over the trace and reads back
    When a span output is printed from the span "get_order" and the path "$.items[0].sku"
    Then it is "span_output(TraceId, 'get_order', '$.items[0].sku')" named after the path's last key
    And reading that expression gives back the span and the path
    And a path that does not start with $ is a problem the form names

  @integration
  Scenario: Editing an evaluation shows how much of its judge input the prompt cache served
    Given a saved online evaluation whose runs this week read 62 percent of their judge input from the prompt cache
    When the member opens it in the editor
    Then the cost strip shows a Prompt cache cell reading "62% cached"

  @integration
  Scenario: The cost strip shows no prompt cache cell when nothing was read from the cache
    Given a saved online evaluation whose runs read nothing from the prompt cache, or recorded no judge tokens
    When the member opens it in the editor
    Then the cost strip has no Prompt cache cell
    And a new evaluation's cost strip has none either

  @unit
  Scenario: The prompt cache share reads as a whole percent
    Then a share of 0.624 reads "62% cached", a share under one percent reads "under 1% cached"
    And a share of 0 or an unknown share reads nothing

  @integration
  Scenario: A variable's source is changed on the shared mapping picker
    Given the default statement
    When the member opens the input variable's mapping in the Variables tab and picks "Output"
    Then the Query tab selects "CapturedOutput AS input"
    And the variable names show as blue variable badges with a thin border, as a prompt shows its variables

  @integration
  Scenario: A variable is renamed in the Variables tab
    Given the default statement
    When the member renames the input variable to "question"
    Then the Query tab selects "CapturedInput AS question"

  @integration
  Scenario: A variable name that cannot be an alias is refused where it is typed
    Given the default statement
    When the member renames the input variable to "1st"
    Then the Variables tab says the name must start with a letter or an underscore
    And the Query tab still selects "CapturedInput AS input"

  @unit
  Scenario: A variable maps to its source, or to the expression it reads
    When a variable read from a source the level offers is drawn on the mapping picker
    Then it maps to that source, and picking another source reads that source's expression
    And a metadata value maps to Metadata and its key, and a whole span output to Spans, the span and Output
    And at conversation level the picker offers the user, the customer and the turns too
    And a span output or a written expression maps to its expression as a typed value
    And a rename to a name another variable or the upstream result holds is refused with its reason

  @unit
  Scenario: A variable a condition reads keeps its name
    Given a condition reads the input variable by its name
    When the member renames the input variable
    Then the rename is refused, saying the condition reads it
    And a condition that only holds the name in a quoted value does not stop the rename

  @integration
  Scenario: The Query editor completes from the project schema
    Given analytics lends its LangWatchQL editor
    When the member opens the Query tab
    Then the statement is edited in that editor for this project, which completes views, columns and functions from the live schema
    And typing in it changes the statement

  @integration
  Scenario: At batch level the Query editor offers the window bounds
    Given analytics lends its LangWatchQL editor
    When the member picks Batch and opens the Query tab
    Then the editor offers the period start and end parameters after "{"
    And at trace level it offers no parameter

  @integration
  Scenario: A refused query marks its place in the Query editor
    Given analytics lends its LangWatchQL editor
    When the query is refused at a place in it
    Then the editor is marked invalid and draws the refusal at that line and column
    And the editor is described by the refusal

  @integration
  Scenario: Without the lent editor the Query tab keeps the code box
    Given no module lends the LangWatchQL editor
    When the member opens the Query tab
    Then the statement is edited in the code box

  @integration
  Scenario: Closing the level settings changes nothing behind them
    Given the level settings are open over the engine tiles
    When the member clicks outside to close them
    Then nothing behind them takes the click
    And they close

  # An evaluation moved onto a query keeps its preconditions, which the runtime still applies after
  # the query matches. The editor shows them as an "Only when" block, never hidden, and only edits
  # or removes them: it never adds one.

  @integration
  Scenario: A moved evaluation shows its kept conditions under What to evaluate
    Given a saved online evaluation whose query is "SELECT TraceId FROM traces" and whose preconditions hold "Input contains refund"
    When the member opens it in the editor
    Then an "Only when" block under What to evaluate shows the field "Input", the rule "contains" and the value "refund"

  @integration
  Scenario: Kept conditions the query does not answer to yet say so
    Given a saved online evaluation that had its own query before the upgrade, with conditions stored beside it
    When the member opens it in the editor
    Then the "Only when" note says everything the query matches is judged, and that saving applies the conditions
    And once a save has applied them, the note is gone

  @integration
  Scenario: A new evaluation has no Only when block and saves no conditions
    When the member saves a new evaluation written in the editor
    Then the editor showed no "Only when" block
    And the online evaluation is created with empty preconditions

  @integration
  Scenario: Editing a kept condition saves the edited condition
    Given a saved online evaluation whose preconditions hold "Input contains refund"
    When the member changes the rule to "does not contain" and the value to "chargeback" and saves
    Then the update writes the precondition input not_contains "chargeback"

  @integration
  Scenario: Removing kept conditions saves without them
    Given a saved online evaluation whose preconditions hold two conditions
    When the member removes one condition and saves
    Then the update writes only the other condition
    And when the member removes the whole block and saves, the update writes empty preconditions

  @integration
  Scenario: A kept condition left without a value stops the save
    Given a saved online evaluation whose preconditions hold "Input contains refund"
    When the member clears the value and saves
    Then nothing is written and the block says to fill in every condition or remove it

  @integration
  Scenario: A kept condition on a field no longer offered stops the save until it is removed
    Given a saved online evaluation whose preconditions hold "Trace Name does not contain health" and "Input contains refund"
    When the member opens it in the editor
    Then the block shows the field "Trace Name", the rule "does not contain" and the value "health"
    When the member saves
    Then nothing is written and the block says Trace Name can no longer be used and to remove that condition
    When the member removes that condition and saves
    Then the update writes only "Input contains refund"

  @integration
  Scenario: A kept condition may match a single space
    Given a saved online evaluation whose preconditions hold "Input contains" one space
    When the member saves it
    Then the update writes the condition back with its space
    And a metadata condition whose key is one space is written back too, while an empty key stops the save

  @integration
  Scenario: A metadata condition keeps its key
    Given a saved online evaluation whose preconditions hold "Metadata channel is web"
    When the member opens it in the editor
    Then the block shows the metadata key "channel" beside the field, and saving writes the key back
