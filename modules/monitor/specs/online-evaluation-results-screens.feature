Feature: The online evaluations list and an evaluation's Results tab
  As someone running online evaluations
  I want each evaluation's last week in the list and its results over any window on its own page
  So that I see which evaluation fails, what it costs, and whether a new version changed its result

  While release_online_evaluations_editor is on for the project, the online
  evaluations list shows each evaluation's engine, level, last seven days,
  runs, cost a day and status, read from
  evaluations.listOnlineEvaluationSummaries, and a click anywhere on an
  evaluation's row opens its details page with the Results tab, read from
  evaluations.getOnlineEvaluationResults. Off, the list stays as it was and the
  details page says the results are not on for the project.
  The reads are specified in modules/evaluation/specs/online-evaluation-results.feature.

  Background:
    Given a project with the online evaluations editor on
    And a viewer who may view the project's evaluations

  Rule: The list shows each evaluation's last seven days

    @integration
    Scenario: Each row shows the engine, level, last seven days, runs, cost a day and status
      Given a pass or fail evaluation on traces that ran 120 times this week, 18 of them failing, at 0.42 US dollars a day
      When the viewer opens the online evaluations list
      Then its row reads "LLM judge", "Trace", "85% pass", "$0.42" and a status switch that is on
      And "18 of 120 failed" sits under "85% pass" in the "Last 7 days" column, beside a line of each day's pass rate
      And the level reads with its icon

    @integration
    Scenario: The engine shows as a coloured chip with its icon
      Given an LLM judge evaluation and a topic clustering evaluation
      When the viewer opens the online evaluations list
      Then each engine reads as a chip with that engine's icon, the same icon the editor's engine picker shows

    @integration
    Scenario: The list leads to a new evaluation from the templates and to the guardrail drawer
      When the viewer opens the online evaluations list
      Then the header offers "New online evaluation" as the orange main button, which opens the templates
      And "Set up guardrail", which opens the guardrail drawer with the code to add, not the templates
      And it offers no "More evaluation types"
      And the list starts with the table, without an explanation line above it

    @integration
    Scenario: An evaluation paused automatically says so under its switch
      Given an evaluation the platform paused because its judge failed
      When the viewer opens the online evaluations list
      Then its status reads "Paused" under the switch, with "Paused automatically" and the reason on hover

    # An evaluation set up by a former teammate keeps judging, and spending, unnoticed.
    @integration
    Scenario: Each row names who created the evaluation, when, and when it last ran
      Given an evaluation Ana created at 23:30 UTC on 3 December 2026 that last judged a trace 2 hours ago
      And the project's time zone is Europe/Amsterdam
      When the viewer opens the online evaluations list
      Then its "Last ran" column reads "2 hours ago" on one line
      And its "Created" column reads "4 Dec 2026", the day in the project's zone, over "Ana"

    @integration
    Scenario: An evaluation without a recorded creator still says when it was created
      Given an evaluation created on 3 December 2026 before creators were recorded, with no run this week
      When the viewer opens the online evaluations list
      Then its "Last ran" column reads "Not this week" and its "Created" column reads "3 Dec 2026"

    @integration @regression
    Scenario: Each row names the model its evaluator calls beside the cost a day
      Given an LLM judge evaluation whose evaluator calls "openai/gpt-6-luna"
      When the viewer opens the online evaluations list
      Then its row reads "gpt-6-luna" with the OpenAI logo in a pill under the engine, the pill the trace explorer shows
      And an evaluation whose evaluator calls no model names none

    @integration
    Scenario: A LangWatch model reads by its product name with the LangWatch logo
      Given a decision model evaluation whose evaluator calls "langwatch/instant-evals"
      When the viewer opens the online evaluations list
      Then its row reads "LangWatch Instant (preview)" in full, with the LangWatch logo, in a pill under the engine

    @integration
    Scenario: A model we no longer offer reads as no longer offered
      Given a decision model evaluation whose evaluator calls a decision model we stopped offering
      When the viewer opens the online evaluations list
      Then its row reads "Model no longer offered", with no logo
      And neither the row nor its tooltip shows the model's id or its vendor

    @integration
    Scenario: A scored evaluation shows its mean score and a category evaluation its leading label
      Given an evaluation that only scored, with a mean of 0.72
      And an evaluation that only answered labels, "billing" on 60% of runs
      When the viewer opens the online evaluations list
      Then the first reads "Mean score 0.72"
      And the second reads "billing 60%" over how many it judged, beside a strip split into each label's share

    @integration
    Scenario: A topic clustering evaluation reads as its topics
      Given a topic clustering evaluation that grouped this week's conversations into "Scenario Threads" (51%) and "Conversation Metadata" (49%)
      When the viewer opens the online evaluations list
      Then its row reads "2 topics" over "largest Scenario Threads (51%)", beside a strip split into each topic's share
      And it never reads a bare "Scenario Threads 51%"

    @unit
    Scenario: Topics past the ones named still count as more topics
      Given a topic clustering week whose smaller topics are grouped together
      When its week is read
      Then it reads "Over 5 topics" and names the largest

    @unit
    Scenario: What fits no topic is not counted as a topic
      Given a topic clustering week with "Billing" and "Other", which holds what fits no topic
      When its week is read
      Then it reads "1 topic", largest Billing, as its Results tab counts it

    @integration
    Scenario: An evaluation without runs this week waits for traces
      Given an evaluation created this week that has not run
      When the viewer opens the online evaluations list
      Then its last seven days read "Waiting for traces" and "0 judged", without a graph
      And its cost a day reads "None"

    @integration
    Scenario: An older evaluation without runs this week says it had no results
      Given an evaluation that is on, was created last month and has not run this week
      When the viewer opens the online evaluations list
      Then its last seven days read "No results in the last 7 days"

    @integration
    Scenario: An evaluation whose traces stopped coming says since when
      Given an evaluation that is on and last ran 3 days ago
      When the viewer opens the online evaluations list
      Then the day of its last run reads under its week as "No results since"
      And its Results tab says the same, whatever window is shown and when it only skipped traces
      And it goes by its last run of the last year, never by the window a viewer or a link picked
      But an evaluation that ran 2 hours ago, is paused or runs on a schedule says nothing

    @integration
    Scenario: When it last ran goes by the clock while the page stays open
      Given a page that opened before its results arrived, and that stays open
      When an evaluation ran while they loaded, and later runs no more
      Then "Last ran" counts from the current time, and never says a run is still to come
      And a run ahead of the viewer's clock reads "now"
      And once a later read brings no run for two days, the list says since when

    @integration
    Scenario: An evaluation that is not running says so instead of waiting for traces
      Given an evaluation a person turned off and one the platform paused, neither with results this week
      When the viewer opens the online evaluations list
      Then the first reads "Off" over "no results in the last 7 days"
      And the second reads "Paused" over "no results in the last 7 days"
      And neither reads "Waiting for traces"

    @integration
    Scenario: An evaluation that skipped everything reads the same in the list and on its page
      Given a conversation-level evaluation that skipped all 12 conversations this week
      When the viewer opens the online evaluations list
      Then its last seven days read "All 12 conversations skipped"
      And its Results tab reads "All 12 conversations skipped" too

    @integration
    Scenario: An evaluation that judged nothing because traces arrived too late says so
      Given an evaluation that has not run this week
      And 120 traces of the project arrived more than 3 days after they ran
      When the viewer opens the online evaluations list
      Then its last seven days read "120 traces in this project arrived more than 3 days after they ran, so they weren't judged on arrival"
      And an evaluation with no late traces still reads "Waiting for traces"

    @integration
    Scenario: The Results tab says how many traces arrived too late to be judged
      Given 120 traces of the project arrived more than 3 days after they ran within the window
      When the viewer opens an evaluation's Results tab
      Then it reads "120 traces in this project arrived more than 3 days after they ran, so they weren't judged on arrival"
      And it says so whether or not the evaluation judged anything in the window
      And nothing is said when no trace arrived too late

    @integration
    Scenario: An evaluation whose runs all errored says so instead of waiting for traces
      Given an evaluation whose 8 runs this week all errored before judging
      When the viewer opens the online evaluations list
      Then its last seven days read "8 traces failed with an error"
      And the row warns that it is not judging

    @integration
    Scenario: An evaluation that started failing this week warns beside its pass rate
      Given an evaluation that passed 40 of 40 traces this week and then failed with an error on 8
      When the viewer opens the online evaluations list
      Then its row reads "8 traces failed with an error" beside the pass rate

    @integration
    Scenario: An evaluation whose runs were all skipped says why instead of waiting for traces
      Given a conversation-level evaluation whose 12 runs this week were all skipped as nothing to judge
      When the viewer opens the online evaluations list
      Then its last seven days read "All 12 conversations skipped" over "nothing to judge", without a graph

    @unit
    Scenario: A PII check skipped for its price names no settings path
      Given a PII check skipped because no admin accepted the price, whose stored text holds the path of the settings page
      When the viewer reads why it was skipped, on a page that has a button for the price
      Then it says an organization admin has to accept the price, without the path

    @unit
    Scenario: A skip reads by the code it was stored with, whatever its text says
      Given a skip stored with the code "nothing_to_judge" and a sentence that does not name it
      When the viewer reads it in the list, among the reasons and among the latest results
      Then each reads "nothing to judge"
      And a skip whose stored code has no plain words reads by its text

    @unit
    Scenario: A skip for a missing field names the field
      Given an evaluation whose 8 runs this week were all skipped because the traces have no expected output
      When the viewer opens the online evaluations list
      Then its last seven days read, in one line, "All 8 traces skipped: no expected output"

    @unit
    Scenario: A skip reason stored as a sentence reads as stored
      Given an evaluation whose 3 runs this week were all skipped with "The trace had no output to judge."
      When the viewer opens the online evaluations list
      Then its last seven days read, in one line, "All 3 traces skipped: The trace had no output to judge"

    @unit
    Scenario: A skip for a spent cap or budget names the cap or the budget
      Given an evaluation whose 3 runs this week were all skipped because the budget "Company AI" is spent
      When the viewer opens the online evaluations list
      Then its last seven days read "All 3 traces skipped: the budget \"Company AI\" is spent"

    @unit
    Scenario: A skip code the list does not know reads as skipped without a reason
      Given an evaluation whose 3 runs this week were all skipped for a code with no plain words
      When the viewer opens the online evaluations list
      Then its last seven days read "All 3 traces skipped"

    @unit
    Scenario: Counts name conversations for a conversation-level evaluation
      Given a conversation-level evaluation whose one run errored
      When its week is read
      Then it reads "1 conversation failed with an error"

    @integration
    Scenario: A batch over conversations counts conversations in the list too
      Given a batch evaluation that judges conversations and skipped all 12 this week
      When the viewer opens the online evaluations list
      Then its last seven days read "All 12 conversations skipped", as its Results tab does

    @integration
    Scenario: A label with a comma stays whole in the list
      Given an evaluation whose leading label this week is "late, but refunded"
      When the viewer opens the online evaluations list
      Then the whole label and its share are on the first line, over how many it judged

    @unit
    Scenario: Traces judged without a verdict are not read as skipped or waiting
      Given an evaluation that judged traces this week without a verdict, a score or a label
      And that skipped others
      When its week is read
      Then it reads "No verdict or score", not skipped or waiting for traces

    @integration
    Scenario: Traces judged without a verdict read the same on the Results tab
      Given an evaluation that judged traces this week without a verdict, a score or a label
      When the viewer opens its Results tab
      Then the headline reads "No verdict or score"

    @integration
    Scenario: A stopped evaluation reads as stopped until tomorrow
      Given an evaluation its daily cap or a budget stopped, that runs again at midnight
      When the viewer opens the online evaluations list
      Then its row reads "Stopped until tomorrow"
      And once that time has passed it no longer does, also on a page left open

    @integration
    Scenario: A guardrail never reads as capped
      Given a guardrail whose row carries a cap that has not passed
      When the viewer opens the online evaluations list
      Then its row shows no cap, because no cap or budget stops a guardrail

    @integration
    Scenario: A built-in check that follows fixed rules shows Code as its engine
      Given an online evaluation running "langevals/competitor_blocklist"
      When the viewer opens the online evaluations list
      Then its engine reads "Code", not a model

    @integration
    Scenario: A deterministic evaluation reads as matches, at no cost
      Given a deterministic evaluation where a match fails, which matched 42 of 2,140 traces this week at no cost
      When the viewer opens the online evaluations list
      Then its row reads "Exact checks", "42 matched of 2,140" and "$0.00"

    @unit
    Scenario: Matches are counted from the Matched label, whatever each version counted as a fail
      Given a deterministic evaluation where a match passes, which matched 42 of 2,140 traces this week
      When its week is read
      Then it reads "42 matched of 2,140", the runs labelled "Matched", with a green bar

    @unit
    Scenario: A window mixing a judge version and a deterministic one reads as a pass rate
      Given an evaluation that ran as an LLM judge, then as a query result, within the window
      When its window, or the judge version's row, is read
      Then it reads as a pass rate, not as matches

    @integration
    Scenario: A viewer without cost access sees cost as hidden, not as zero
      Given a viewer who may view evaluations but not cost
      When the viewer opens the online evaluations list
      Then the cost a day reads "Hidden"
      And it never reads "$0.00"

    @integration
    Scenario: Cost that was never recorded reads as not recorded
      Given an evaluation whose runs recorded no cost and a viewer who may view cost
      When the viewer opens the online evaluations list
      Then the cost a day reads "Not recorded"

    @integration
    Scenario: The status switch pauses and resumes an evaluation
      Given an active evaluation
      When the viewer turns its status switch off
      Then the evaluation is asked to pause

    @integration
    Scenario: Edit in the list opens the evaluation in the editor
      When the viewer picks Edit in an evaluation's actions in the list
      Then the evaluation's editor page opens, not the drawer

    @integration
    Scenario: A click on an evaluation opens its details page
      When the viewer clicks an evaluation's name, or anywhere else on its row, its model included, in the list
      Then its details page opens on the Results tab
      And a click on the row's status switch or its actions menu does not open it

    @integration @regression
    Scenario: The list opens with the evaluation just saved
      Given the list was already read, and is not on screen
      When the viewer saves an evaluation in the editor
      Then the list is read again before it opens, so the new evaluation is in it
      And a read that fails does not fail the save

    @unit
    Scenario: A list read that never answers does not hold a finished save
      Given the evaluation is saved and the connection drops while the list is read
      When five seconds pass
      Then the save is confirmed and the list opens

    @integration
    Scenario: The list stays as it was while the editor is off
      Given a project without the online evaluations editor
      When the viewer opens the online evaluations list
      Then the list shows the performance column it showed before
      And the header still offers "Set up guardrail"
      And the seven-day summaries are not read

    @integration
    Scenario: The list shows placeholders while the seven-day results load
      Given the seven-day results have not arrived yet
      When the viewer opens the list
      Then each row shows placeholders for the week, runs and cost
      And no row reads as waiting for traces or zero runs

    @integration
    Scenario: The list explains a summaries read that failed
      Given the seven-day summaries cannot be read
      When the viewer opens the online evaluations list
      Then every evaluation still shows as a row
      And its last seven days read "Results unavailable"
      And Last ran reads "Unavailable", not that it did not run this week

    @integration
    Scenario: The list offers a retry when the seven-day results cannot be read
      Given the seven-day summaries cannot be read
      When the viewer opens the online evaluations list
      Then the list says it couldn't load the last 7 days and offers Try again
      And Try again reads the summaries again

    @integration
    Scenario: A failed refresh keeps the results already shown
      Given the list already shows the seven-day results
      When a refresh of them fails
      Then each row keeps its results
      And the list says it couldn't refresh the last 7 days and offers Try again

    @integration
    Scenario: A status change on the list shows on the details page
      Given an active evaluation
      When the viewer pauses it from the list
      Then that evaluation's details read and the list show it as paused

    @integration
    Scenario: A failed status change says so and keeps the switch as it was
      Given an active evaluation
      When the viewer pauses it from the list or its details page and the change fails
      Then the viewer is told the status couldn't be changed
      And the switch still shows it as active

  Rule: The Results tab shows one evaluation over the window the viewer picks

    @integration
    Scenario: The details page has one header row with the name, engine, level, status and Edit
      When a member who may manage evaluations opens an active evaluation's details page
      Then one header row reads the "Online evaluations" back link, an icon and the evaluation's name, once on the page
      And its engine chip and level chip sit beside the name
      And "Active" as a green badge with the status switch, then Edit, sit at the right
      And there are no tabs and no second title above the results

    @integration
    Scenario: A viewer who may not manage evaluations sees no Edit
      Given a viewer who may view evaluations but not manage them
      When the viewer opens an evaluation's details page
      Then the header offers no Edit and the status switch is off limits

    @integration
    Scenario: The pass rate reads as one bar per window, green when it held and orange when it dropped
      Given an evaluation whose pass rate per hour read 100%, 80% and 95%
      When the viewer opens its Results tab
      Then the chart draws one bar per hour, each as tall as its pass rate
      And the 100% and 95% bars are green and the 80% bar is orange
      And the chart says a click on a bar opens those traces

    @integration
    Scenario: A window where everything failed still draws a bar
      Given an hour whose pass rate read 0% and an hour that judged nothing
      When the viewer opens its Results tab
      Then the 0% hour draws a sliver of a bar that opens its traces
      And the hour that judged nothing draws no bar

    @integration
    Scenario: Scores below zero keep their order in the chart
      Given an evaluation whose mean scores per hour read -1, -10 and -4
      When the viewer opens its Results tab
      Then the -1 bar is the tallest and the -10 bar the shortest
      And the chart says its bars start at -10

    @integration
    Scenario: Versions that started in the same window share its mark
      Given version 8 and version 9 both started in the same hour
      When the viewer opens its Results tab
      Then that hour's bar is marked "v8, v9"

    @integration
    Scenario: A click on a bar opens the traces of that window
      Given a window charted by hour
      When the viewer clicks the second bar
      Then the trace explorer opens on "evaluator:<id>" over exactly that hour

    @integration
    Scenario: The Results tab lists the latest results with their verdicts
      Given an evaluation whose newest results are a fail with details "No read back before booking", then a pass
      When the viewer opens its Results tab
      Then a Latest results list reads each one titled by its trace's name and duration, with its details under it and when it ran beside the title
      And the fail reads as a red "Fail" badge and the pass as a green "Pass" badge
      And a click on a result opens its trace

    @integration
    Scenario: A latest result reads as its trace's name and duration, or as when it ran
      Given latest results on a trace named "Reschedule" that took 192 seconds, a trace named "Lookup" with no duration, and a trace with no name
      When the viewer opens its Results tab
      Then they read "Reschedule, 3 min 12 s", "Lookup" and the time the third ran
      And each row shows when it ran beside the title and on hover

    @unit
    Scenario: A duration reads in the largest units that fit
      Then 840 milliseconds reads "840 ms", 4,200 reads "4.2 s", 42,000 reads "42 s"
      And 192,000 reads "3 min 12 s", 180,000 reads "3 min" and 3,900,000 reads "1 h 5 min"

    @integration
    Scenario: A category, scored or skipped result reads as its label, score or reason
      Given latest results that are labelled "billing", scored 0.82, and skipped as nothing_to_judge
      When the viewer opens its Results tab
      Then they read "billing", "0.82" and "Skipped" with "Nothing to judge" under it

    @integration
    Scenario: A window where everything was skipped lists the skipped results
      Given a window where 4 traces were skipped and nothing was judged
      When the viewer opens its Results tab
      Then it says all 4 traces were skipped, with the latest results under it
      And a window where nothing ran says so once, without a latest results list

    @integration
    Scenario: A latest read that lists nothing says so, and one that failed offers a retry
      Given a window with results whose traces were all removed
      Then the Latest results list says nothing was judged in this window
      And when the latest results cannot be read the list says so and offers a retry, the rest of the tab still shown

    @integration
    Scenario: The Results tab opens on the last seven days
      When the viewer opens an evaluation's details page
      Then its results are read for the seven days up to now, in the viewer's time zone
      And the header shows its name, engine, level and status

    @integration
    Scenario: A link that names a window, as an alert's does, opens the results over it
      Given a link to the details page with startDate and endDate one hour apart, as an alert writes it
      When the viewer opens it
      Then the results are read for that hour, not the last seven days
      And no preset window is picked, and the page says the window comes from the link
      And a link without both dates opens on the last seven days
      And a link whose window is longer than 400 days, or starts before 1970, opens on the last seven days
      And moving to a link with another window reads that window

    @integration
    Scenario: Picking another window reads that window
      Given the viewer is on the Results tab
      When the viewer picks "30 days"
      Then the results are read for the thirty days up to now

    @integration
    Scenario: A pass or fail evaluation charts its pass rate and marks where a new version started
      Given an evaluation that ran on version 7 and then on version 8
      When the viewer opens its Results tab
      Then the pass rate, runs and cost show above the chart
      And the chart marks the bar where version 8 started
      And under "By evaluator version" each version has its own row with when it ran, its result and its cost
      And no column there repeats how many were judged

    @integration
    Scenario: A scored evaluation shows how its scores spread
      Given an evaluation that scored from 0 to 1
      When the viewer opens its Results tab
      Then the score spread shows each bin's count

    @integration
    Scenario: A pass or fail evaluation shows no score spread
      Given a pass or fail evaluation whose runs also carry a 0 or 1 score
      When the viewer opens its Results tab
      Then no score spread shows

    @integration
    Scenario: A window that mixes a score version and a pass or fail version shows the spread
      Given an evaluation whose version 1 scored and whose version 2 answers pass or fail
      When the viewer opens its Results tab over a window holding both
      Then the score spread shows

    @integration
    Scenario: A category evaluation shows each label's share in one neutral colour
      Given an evaluation that answered labels
      When the viewer opens its Results tab
      Then each label shows its share, most common first
      And no label is coloured as a failure

    @integration
    Scenario: A deterministic evaluation leads with its matches
      Given a deterministic evaluation where a match fails, which matched 17 of 850 traces in the window
      When the viewer opens its Results tab
      Then the headline reads "Matched", "17" and "of 850 traces, 2%"
      And the pass rate its chart draws reads "Pass rate", "98%" and "17 of 850 failed" beside it
      And the cost reads "$0.00"

    @unit
    Scenario: The Results tab counts what was judged and names what failed or was skipped
      Given a window where 2 traces failed with an error and 1 was skipped
      When its judged count is read
      Then the hint reads "2 traces failed with an error, 1 trace skipped"

    @integration
    Scenario: The Results tab lists why traces failed or were skipped
      Given a window where 3 traces failed with "The judge model refused the request." and 1 trace was skipped with "The trace had no output to judge."
      When the viewer opens its Results tab
      Then "Why some traces were not judged" shows one row per reason, the most frequent first
      And the first row reads "Error", "The judge model refused the request." and "3 traces"
      And the second row reads "Skipped", "The trace had no output to judge." and "1 trace"
      And each row draws its share of the window's traces as a bar

    @integration @regression
    Scenario: A skip the judge stored by its code reads in plain words
      Given a window where 2 conversations were skipped with "Instant Evals skipped this evaluation: nothing_to_judge"
      When the viewer opens its Results tab
      Then the skipped row reads "Nothing to judge"
      And no row shows "nothing_to_judge"

    @unit
    Scenario: A PII check skipped at the monthly maximum says so
      Given a PII check skipped with the code "pii_monthly_maximum_reached"
      When a member reads why it was skipped
      Then it reads "The monthly maximum for PII checks is reached", and never as a pass

    @unit
    Scenario: A PII check skipped without the plan says so in short
      Given PII checks skipped because the plan lacks them, or because we cannot charge for them yet
      When a member reads in the list why they were skipped
      Then it reads "your plan doesn't include PII detection", or that the plan can't be charged yet

    @unit
    Scenario: A PII check skipped with no PII model says so
      Given a PII check skipped with the code "pii_model_not_configured"
      When a member reads why it was skipped
      Then it reads "The PII model is not set up on this server"

    @unit @regression
    Scenario: A skip code we do not know reads as it was stored
      Given a conversation skipped with a code that has no plain words, such as "constructor"
      When the viewer opens its Results tab
      Then the skipped row reads the stored text unchanged

    @integration @regression
    Scenario: A category or topic evaluation reads each version as its split
      Given a topic clustering evaluation whose version grouped conversations into "Refund requests" (40%), "Billing" (40%) and "Other" (20%)
      When the viewer opens its Results tab
      Then its version row in "By evaluator version" reads "2 topics, largest Refund requests (40%)" over a bar split into every share, "Other" included
      And it never reads a bare "Refund requests 40%"

    @integration
    Scenario: A long reason is cut to one line and shows in full on hover
      Given a window where traces failed with an error text longer than the row
      When the viewer opens its Results tab
      Then the row shows the text on one line and the whole text on hover

    @integration
    Scenario: The results come before why some traces were not judged
      Given a window where traces were judged, others failed with an error and others were skipped
      When the viewer opens its Results tab
      Then the counts come first, then the chart, then the results by version
      And "Why some traces were not judged" comes last

    @integration
    Scenario: The reasons show the five most frequent and keep the rest behind a button
      Given a window with 7 different reasons why traces were not judged
      When the viewer opens its Results tab
      Then the 5 most frequent reasons show
      And "Show 2 more" shows the other 2

    @integration
    Scenario: The judged count leads down to why some traces were not judged
      Given a window where 2 traces failed with an error and 1 was skipped
      When the viewer picks "2 traces failed with an error, 1 trace skipped" under the judged count
      Then the page scrolls to "Why some traces were not judged"

    @integration
    Scenario: Each reason opens the traces behind it
      Given a window where traces failed with an error and others were skipped
      When the viewer picks "View traces" on an error reason
      Then the trace explorer opens on "(evaluator:<id> AND evaluatorVerdict:error)"
      And the link on a skip reason opens "(evaluator:<id> AND evaluatorVerdict:skipped)"

    @integration
    Scenario: The Results tab opens the traces it judged, and only the failed ones
      Given a window where 2 of 10 judged traces failed
      When the viewer opens its Results tab
      Then "View failed traces" opens the trace explorer on "(evaluator:<id> AND evaluatorVerdict:fail)" over the window
      And "View traces" opens it on "evaluator:<id>"
      And a window where nothing failed offers no failed link

    @unit
    Scenario: A conversation or batch evaluation's links reach back to the traces it judged
      Given the explorer bounds traces and results by the same window
      Then a trace evaluation's links open exactly the window
      And a conversation evaluation's reach back over its quiet period and one more hour
      And a batch evaluation's reach back over the span its batches read
      And a link that reaches back still counts only the results run inside the window

    @integration
    Scenario: A conversation-level evaluation names conversations in its failure reasons
      Given a conversation-level evaluation where 2 conversations failed with one error
      When the viewer opens its Results tab
      Then the reason reads "2 conversations"

    @integration
    Scenario: The Results tab shows why when every trace in the window was skipped
      Given a window where nothing was judged and 4 traces were skipped for one reason
      When the viewer opens its Results tab
      Then it reads "All 4 traces skipped" and lists the skip reason with "4 traces"

    @integration
    Scenario: Results without failure reasons show no reasons list
      Given a results read without failure reasons, as the previous release answers
      When the viewer opens its Results tab
      Then no reasons list is shown
      And the judged count's note does not lead anywhere

    @integration
    Scenario: A window where nothing failed or was skipped shows no reasons
      Given a window where every trace was judged
      When the viewer opens its Results tab
      Then no reasons list and no empty card is shown

    @integration
    Scenario: A window without runs says so
      Given an evaluation that did not run in the window
      When the viewer opens its Results tab
      Then it reads "Nothing judged in this window"

    @integration
    Scenario: A viewer without cost access sees the Results tab's cost as hidden
      Given a viewer who may view evaluations but not cost
      When the viewer opens the Results tab
      Then the cost reads "Hidden" in the totals and in every version row

    @integration
    Scenario: The details page says the results are off while the editor is off
      Given a project without the online evaluations editor
      When the viewer opens an evaluation's details page
      Then it reads "Results are not on for this project"
      And no results are read

    @integration
    Scenario: The details page offers a retry when the evaluation cannot be read
      Given an evaluation whose read failed with a server error
      When the viewer opens its details page
      Then the page says it couldn't load the evaluation and offers Try again
      And Try again reads it again

    @integration
    Scenario: The Results tab offers a retry when its read failed
      Given a results read that failed with a server error
      When the viewer opens the details page
      Then the Results tab says it couldn't load the results and offers Try again
      And Try again reads the window again

    @integration
    Scenario: A version whose first day only errored is marked at its first result
      Given version 8 whose first day had only errors and results from the next day
      And version 7 still had results on that first day
      When the viewer opens the Results tab
      Then v8 is marked on the first day it has a result

    @integration
    Scenario: A status change on the details page shows on the list
      Given an active evaluation
      When the viewer pauses it on its details page
      Then the list and the details read show it as paused without reading it again

    @integration
    Scenario: Edit waits until it knows where an experiment-backed evaluation is edited
      Given an evaluation published from an experiment that is still being looked up
      When the viewer opens its details page
      Then Edit is off and opens neither the drawer nor the workbench

    @integration
    Scenario: A viewer without experiment access is told why an experiment-backed evaluation cannot be edited
      Given an evaluation published from an experiment's legacy workbench
      And a viewer who may manage evaluations but not view experiments
      When the viewer opens its details page
      Then the page says editing it needs access to its experiment
      And no Edit is offered

    @integration
    Scenario: A failed experiment lookup keeps Edit off and offers a retry
      Given an evaluation published from an experiment whose lookup failed
      When the viewer opens its details page
      Then Edit is off
      And the page says it couldn't check where the evaluation is edited and offers Try again

    @integration
    Scenario: Resuming an automatically paused evaluation clears the automatic pause
      Given an evaluation that was paused automatically
      When the viewer resumes it from the list
      Then it reads as active with no automatic pause left

    @integration
    Scenario: A long name on the details page is cut beside the engine and level
      Given an evaluation whose name is longer than the header
      When the viewer opens its details page
      Then the name is cut with "..." on the line of the link back, the engine and the level
      And the status and Edit stay beside it

    @unit
    Scenario: The repeated hour when clocks go back reads as two points
      Given hourly results on the night the clocks go back in Amsterdam
      When the hours are labelled
      Then each repeated hour names its offset
      And every other hour reads as before

    @integration
    Scenario: Edit on the details page opens the evaluation in the editor
      Given an evaluation that was not published from an experiment and that the editor writes in full
      When the viewer clicks Edit on its details page
      Then the evaluation's editor page opens, not the drawer

    @integration
    Scenario: Edit on the details page opens an evaluation set up before the editor there too
      Given an evaluation without a query
      When the viewer clicks Edit on its details page
      Then its editor page opens, not the drawer

    @integration
    Scenario: A legacy experiment-backed evaluation is edited in its workbench
      Given an evaluation published from an experiment's legacy workbench
      When the viewer clicks Edit on its details page
      Then the experiment's workbench opens instead of the drawer

    @integration
    Scenario: The details page says when the evaluation does not exist
      Given an evaluation id the project does not have
      When the viewer opens its details page
      Then it reads "Online evaluation not found" with a link back to the list
