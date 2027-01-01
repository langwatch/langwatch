Feature: Online Evaluation Monitor CLI Commands
  As a developer using LangWatch from the terminal
  I want to manage online evaluation monitors via CLI commands
  So that I can configure evaluators to run on incoming traces without using the UI

  Background:
    Given I have a valid LANGWATCH_API_KEY configured

  Scenario: List monitors
    Given my project has monitors configured
    When I run "langwatch monitor list"
    Then I see a table of monitors with name, type, mode, status, and sample rate

  Scenario: List monitors when none exist
    Given my project has no monitors
    When I run "langwatch monitor list"
    Then I see a message indicating no monitors were found

  Scenario: Get monitor details by ID
    Given my project has a monitor named "Toxicity Check"
    When I run "langwatch monitor get <monitor-id>"
    Then I see monitor details including name, type, mode, sample rate, and level

  @unit
  Scenario: Get a monitor by display name
    Given my project has a monitor named "Toxicity Check" with slug "toxicity-check-x1y2z"
    When I run "langwatch monitor get 'toxicity check'"
    Then I see that monitor's details

  @unit
  Scenario: Get a monitor by a name nothing matches
    Given my project has no monitor with id, slug or name "ghost"
    When I run "langwatch monitor get ghost"
    Then I see an error that the monitor was not found
    And the error code is "monitor_not_found"

  @unit
  Scenario: Delete a monitor by display name is refused
    Given my project has a monitor named "Toxicity Check"
    When I run "langwatch monitor delete 'Toxicity Check'"
    Then I see an error that no monitor has that id
    And the error says to find its id with "langwatch monitor get <name>"

  @unit
  Scenario: Create without a query judges application traffic only
    Given my project can save a query on an online evaluation
    And the evaluator reads nothing the default query does not select
    When I run "langwatch monitor create 'Helpful' --evaluator-id evaluator_1"
    Then it is created at trace level with the default query, running on every match
    And its check type is read from the evaluator
    And the answer says it judges application traffic only

  @unit
  Scenario: Create without a query keeps working where the default cannot be used
    Given my project cannot save a query, or runs an older LangWatch, or the evaluator reads a name the default query does not select
    When I create a monitor at level trace or thread without a query
    Then it is created without a query, as before
    And the answer says it judges every trace, simulations and tests included, and why

  @unit
  Scenario: Create at conversation level with a query
    When I run "langwatch monitor create" with --level conversation, --query and --daily-cap
    Then it is created with that query, the cap and the default end rule
    And --quiet-minutes, --ends-when and --no-ended-attribute change the end rule

  @unit
  Scenario: Create a batch on a schedule
    When I run "langwatch monitor create" with --level batch, --schedule, --timezone and --window-days
    Then it is created with that schedule and the default batch query

  @unit
  Scenario: Create a batch without a schedule is refused
    When I run "langwatch monitor create" with --level batch and no --schedule
    Then nothing is created
    And the error names --schedule and shows one

  @unit
  Scenario: Create a conversation evaluation the default query does not fit is refused
    Given the evaluator reads a name the default conversation query does not select
    When I run "langwatch monitor create" with --level conversation and no query
    Then nothing is created
    And the error names what is missing and says to pass --query

  @unit
  Scenario: A malformed query flag fails before any network call
    When I pass an unknown level, --query with --query-file, a file that does not exist, a cap that is not an amount or --window-days without --schedule
    Then the command fails with validation_error naming the flag
    And no request is sent

  @unit
  Scenario: A failing server does not silently create without the default query
    Given reading the default query fails with a server error
    When I create a monitor without a query
    Then nothing is created

  @unit
  Scenario: Check a query that matches less than once a day
    When I check a query that matched three traces in seven days, with a model that has no price
    Then I see the count over the seven days, not a rate of zero a day
    And the cost is said to be unknown, with a reason only when the answer gives one

  @unit
  Scenario: Check a query on a project counted over one day
    When I check a query whose matches are counted over the last day only
    Then a count of less than one a day is given in the last day

  @unit
  Scenario: Check a query on a quiet project
    Given the project's traces a day are counted over the last day, and the matches over seven days
    When I check a query
    Then a project without traces that day is said to have none in the last day, not in seven days

  @unit
  Scenario: Check a query that costs less than a cent a day
    When I check a query whose cost comes to a fraction of a cent a day
    Then the cost is said to be under 0.01 USD a day, never 0.00

  @unit
  Scenario: Check a batch over conversations
    When I check a batch query that reads FROM conversations
    Then what it matched is counted as conversations, not traces

  @unit
  Scenario: Check a query on a platform that does not name what it counted
    Given my LangWatch does not say whether it counted traces or conversations
    When I check a query at any level
    Then I see how much it matched without a unit, since a guess could be wrong

  @unit
  Scenario: Check a query with an evaluator that calls no model
    When I check a query with an evaluator that runs code or the query alone
    Then no model calls are shown, and the cost still is

  @unit
  Scenario: Check a query before saving it
    When I run "langwatch monitor check-query" with a query and an evaluator
    Then I see the names it gives the evaluator and about how many traces a day it matched
    And I see the names the evaluator reads that the query does not select
    And the answer holds counts and issues only, no trace content
    And nothing is created

  @unit
  Scenario: Check the default query
    When I run "langwatch monitor check-query --level conversation" without a query
    Then the default query of that level is printed and checked

  @unit
  Scenario: Set the conditions a match must also meet
    When I run "langwatch monitor check-query", "create" or "update" with --only-when and a JSON list of conditions
    Then the check counts with them, and the create and the update save them
    And "langwatch monitor get" shows them in words, and --only-when none removes them
    And a value that is not such a list, or a condition at level batch, is refused before any request
    And an update that only sends conditions to a saved batch is refused, and saves nothing
    And a saved condition that cannot be read does not stop "langwatch monitor get"

  @unit
  Scenario: Create a monitor switched off
    When I run "langwatch monitor create" with --disabled
    Then it is saved switched off, and I see the command that starts it
    And an older LangWatch that starts it anyway is asked to switch it off, and I read that it ran
    And when that fails the error keeps the id, says it may be running and has the command to stop it

  @unit
  Scenario: List the templates
    When I run "langwatch monitor templates"
    Then I see each template's id, what it asks and whether it needs a span, and the project's tool spans
    And when the tool spans cannot be read I still see the templates, and that the spans are missing

  @unit
  Scenario: Turn a template on
    When I run "langwatch monitor apply-template" with an id and --span
    Then I see the ids of the monitor and the evaluator, and the command that switches it off
    And a template that needs a span and got none is refused by the platform's own error, with the flag to pass

  @unit
  Scenario: Check a query with a mistake
    When I check a query that does not parse
    Then the command fails with validation_error
    And the error says what is wrong and at which line and column

  @unit
  Scenario: Update the query of a monitor
    When I run "langwatch monitor update" with --query, --level and --daily-cap none
    Then only those fields change

  @unit
  Scenario: Moving to conversation level keeps a saved end rule
    Given a conversation monitor with a saved end rule
    When I run "langwatch monitor update" with --level conversation and --query
    Then the saved end rule is left alone
    And a monitor without one gets the default end rule

  @unit
  Scenario: Leaving a level clears what only it takes
    Given a monitor with a saved end rule or schedule
    When I run "langwatch monitor update" with a --level that takes neither
    Then the saved end rule and schedule are cleared in the same request

  @unit
  Scenario: Update one part of a schedule or an end rule
    Given a monitor with a saved schedule or end rule
    When I run "langwatch monitor update" with only --timezone or only --quiet-minutes
    Then the rest of the saved schedule or end rule is kept

  @unit
  Scenario: Update a monitor to run another evaluator
    When I run "langwatch monitor update" with --evaluator-id
    Then the check type of that evaluator is saved with it

  @unit
  Scenario: Update to an evaluator whose check type cannot be read is refused
    Given my LangWatch does not answer what an evaluator reads, or my key may not view it
    When I run "langwatch monitor update" with --evaluator-id
    Then nothing changes and the error says to pass --check-type
    And with --check-type that type is saved with the evaluator

  @unit
  Scenario: A new query on a conversation that never ends gets the default end rule
    Given a conversation monitor with no end rule and no idle timeout
    When I run "langwatch monitor update" with only --query
    Then the default end rule is saved with the query, so its conversations are judged
    And a saved end rule or idle timeout is left alone, and a trace monitor gets none

  @unit
  Scenario: A whole end rule needs no default
    Given a conversation monitor with no end rule
    When I run "langwatch monitor update" with --query, --no-ended-attribute, --ends-when and --quiet-minutes
    Then that end rule is saved, and the defaults are not read

  @unit
  Scenario: Updating the query with a key that may not view evaluations is refused
    Given an API key with evaluations:update and without evaluations:view
    When I run "langwatch monitor update" with --query
    Then nothing changes and the error names evaluations:view

  Scenario: Create a guardrail monitor
    When I run "langwatch monitor create 'Content Filter' --check-type ragas/toxicity --execution-mode AS_GUARDRAIL --sample 0.5"
    Then a new monitor is created as a guardrail with 50% sampling

  Scenario: Create a monitor linked to a saved evaluator
    Given my project has an evaluator with ID "eval_abc"
    When I run "langwatch monitor create 'Custom Eval' --check-type custom/my-eval --evaluator-id eval_abc"
    Then a new monitor is created linked to the evaluator

  Scenario: Update monitor to disable it
    Given my project has an enabled monitor
    When I run "langwatch monitor update <monitor-id> --enabled false"
    Then the monitor is disabled

  Scenario: Update monitor sampling rate
    Given my project has a monitor with 100% sampling
    When I run "langwatch monitor update <monitor-id> --sample 0.25"
    Then the monitor sampling rate is updated to 25%

  Scenario: Delete a monitor
    Given my project has a monitor
    When I run "langwatch monitor delete <monitor-id>"
    Then the monitor is deleted and I see confirmation

  Scenario: Output in JSON format
    Given my project has monitors configured
    When I run "langwatch monitor list --format json"
    Then I see the monitors as a JSON array

  @unit
  Scenario: Read what an online evaluation answered
    Given an online evaluation with failed results this week
    When I run "langwatch monitor results 'Request solved'"
    Then I see its pass rate, runs, cost, versions and most frequent errors over the last 7 days
    And the next command lists the failed results

  @unit
  Scenario: List the results that failed
    When I run "langwatch monitor results <id> --failed --days 30"
    Then only results that failed or ended with an error are asked for
    And each one names its trace, and the next command opens the first

  @unit
  Scenario: Read results with a key that hides content and cost
    Given an API key the project hides captured content and costs from
    When I run "langwatch monitor results <id>"
    Then I see the counts, that the cost is hidden and that reasons are left out

  @unit
  Scenario: A results flag out of range is refused before any request
    When I run "langwatch monitor results <id> --days 500"
    Then the command fails with validation_error and names the range
    And nothing is requested

  @unit
  Scenario: List monitors with their results
    When I run "langwatch monitor list --results"
    Then each monitor has its result, runs and cost over the last 7 days

  @unit
  Scenario: The listing's JSON says which results are hidden from the key
    Given an API key the project hides captured content and costs from
    When I run "langwatch monitor list --results --format json"
    Then each row's results say that the cost and the content are hidden

  @unit
  Scenario: Stored text cannot control the terminal
    Given a result whose label, explanation or error text holds terminal control characters
    When I run "langwatch monitor results <id>" with or without --latest
    Then the table shows the text with those characters replaced
    And the JSON answer keeps the text as it was stored

  @unit
  Scenario: List the batches of a batch evaluation
    When I run "langwatch monitor batches <id>"
    Then I see each period with its status and how many of its items were judged

  @unit
  Scenario: List the batches of an evaluation that has none
    Given an online evaluation at trace level
    When I run "langwatch monitor batches <id>"
    Then I see that its level has no batches

  @unit
  Scenario: List the batches with a key that hides content
    Given an API key the project hides captured content from
    When I run "langwatch monitor batches <id>"
    Then I see each batch without its error text, and that the text is hidden

  @unit
  Scenario: Read the topics of a topic evaluation
    When I run "langwatch monitor topics <id> --outcome <other id>"
    Then I see each topic's items, share and how many the other evaluation passed

  @unit
  Scenario: Preview the traces an online evaluation picks
    When I run "langwatch monitor preview <id>"
    Then I see the newest traces it picks with the variables its evaluator would read
    And the next command tests it, leaving the spending limit for me to choose

  @unit
  Scenario: A preview that lists its most traces says how to see others
    Given an online evaluation that picks more than 50 traces
    When I run "langwatch monitor preview <id> --limit 50"
    Then I am told to narrow the query or the period, not to raise the limit

  @unit
  Scenario: A preview whose conditions left out every match it checked says so
    Given conditions that none of the newest 200 matches meets, and older matches
    When I preview the online evaluation
    Then I see how many matches were checked, and not that the query matched nothing
    And the next command does not widen the period

  @unit
  Scenario: Preview a query that is not saved
    When I run "langwatch monitor preview --query <sql> --evaluator-id <id> --days 3"
    Then the traces that query picks are shown
    And the next command keeps the period, the limit and the evaluator, or asks for one
    And the next command carries the same flags

  @unit
  Scenario: Test an online evaluation before saving a change to it
    When I run "langwatch monitor test <id> --query <sql> --limit-usd 0.5"
    Then I see each trace with its verdict and cost, and the total beside the limit
    And nothing is saved

  @unit
  Scenario: A test without a spending limit is left to the platform to refuse
    When I run "langwatch monitor test <id>"
    Then the request has no limit, and the command fills none in

  @unit
  Scenario: A test whose cost cannot be read says so
    Given a workflow evaluator that answers no cost
    When I run "langwatch monitor test <id> --limit-usd 0.5"
    Then I see that the cost is unknown and that the limit cannot stop such calls

  @unit
  Scenario: A test whose last call was still running shows a lower bound
    Given a test whose request ended before one call answered
    When I read what it cost
    Then the total is shown as "at least", because that call's cost is recorded later

  @unit
  Scenario: A test that stopped at its limit says what was not judged
    When the judge calls of a test reach its limit
    Then I see that the skipped rows were not judged

  @unit
  Scenario: A test of a check that calls no model shows no cost
    Given a rule-based evaluator, whose answer has no limit
    When I run "langwatch monitor test <id>"
    Then each trace costs 0.00 USD, as the total does

  @unit
  Scenario: The next command after a test is one that can run
    When I test a query that is not saved, a topic evaluation or an evaluator that is not saved
    Then the next command creates the query's evaluation, reads the topics or is left out

  @unit
  Scenario: Nothing matched
    When a preview or a test finds no trace
    Then the next command previews the last 30 days
    And after 30 days or more it reads the saved evaluation, or the help of check-query

  @unit
  Scenario: No row came back from a paid run
    Given a topic evaluation tested on traces its query no longer matches
    When I run "langwatch monitor test <id> --trace-ids <ids> --limit-usd 1"
    Then I see what grouping the traces cost, and not that nothing was judged

  @unit
  Scenario: Text the project hides from the key is named in a test
    Given an API key that may not read captured content
    When I preview or test an online evaluation
    Then I see that the variables show no hidden text and that the judge did not read it
    And a test on a dataset says neither

  @unit
  Scenario: Conditions of a test
    When I preview or test with "--only-when"
    Then the conditions are sent, and the next command keeps them
    And they are refused at batch level and with a dataset

  @unit
  Scenario: An id with control characters is cleaned before it is shown
    When a test answers an id with a terminal control sequence
    Then the table and the next command show it without the sequence

  @unit
  Scenario: A flag of a test that cannot be right is refused before any request
    When I run "langwatch monitor test <id> --limit-usd 0"
    Then the command fails with validation_error and names the flag
    And nothing is requested

  @unit
  Scenario: A test sets each verdict beside the stored one
    When I run "langwatch monitor test <id> --days 14 --limit-usd 0.5"
    Then I see each verdict beside the stored one, and how many match
    And the next command opens the first trace that differs

  @unit
  Scenario: A test whose stored results could not be read shows the verdicts alone
    Given an answer of a test that compares nothing
    When I read it
    Then I see each verdict, and no stored result or agreement

  @unit
  Scenario: A paid test that failed on the server is not simply retried
    Given a paid test that failed with a server error after it was sent
    When I read the suggestions
    Then I am told that it may have run and that running it again is a new paid run
    And I am not told to retry the command

  @unit
  Scenario: Test a judge on a dataset
    When I run "langwatch monitor test --evaluator-id <id> --dataset answers --column input=question --expected verdict"
    Then I see each row's verdict beside its expected answer, and how many match

  @unit
  Scenario: Trace flags and dataset flags are not mixed
    When I run "langwatch monitor test <id> --dataset answers --days 7"
    Then the command fails with validation_error and names the flag to leave out
    And nothing is requested

  @unit
  Scenario: An outcome that judged none of the items is refused
    When I run "langwatch monitor topics <id> --outcome <an id that judged none of them>"
    Then the command is refused and names the evaluations that can be used

  @unit
  Scenario: No topics in the period suggests a longer one, once
    Given a topic evaluation with no topics in the period
    When I run "langwatch monitor topics <id>" for fewer than 30 days, then for 30 days or more
    Then the first answer suggests 30 days and the second suggests reading the evaluation

  @unit
  Scenario: The evaluator commands' examples name models that still answer
    When I run "langwatch evaluator create --help" or "langwatch evaluator update --help"
    Then the example settings name no model its provider has shut down or is about to
