Feature: The statement editor previews what an automation matches, before it is saved
  In the one-statement automation editor the member sees up to 5 traces the query matched in the
  last 7 days, with a short piece of input and output, the time and a link, and next to them the
  message the chosen channel would get. The query runs once as the member through the same
  LangWatchQL pass the online evaluation editor uses. It returns ids only: the browser reads the
  text through the traces list, so the list's visibility and redaction rules apply unchanged.
  Results of evaluations land on a trace, so an evaluations query lists the traces its results are
  on, conversations included (the last trace of each).

  Background:
    Given release_online_evaluations_editor is on for the project

  Rule: The server answers which recent traces the query matches, as the member

    @unit
    Scenario: A query on traces previews at most 5 matched traces
      Given a query on traces that matches 8 traces in the last 7 days
      When the member previews its matches
      Then 5 trace ids come back and the answer says there are more
      And the query ran as the member over the last 7 days and counted against the project's limit

    @unit
    Scenario: A query on evaluations previews the traces its results are on
      Given a query on evaluations whose results repeat a trace
      When the member previews its matches
      Then each trace comes back once, by its newest result
      And results of offline runs are left out, as when the automation runs

    @integration
    Scenario: The newest matches are listed first
      Given a query that matches more traces than the preview lists
      When the member previews its matches
      Then the newest of them come back, newest first, whatever their ids are

    @unit
    Scenario: A query matching nothing previews no traces
      Given a query that matches nothing in the last 7 days
      When the member previews its matches
      Then the answer is ready with no traces

    @unit
    Scenario: A query with no single matches says why there is nothing to list
      When the member previews a value alert, a query that does not select TraceId or a refused query
      Then the answer names which of the three it is and no query runs

    @unit
    Scenario: A preview that takes too long is refused
      Given a query that does not answer within the preview's deadline
      When the member previews its matches
      Then the preview is refused as a query that timed out

    @unit
    Scenario: A query that names the preview's own column says so
      Given a query that selects a column named lwql_row_time
      When the member previews its matches
      Then the preview is refused naming that column

    @unit
    Scenario: Previewing matches asks for both the automation and the trace permission
      Given a member who may see automations but not traces
      When the member previews a query's matches
      Then the preview is refused before any query runs

  Rule: An API key checks a query the same way

    POST /api/v1/triggers/check-query answers what a save would say of the query and the ids of the
    traces it recently matched, read as the key. It needs triggers:view and traces:view. Listing the
    traces also needs analytics:view, and evaluations:view for a query on evaluations.

    @unit
    Scenario: A key checks a query and reads the traces it matched
      Given a query on traces that matches 6 traces in the last 7 days
      When a key checks it
      Then the answer is valid with 5 trace ids and says there are more
      And the query ran as the key and counted against the project's limit

    @unit
    Scenario: A query a save would refuse is answered with its issues
      When a key checks a query that names another evaluation than the one it follows up on
      Then the answer is not valid and has the issue a save would give
      And no query runs

    @unit
    Scenario: A query about an evaluation that does not exist is not valid
      When a key checks a query that names an evaluation the project does not have
      Then the answer is not valid and says the evaluation does not exist
      And no query runs

    @unit
    Scenario: Another column named TraceId is not listed
      Given a query that selects captured text under the name TraceId
      When a key checks it
      Then no matches are listed, so the text is not returned as an id

    @unit
    Scenario: A query that gives TraceId another meaning is not listed
      Given a query that names captured text TraceId in a WITH or inside an expression
      When a key checks it
      Then no matches are listed, so the text is not returned as an id

    @unit
    Scenario: A TraceId written with its name is listed
      Given a query that selects any(TraceId) AS TraceId, or TraceId AS TraceId
      When a key checks it
      Then the traces it matched are listed, as for a query that selects TraceId

    @unit
    Scenario: A key that may not read what the query reads is told so
      Given a query on evaluations that a save accepts
      When a key without analytics:view or evaluations:view checks it
      Then the answer is valid, lists no traces and says the key lacks the permission
      And the CLI and the MCP tool name the permissions

    @unit
    Scenario: A value alert checked over a key lists no traces
      When a key checks a query that reads one value
      Then the answer is valid, its kind is ALERT and it says why no traces are listed

    @unit
    Scenario: A checked query is answered over REST
      When a key sends a query to POST /api/v1/triggers/check-query
      Then the answer has what it reads, the time looked at and the trace ids
      And an empty query is refused with 422

    @unit
    Scenario: The CLI checks an automation's query before it is saved
      When I run "langwatch trigger check-query --query <sql> --monitor-id <id>"
      Then I see the newest traces the query matched in the last 7 days
      And nothing is saved and no trigger fires

    @unit
    Scenario: The CLI fails the check of a query a save would refuse
      When I run "langwatch trigger check-query" with a query about another evaluation
      Then the command fails and shows the issue a save would give

  Rule: The editor shows the matched traces before saving

    @integration
    Scenario: The editor lists matched traces with their text, time and link
      Given a query that matches traces
      When the statement is confirmed
      Then the editor lists each trace with its time, a short input, a short output and a link that opens it in a new tab

    @integration
    Scenario: Text the member may not see stays hidden in the preview
      Given the member may not see captured input and output in the project
      When the editor lists the matched traces
      Then the input and output read as hidden, naming who can see them
      And the message says it carries text the member may not see

    @integration
    Scenario: A query matching nothing says so and shows an example message
      Given a query that matches nothing in the last 7 days
      When the statement is confirmed
      Then the editor says nothing matched in the last 7 days
      And the message is shown and marked as example data

    @integration
    Scenario: A failed preview says why and offers a retry
      Given the preview's query is refused or fails
      When the statement is confirmed
      Then the editor says why in plain words with a Try again button
      And the automation can still be saved

    @integration
    Scenario: A member without the trace permission is told so
      Given a member who may edit automations but not see traces
      When the statement is confirmed
      Then the editor says they need permission to see traces and runs no query

    @integration
    Scenario: A value alert shows only its message
      Given a value statement
      When the statement is confirmed
      Then the message shows an example alert with the rule's threshold
      And no matched traces are listed

  Rule: The message is shown as the chosen channel would get it

    @unit
    Scenario: A query automation delivers the message its preview showed
      Given an automation made in the query editor without a template of its own
      When a match is delivered by email, Slack or webhook
      Then the message is the one the preview and Send a test render for that match

    @unit @integration
    Scenario: The preview hides the text the sent message hides
      Given a project whose content setting hides trace input and output from messages
      When any member previews a query that matches traces
      Then the message shows what the sent one shows in place of the input and output

    @integration
    Scenario: The message preview uses the newest match
      Given an evaluations query whose newest result is on an older trace
      When the editor lists the matched traces
      Then that trace is listed first and a message per match is built from it

    @unit
    Scenario: Trace text in the default email reads as it was written
      Given a trace whose input holds a Markdown link, a heading and a list
      When the default email is rendered for it
      Then the input is shown character for character and adds no link

    @unit
    Scenario: An automation made from filters keeps the message it sends today
      Given an automation made from filters, or one the migration moved to a query
      When a match is delivered by email or an incoming Slack webhook
      Then it is sent in the layout it had before

    @integration
    Scenario: The message preview follows the chosen channel
      Given a query that matches traces
      When the member picks email, Slack or a webhook
      Then the preview shows the email, the Slack message or the webhook's body built from the matched traces
      And one message per match shows the first trace only, a grouped message shows them all
      And a message built from a real match carries no example data mark

    @integration
    Scenario: Adding to a dataset shows no message
      Given a query that matches traces
      When the member picks Add to dataset
      Then the matched traces are listed and no message is shown

    @unit
    Scenario: An email preview is built from the matches it is given
      When an email preview is asked with two matches
      Then the email carries the input and output of both and none of the example data

    @unit
    Scenario: No trace text stands in the address of an email preview
      Given an email preview built from real matches
      When the editor asks the server to draw it
      Then the matches travel in the request's body, never in its URL

    @unit
    Scenario: A message preview leaves no trace text in the audit log
      Given an email preview built from real matches
      When the server answers it
      Then the audit log holds no row for it, while a change to an automation still leaves one

    @unit
    Scenario: A message preview refused before it runs leaves no trace text either
      Given an email preview built from real matches
      When it is refused because the caller may not change automations, or its input is not valid
      Then the audit log keeps the refused call with its matches redacted

    # A Slack bot's message and a webhook's body carry no configured message, so neither shows one.
    @unit @integration
    Scenario: The preview shows the message configured on the automation
      Given an automation with a configured message and a query that matches traces
      When its message is previewed for email or an incoming Slack webhook
      Then the configured message stands after the matches, as in the delivery

    @unit @integration
    Scenario: The preview says when it shortens long text
      Given a matched trace whose output is longer than the preview draws
      When the message is a webhook's body or a template of the automation's own that holds that text
      Then a line under the message says long text is shortened here and the sent message can hold it all
      And no line shows for a template that leaves the text out or cuts it shorter itself
      And no line shows for the default email or Slack message, which shorten it themselves

    @unit
    Scenario: A value alert's test message is the alert, not an example trace
      Given a value statement with a threshold
      When the member sends a test
      Then the test is sent as an alert with that threshold and window

    @unit
    Scenario: A batch alert's example names the batch, not a rolling window
      Given an alert on the pass rate of an online evaluation's batches
      When the member previews its message or sends a test
      Then the message names the batch's metric, its threshold in percent and the latest batch
      And it speaks of no rolling window
