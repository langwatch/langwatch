Feature: Conversation level in the online evaluation editor
  Behind release_online_evaluations_editor the editor's level settings offer Conversation next to
  Trace, and Batch (online-evaluation-editor-batch-level.feature). A conversation-level evaluation reads FROM conversations,
  outputs TraceId and ConversationId, and is judged once when the conversation ends: on the
  reserved langwatch.conversation.ended attribute, on an "Also ends when" condition over its
  traces, or after quiet minutes. The end rule lives in the level settings, never in the WHERE.
  ADR-260.

  Background:
    Given a project with release_online_evaluations_editor on

  @unit
  Scenario: A conversation-level statement reads the conversations view and outputs the conversation
    When the parts are printed at conversation level
    Then the statement selects TraceId and ConversationId before the variables
    And it reads FROM conversations

  @unit
  Scenario: Conditions on a conversation print back into words
    When a condition on the traces in it, its user, its customer, a label, an error or its metadata is printed
    Then it reads back into the same words
    And a metadata condition reads the metadata of the conversation's last trace

  @unit
  Scenario: Each level offers only the conditions its view can answer
    When the condition form lists its fields at trace level, at conversation level and for an end condition
    Then trace level offers no conversation field
    And conversation level offers metadata, and no field on the trace's input, output or spans
    And an end condition offers neither the conversation ended attribute nor another evaluation

  @unit
  Scenario: Changing the level keeps what the new level can read
    When a statement written in words changes level
    Then the conditions and variables the new level offers stay
    And a metadata condition is rewritten for the level it moves to
    And a statement left with no variable reads the new level's default

  @unit
  Scenario: The whole trace becomes the whole conversation when the level changes
    Given an evaluation that reads only the whole trace, as {{trace}}
    When the member picks Conversation, as a batch or not
    Then it reads the whole conversation with its tools, and the judge question reads {{conversation}}
    And the sentence says the judge reads "the conversation with tools"
    And switching back to Trace with nothing edited gives the same query and question back
    And a whole trace read beside another variable, or under another name, stays the last trace

  @unit
  Scenario: An end rule that never ends cannot be saved
    When the attribute, the condition and the quiet minutes are all off
    Then the end rule says to pick at least one way for a conversation to end
    And quiet minutes outside 1 to 10,080 are refused on their own field

  @unit
  Scenario: A stored end rule reads back into the controls
    When a saved end rule is read into the controls and written again
    Then the same end rule is written
    And a missing end rule reads as the attribute or 30 quiet minutes

  @unit
  Scenario: A conversation-level evaluation with a query is edited in the editor
    When a member edits a conversation-level evaluation with a query
    Then the editor accepts it
    And one without a query opens too, on every conversation

  @unit
  Scenario: A conversation's untouched prompt follows a new result type
    Given a conversation-level judge whose prompt is the conversation default for pass or fail
    When the member changes the result type to Score
    Then the prompt is the conversation default for Score
    And a prompt the member wrote stays as written

  @unit @integration
  Scenario: Changing the level rewrites the judge question's variables
    Given a judge question that reads {{conversation}}
    When the member switches the level from Conversation to Trace
    Then the question reads {{input}} and {{output}} instead, the variables the sentence now names
    And switching back to Conversation reads {{conversation}} again
    And a default question becomes the new level's default question

  @integration
  Scenario: The judge question follows a query written by hand for the new level
    Given a trace-level evaluation whose query Simple cannot show in full and whose question reads {{output}}
    When the member picks Conversation
    Then the query and the question stay as written
    When they write a query over conversations that Simple cannot show in full either, and it is accepted
    Then the question reads {{conversation}}
    And it does too when that query was written before the level was picked

  # What the prompt reads follows what the accepted query selects, never which level was picked.
  @unit @integration
  Scenario: A question whose variables the new query selects stays as written
    Given a trace-level evaluation whose question reads {{output}}
    When the member picks Conversation and writes a query over conversations that still selects output
    Then the question still reads {{output}}
    When they replace output with conversation in that query
    Then the question reads {{conversation}}

  @integration
  Scenario: Going back to a query the level had refused brings its question back
    Given a trace-level evaluation whose query Simple cannot show in full and whose question reads {{output}}
    When the member picks Conversation, which refuses that query, and writes one over conversations
    And they write the first query back, which Conversation refuses, and pick Trace
    Then the question reads {{output}} again

  # The question shown is the source. A change of the query replaces only names it does not select,
  # and the one before that change is remembered, to come back while nothing was edited.
  @integration @unit
  Scenario: Putting a variable back in the query brings the question's own words back
    Given a conversation-level question "Compare {{output}} with {{conversation}}." over a query that selects both
    When the member removes output from the query, and later puts it back
    Then the question reads exactly as it was written
    And one that reads a variable the query renamed reads it by its new name while the query selects that
    And it reads the old name again once the query selects that without the new one
    But not once another variable has the old name: the new name stays, and is reported as missing
    And a trace-level question is back with its first query, however many queries over conversations came between

  # Undone in any order: type, change view, rename, remove and add back, as one table of sequences.
  @unit @integration
  Scenario: An edit typed and taken back leaves the question's own words
    Given a trace-level question "Question: {{input}} / Answer: {{output}}" shown over a query on conversations
    When the member types a character in it, deletes it and picks Trace
    Then the question reads exactly as it was written
    And so does one that lost a variable, once that variable is back in the query
    And so does one cleared and undone after a column was added
    And an edit deleted and typed again reads as it was first typed

  @unit
  Scenario: An edited question gives a variable back when one variable is behind it
    Given a trace-level question that reads {{output}}, shown over conversations as {{conversation}}
    When the member edits it there and picks Trace
    Then it reads {{output}} wherever it read {{conversation}}, and the edit stays
    But one whose {{input}} and {{output}} both became {{conversation}} reads "{{input}} and {{output}}" there

  @unit
  Scenario: Only a variable the query lost is replaced in an edited question
    Given a question the member edited after its variables were replaced or renamed
    When a query is accepted that selects a variable it reads
    Then that variable stays, also when another one read the same before

  # Checked with random orders of edits, renames, view changes and columns put in or taken out.
  @unit
  Scenario: The words a member typed never change
    Given a question the member wrote over any query
    When they edit it, rename variables and change the query in any order
    Then the question shows exactly what they typed until the query changes
    And a change of the query replaces whole variables only, never the words around them
    And an edited question never loses a variable the query selects
    And a question typed over a query is back with that query while nothing was edited since

  @unit
  Scenario: Messages that read alike keep their own words
    Given a judge written as a user message {{input}} and an assistant message {{output}}, which both read {{conversation}} over conversations
    When the member removes the user message there and picks Trace
    Then the message left reads {{output}}
    And with no message removed, one whose role alone changed there keeps its own words too
    And so does the single prompt, when the member switches to one

  @unit
  Scenario: A default question the new query cannot answer stays as written
    Given an untouched trace-level default question
    When the accepted query reads conversations and selects only input
    Then the question stays as written, not the conversation default

  @unit
  Scenario: A saved default stays as saved while its query reads the same view
    Given a saved question that is a default of an earlier version
    When the member removes one of its variables from the query, which goes on reading traces
    Then the question stays as saved, not today's default

  @unit
  Scenario: A question is never reworded to a variable the query does not select
    Given a trace-level judge question that reads {{output}}
    When the accepted query reads conversations and selects only the first message
    Then the question stays as written
    And one that reads {{conversation}} over traces that select only output reads {{output}}

  @unit
  Scenario: A name written in the question ahead of the query stays
    Given a conversation-level question that reads {{output}}, which the query never selected
    When the member adds another variable to the query
    Then the question still reads {{output}}
    But a query that reads the other view replaces it, unless that query selects it

  @unit
  Scenario: Changing the level rewrites the judge's messages too
    Given a judge written as messages that read {{input}} and {{output}}
    When the member switches the level from Trace to Conversation
    Then every message reads {{conversation}} instead
    And switching back with nothing edited gives the messages their own words back

  @unit @integration
  Scenario: A question goes back to its own words when its level is picked again
    Given a trace-level judge question "Question: {{input}} / Answer: {{output}}"
    When the member switches to Conversation and back to Trace without editing it
    Then the question reads exactly as it was written
    And one edited at Conversation keeps the edit, reading the trace variables at Trace

  @unit
  Scenario: Code at conversation level starts from code that reads the conversation
    Given What to evaluate reads only the conversation
    When the member picks Code
    Then the code takes conversation and its body reads conversation, never output
    And code the member edited only has its entry line rewritten

  @unit
  Scenario: Starter code reads only a variable the query gives
    Given What to evaluate reads only the conversation with tools, as thread
    When the member picks Code
    Then the code takes thread and its body reads thread, never output

  @integration
  Scenario: An end rule issue shows beside the closed level token
    Given a conversation-level evaluation with 0 quiet minutes
    When the member closes the level settings and presses Save
    Then the level token is marked and the quiet minutes issue shows beside it
    And opening the level settings shows the issue on the quiet minutes field

  @integration
  Scenario: The level settings offer Conversation
    When the member opens the level token in Simple
    Then Trace and Conversation can be picked
    And picking Conversation shows when it ends

  @integration
  Scenario: The end settings say they are all about when a conversation ends
    When the member picks Conversation in the level token
    Then the settings are titled "When a conversation ends"
    And each way to end is one bordered row with its words left and its control right
    And the ways that can be turned off have a switch, the condition has its own button
    And clicking the words of a row turns its switch on or off

  @integration
  Scenario: Picking Conversation rewrites the statement over conversations
    When the member picks Conversation
    Then Simple reads "Every ended conversation from your live application, not tests or simulations, the judge reads the conversation."
    And the Query tab reads FROM conversations and selects TraceId and ConversationId
    And picking Trace again brings back the statement it had

  @integration
  Scenario: A new conversation-level evaluation ends on the attribute or after 30 quiet minutes
    When the member picks Conversation
    Then the Variables tab shows an Ends when row
    And the attribute and 30 quiet minutes are on, with no Also ends when condition

  @integration
  Scenario: Unticking every way to end shows an issue and Save writes nothing
    Given a conversation-level evaluation
    When the member turns off the attribute and the quiet minutes
    Then the end rule says to pick at least one way for a conversation to end
    And Save writes nothing

  @integration
  Scenario: An Also ends when condition the server refuses shows on that control
    Given a conversation-level evaluation
    When the member adds an Also ends when condition the server cannot read
    Then the server's message shows under the Also ends when control

  @integration
  Scenario: Saving a conversation-level evaluation sends the level, the statement and the end rule
    Given a conversation-level evaluation with an Also ends when condition
    When the member saves it
    Then the online evaluation is written with level conversation, the statement over conversations and the end rule

  @integration
  Scenario: A saved conversation-level evaluation opens with its level and end rule
    Given a saved conversation-level evaluation with a query and an end rule
    When the member opens its edit address
    Then the level settings show Conversation and its end rule
    And saving it again sends the same end rule

  @integration
  Scenario: A statement over traces at conversation level shows the server's refusal
    Given a saved conversation-level evaluation whose query reads FROM traces
    When the member opens its edit address
    Then the Query tab shows that a conversation-level online evaluation reads FROM conversations

  @integration
  Scenario: Test it previews recent conversations at conversation level
    When the member picks Conversation
    Then Test it previews the statement over conversations at conversation level
    And Run is not blocked by the level

  @integration
  Scenario: Test it says when traces carry no conversation id
    Given a project whose traces carry no conversation id
    When the member picks Conversation
    Then Test it says the traces have no conversation id and names the attribute to set
    But a query that leaves out every conversation still says no trace matches it

  @integration
  Scenario: A Test it row at conversation level reads its turns and last user message
    Given Test it lists a conversation whose transcript has 3 turns
    When the member picks Conversation
    Then the trace row says "3 turns" and shows the last user message as its input
    And the row opens the conversation
    And the transcript's markdown shows nowhere on it

  @integration
  Scenario: Test it judges a listed conversation that has not ended yet
    Given an evaluation whose conversations end after 45 quiet minutes
    And Test it lists a conversation whose last trace is a minute old
    When the member presses Test it
    Then that conversation is judged, since the test sends no end rule
    And its verdict shows on its row

  @integration
  Scenario: A judged Test it row keeps its conversation after a whole run
    Given Test it lists a conversation whose transcript has 3 turns
    When the member runs every listed row and the test answers
    Then the judged row still says "3 turns" and opens that conversation
    And the conversation is the one the run answered, even when the list has moved on to other traces
