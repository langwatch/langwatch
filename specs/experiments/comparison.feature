Feature: Comparison evaluator (pairwise or multi-candidate preference judging)
  # Issues: #5100 (pairwise), #5101 (n-way), unified here
  # Parent epic: #5099
  #
  # One evaluator that compares 2 or more prior columns and picks the best
  # per row, against an optional golden reference. Comparing two candidates
  # is not a different feature from comparing five, so there is exactly one
  # "Comparison" card, one config form, and one result column.
  #
  # Supersedes the earlier split into "Pairwise Compare" and "N-way Compare"
  # cards. Runs by the id langevals/select_best_compare, which handles N=2,
  # on the project's own model (ADR-291).
  #
  # The legacy langevals/pairwise_compare evaluator type is never offered when
  # creating something new. Execution for a row whose saved evaluator config still
  # carries the legacy type is transparently rerouted to select_best_compare,
  # with its two-slot config translated into the N-way shape first — so
  # existing experiments and monitors keep working, and the app only ever
  # talks to one judge.

  Background:
    Given an EvaluationsV3 experiment with target variants "variant_1", "variant_2", "variant_3"
    And a dataset with rows having "input" and "expected_output" fields
    And each target has run on all rows producing outputs and metadata

  Scenario: Comparison is offered as a single card
    When I open Add to Evaluation
    Then I see one "Comparison" card
    And I do not see a separate "Pairwise Compare" card
    And I do not see a separate "N-way Compare" card

  # A comparison is defined by which of THIS experiment's columns it compares.
  # Created anywhere else there is nothing to compare, so the only door into
  # it is the one that can show the columns.
  Scenario: Comparison is only created where its columns are visible
    When I open the evaluator catalog and choose "LLM as Judge"
    Then I do not see a "Comparison" card
    But adding a Comparison from Add to Evaluation opens the form with the variant picker

  # A comparison is a saved evaluator, so it gets the same list-then-create flow
  # as Prompt, Agent and Evaluator — the same list component, narrowed to
  # comparison evaluators.
  Scenario: Comparison offers the ones I already have
    Given I have already saved a comparison evaluator
    When I choose Comparison from Add to Evaluation
    Then I see it listed, alongside a "New Comparison" button

  Scenario: Selecting a saved comparison adds it as a column
    Given I am looking at the list of saved comparisons
    When I select one
    Then it is added as a Comparison column
    And its config form opens so I can pick the variants for this experiment

  # Variants are target ids belonging to THIS experiment, so a saved comparison
  # carries a judge and its settings, never the columns it compared elsewhere.
  Scenario: New Comparison starts blank
    Given a comparison already exists in this evaluation
    When I choose Comparison and click "New Comparison"
    Then the form opens with no variants selected
    And creating it adds a second Comparison column

  # Every other evaluator is edited by clicking its chip, but comparisons are
  # filtered out of the chip lists — they grade no single target.
  Scenario: The Comparison column header opens its config
    Given a Comparison column exists
    When I click the column's title
    Then its config form opens, with the current variants selected

  # The Comparison card collects the variants before Create, so by the time the
  # column is added there is nothing left to configure. Re-opening the config
  # form on top of it reads as the drawer refusing to close.
  Scenario: Creating a configured Comparison closes the drawer
    Given I have added a Comparison from Add to Evaluation
    And I have selected two variants
    When I create it
    Then the Comparison column is added
    And the drawer closes

  # Picking a comparison judge straight off the evaluator list skips the card,
  # so it arrives with no variants and cannot judge anything yet.
  Scenario: Creating an unconfigured Comparison opens its config form
    Given I pick a comparison evaluator with no variants selected
    When it is added as a column
    Then its config form opens so I can pick the variants

  Scenario: Compare two variants
    When I add a Comparison evaluator
    And I select targets "variant_1", "variant_2" as the variants to compare
    And I select dataset field "expected_output" as Golden
    Then the evaluator is saved with the comparison config
    And the comparison has 2 variants

  Scenario: Compare three variants
    When I add a Comparison evaluator
    And I select targets "variant_1", "variant_2", "variant_3" as the variants to compare
    And I select dataset field "expected_output" as Golden
    Then the evaluator is saved with the comparison config
    And the comparison has 3 variants

  Scenario: At least two variants must be selected
    When I add a Comparison evaluator
    And I select only one variant
    Then the evaluator cannot be saved until a second variant is selected

  @unit
  Scenario: Run produces one verdict per row from one judge call, or two that agree
    Given a Comparison evaluator is configured with three variants
    When I run the evaluator
    Then each row is judged twice, the second time with the candidate order reversed
    And with the second check switched off each row is judged once
    And each result has a label equal to the winning candidate's identifier or "tie"
    And each result has a reasoning string

  @unit
  Scenario: The check that answered is paid for when the other is tried again
    Given an online evaluation that judges each row twice
    When one check answers and the provider refuses the other for a moment
    Then the run is tried again later
    And what the answered check cost is recorded for this evaluation
    And another attempt's cost is recorded beside it

  @integration
  Scenario: A comparison over the API that failed halfway still records what it paid
    Given a comparison over the evaluate API that judges the row twice
    When one check answers and the other fails
    Then the caller reads an error with no verdict
    And what the answered check cost is recorded

  Scenario: The verdict names only the winner
    Given a Comparison evaluator is configured with three variants
    And a row has been evaluated with "variant_2" winning
    When I view the Comparison column for that row
    Then I see "variant_2" named as the winner
    And I do not see the losing variants listed alongside it

  # A verdict too long for its cell expands over the table behind a
  # full-viewport backdrop. An overlay that only closes on an outside click
  # leaves the reader stranded: the backdrop keeps swallowing pointer events,
  # so the toolbar above the table stops responding until they happen to click
  # the backdrop itself.
  @integration
  Scenario: Dismissing an expanded verdict
    Given a Comparison verdict too long to fit its cell
    When I click the cell to read all of it
    Then the verdict expands over the table
    And it tells me it closes on an outside click or on Escape
    When I press Escape
    Then the expanded verdict closes and the table is clickable again

  Scenario: Clicking the winner highlights its source column
    Given a Comparison verdict names "variant_2" as the winner
    When I click on the winner's name
    Then "variant_2"'s source column is highlighted and marked as having won
    And clicking the winner's name again clears the highlight

  @unit
  Scenario: Candidate order is shuffled deterministically per row
    Given a Comparison evaluator is configured with five variants
    When the same row is evaluated twice
    Then the candidate order presented to the judge is identical both times

  Scenario: A row with a missing candidate output is skipped
    Given a Comparison evaluator is configured with three variants
    And one variant produced no output for a row
    When that row is evaluated
    Then no verdict is produced for that row
    And the row reports which variant it was waiting on

  # The header names the overall outcome and nothing more — an exact count
  # ("variant_1 wins 14") is a number without a denominator, and dogfood found
  # it read as noise. The per-variant breakdown belongs on the results page,
  # where there is room to chart it.
  Scenario: Column header names the overall winner
    Given 30 rows have been evaluated where variant_1 wins 14, variant_2 wins 10, variant_3 wins 4, and 2 ties
    When I view the Comparison column header
    Then I see that "variant_1" wins
    And hovering it reveals the win tally broken down per variant, including ties

  Scenario: Column header reports a tie when no variant leads
    Given 4 rows have been evaluated where variant_1 wins 2 and variant_2 wins 2
    When I view the Comparison column header
    Then I see "Tied"

  Scenario: Results page charts the win rate per variant
    Given 30 rows have been evaluated where variant_1 wins 14, variant_2 wins 10, variant_3 wins 4, and 2 ties
    When I view the run on the results page
    Then the win-rate chart has one bar per variant plus a bar for ties
    And every variant's wins are counted, including the third

  Scenario: A variant that never wins still appears
    Given a Comparison evaluator ran with three variants and "variant_3" never won a row
    When I view the run on the results page
    Then "variant_3" is still shown, with zero wins

  # Dogfood, on a run of 4, 0 and 3 wins: the "3" showed above its bar and the
  # winner's "4" showed nowhere. The leading bar is as tall as the chart allows,
  # so its count was drawn past the top edge and cut off, leaving the one tally
  # the reader came for as the only one missing. The room for it is reserved as
  # a fixed strip of the chart rather than by stretching the axis, which would
  # give back less and less room as the counts climb.
  @integration
  Scenario: The leading candidate's win count stays legible
    Given 30 rows have been evaluated where variant_1 wins 14, variant_2 wins 10, variant_3 wins 4, and 2 ties
    When I view the win-rate chart on the results page
    Then I can read "14" above variant_1's bar
    And I can read it just as well on a run ten times longer

  # Customer feedback, 2026-07-08 call: reusing the same prompt as two
  # variants (e.g. re-testing gpt-4.1 vs gpt-5-mini) made them
  # indistinguishable in the scoreboard and per-row verdicts. What differs
  # between two same-name variants isn't always the model (could be
  # temperature, a prompt edit, anything) — so this doesn't guess a
  # differentiator, it just numbers them.
  Scenario: Same-name variants fall back to numbering
    Given two variants are both named "AI search system"
    When I view the Comparison column header or a row verdict
    Then the first is shown as "AI search system (1)"
    And the second is shown as "AI search system (2)"

  # Issue: #5378
  # Golden answer is opt-in, not mandatory — some datasets have no reference
  # answer, and picking a fake golden field (like "input") misframes the
  # judge prompt as golden-aware when it isn't. The choice lives in the
  # Golden field picker itself: it defaults to "None — judge on merits", or
  # pick a dataset column to compare candidates against it instead.
  Scenario: Judging candidates on their own merits is the default
    When I add a Comparison evaluator
    Then the comparison judges candidates on their own merits
    And a Golden field picker is shown, defaulted to "None — judge on merits"
    And the evaluator can be saved without a golden field selected

  Scenario: Choosing a golden field compares candidates against it
    Given a Comparison evaluator is configured with default settings
    When I choose a dataset column for the Golden field
    Then the comparison expects a golden answer
    And the judge compares each candidate against that golden answer

  @unit
  Scenario: Comparison judges candidates on their own merits without a golden answer
    Given the comparison is set to judge on merits, with no golden answer
    And the prompt has not been customized by the user
    When a row is evaluated
    Then the judge picks a winning candidate on quality alone, with no reference answer involved

  @unit
  Scenario: Comparison uses the golden answer when one is set
    Given the comparison compares against a golden answer
    And the prompt has not been customized by the user
    When a row is evaluated
    Then the judge picks a winning candidate based on how well it matches the golden answer

  # The config form decides whether a prompt is still a shipped default by
  # comparing it against its own copies of the four templates. If those
  # copies drift from the judge's, the form stops recognizing an untouched
  # prompt, silently turns off the adaptation above, and a golden-free
  # comparison ships a prompt framed around a reference answer that isn't
  # there. Nothing about that failure is visible, so the copies are pinned.
  @unit
  Scenario: The shipped judge prompts are identical wherever they are written down
    Then every default judge prompt the config form knows is byte-identical
      to the judge's own

  # The judge also adapts to whether the row itself carries task context: a
  # row that hands the judge a task is framed around it, while a row with no
  # task context is judged without it, so the judge is never handed an empty
  # instruction. This is decided per row at run time, independently of the
  # golden-answer choice above.
  @unit
  Scenario: Comparison evaluates rows with or without task context
    Given a Comparison evaluator whose prompt the user has not customized
    When a row provides task context
    Then the judge compares the candidates against that task and picks a winner
    When a row provides no task context
    Then the judge still compares the candidates and picks a winner

  Scenario: Structured outputs can be narrowed to a single field per variant
    Given "variant_1" produces a structured output with fields "answer" and "confidence"
    When I select "answer" as the output field to compare for "variant_1"
    Then only that field's value is presented to the judge as that candidate's output

  # Each variant chooses its own field. Two variants may name the same answer
  # differently — one calls it "answer", another "reply" — and only the user
  # knows they mean the same thing. Nothing forces the choice to be uniform.
  Scenario: Each variant chooses its output field independently
    Given "variant_1" and "variant_2" both produce structured outputs
    When I select "answer" for "variant_1"
    Then "variant_2"'s output field is unchanged

  # A plain prompt declares exactly one output field, so a picker there would
  # be a dropdown with one option.
  Scenario: No field picker when a variant has only one output field
    Given "variant_1" produces a single output field
    When I view its variant card
    Then no output field picker is shown
    And its whole output is presented to the judge

  Scenario: A structured output with no field selected still judges
    Given "variant_1" produces a structured output with fields "answer" and "confidence"
    And I have not chosen an output field for "variant_1"
    When I run the comparison
    Then the whole output is presented to the judge as text
    And the run does not fail

  # The variants used to reflow ragged: twelve of them landed as 4/4/3/1 and
  # the lone trailing card read as a mistake.
  Scenario: Variants are laid out in even rows
    When I pick 12 variants
    Then they are laid out 4 to a row
    When I pick 9 variants
    Then they are laid out 3 to a row
    When I pick 7 variants
    Then they are laid out 4 to a row, then 3

  # Back-compat. Experiments created before the merge stored a two-slot
  # `pairwise` config (variantA / variantB) and, on older runs, verdict
  # labels of "A" / "B" rather than the winning candidate's identifier.
  # These are read and normalized on load; they are never written again.
  Scenario: A saved pairwise experiment loads as a Comparison
    Given a saved experiment whose evaluator carries the legacy pairwise config
    When I open the experiment
    Then it renders as a single Comparison column with 2 variants
    And re-running it produces verdicts without error

  Scenario: Legacy slot labels still name a winner
    Given a saved experiment with a stored verdict whose label is "A"
    When I view the Comparison column for that row
    Then the first variant is named as the winner

  # #5528 postmortem: an earlier attempt changed the dispatched judge type in
  # one place (the orchestrator) while the payload shape was decided in
  # another, so a 2-slot payload could reach the N-way judge. The fix here is
  # to leave every upstream caller (the orchestrator, a monitor's scheduled
  # run) emitting the exact 2-slot shape it always has, and do BOTH the
  # reroute and the payload translation at ONE interception point — the
  # legacy evaluations route. Type and payload move together at a single
  # site, so they cannot drift apart again.
  @unit
  Scenario: Existing pairwise monitors keep running
    Given a monitor configured with the legacy "langevals/pairwise_compare" evaluator
    When the monitor runs
    Then it is dispatched to select_best_compare with the config translated to the N-way shape
    And it evaluates successfully
    And the result carries the winning candidate's identifier, not a slot letter
    And a cost or a duration nobody mapped does not stop it

  # A pairwise evaluator used a reference answer unless told not to, checked
  # twice unless "swap_and_confirm" was off, and scored 0 for the first
  # candidate and 1 for the second. Its settings and charts depend on that.
  @unit
  Scenario: A pairwise evaluator keeps its own defaults and its own score
    Given a saved "langevals/pairwise_compare" evaluator
    When it judges a row
    Then the reference answer is shown unless the evaluator switched it off
    And one check is made where "swap_and_confirm" is off, and two otherwise
    And it scores 0 for the first candidate, 1 for the second and 0.5 for a tie
    And two checks that disagree are a tie
    And the first candidate is shown first, unless "randomize_order" is on

  @unit
  Scenario: A pairwise call to the evaluate API reads the pairwise defaults
    Given a call to the evaluate API for "langevals/pairwise_compare"
    When the call names no reference setting
    Then the reference answer is shown to the judge
    And "swap_and_confirm" decides whether there is a second check
    And a prompt written for two slots is kept, with each candidate in its own place

  @unit
  Scenario: A prompt written for a pairwise evaluator still judges
    Given a pairwise evaluator whose prompt somebody changed
    When it judges a row
    Then the judge reads that prompt with both candidates in their places
    And a prompt that names no place for them is followed by the two candidates
    And the prompt nobody changed is replaced by the default one for a comparison

  @unit
  Scenario: A comparison is judged in the app under both of its ids
    Given a row for "langevals/select_best_compare" or "langevals/pairwise_compare"
    When the row is judged
    Then the evaluation module asks the project's own model
    And the langevals service is never asked

  @unit
  Scenario: A row's cost and duration can arrive as text
    Given a row whose cost and duration come from text columns
    When the comparison shows them to the judge
    Then a number written as text is read as that number
    And an empty text is no amount, and the row is still judged

  @unit
  Scenario: The model settings saved with a comparison reach its judge
    Given a comparison saved with a temperature, which can be 0, and a reasoning effort
    When it judges a row
    Then every judge call asks for both
    And the model provider sends the effort only to an OpenAI model that always reasons

  Scenario: A legacy pairwise experiment's structured-output field selection survives translation
    Given a saved pairwise experiment where "variantA" is narrowed to output field "answer"
    When a row is re-run
    Then the judge sees only the "answer" field for that variant, not its whole structured output

  # The judge is shown neutral labels so a candidate's name cannot sway it. The
  # labels are "Candidate_1", "Candidate_2" and "Candidate_3", so each one
  # in the judge's explanation can be replaced by the candidate it stands for.
  @unit
  Scenario: The judge sees neutral labels and the reader sees candidates
    Given a Comparison evaluator judges a row with three variants
    When the judge explains its pick as "Candidate_3 is more complete than Candidate_1"
    Then the judge was told to name candidates by their label, whatever the prompt says
    And it was never shown a candidate's own name
    And the reasoning I read names both variants in place of their labels
    And a label that is none of this row's is left as it is

  # An inconclusive row is the most expensive kind there is: both judge passes
  # were made and both were billed before they were found to disagree. The row
  # scores nothing, which is the point, but reporting it as free understates
  # exactly the rows a reader would want to know cost them the most. The money
  # travels whether the row was judged from the SDK or from the workbench.
  @integration
  Scenario: An inconclusive row still reports what it cost
    Given a row whose two judge passes disagreed
    When I read what the run spent
    Then that row reports the cost of both judge calls
    And it still reports no winner, no score and no verdict
    And a row that declined before calling the judge reports no cost at all

  # The two passes are shown the candidates in opposite orders, so slot A of
  # the second pass is a different variant from slot A of the first. Reading
  # one pass with the other's key would attribute the words to the wrong
  # variant, which is worse than leaving the letters in.
  @unit
  Scenario: Each judge pass is translated with the slot order it actually saw
    Given a row is checked twice, the second time with the candidate order reversed
    And the two passes pick different variants
    When I read why the row was inconclusive
    Then each pass's explanation names the variants that pass was shown
    And no words are attributed to the variant that held that slot in the other pass

  # The row a reader most wants explained was answered with a bare dash, and a
  # dash reads as missing data rather than as a finding: the first question
  # dogfooding drew was whether the results had failed to load. The account of
  # the disagreement was stored and paid for the whole time.
  @integration
  Scenario: A row the judge could not settle says so, and why
    Given a row whose two judge passes disagreed
    When I view that row on the results page
    Then the row says the judge reached no verdict
    And I can read the judge's account of the disagreement on that row
    And the row is not labelled a tie

  # An unsettled row is not evidence. Counting it as a tie would hand the
  # chart and the ranking a result nobody produced, which is the same mistake
  # the judge itself refuses to make when its two passes disagree.
  @unit
  Scenario: An unsettled row stays out of the win-rate chart and the ranking
    Given 10 rows were evaluated, 6 naming a winner and 4 left unsettled
    When I view the run on the results page
    Then the win-rate chart counts no ties from the unsettled rows
    And the ranking takes no evidence from them
    And the run still reports 4 rows without a verdict

  # Empty cells said the same thing as a row the judge never ran, so a
  # spreadsheet could not tell "no answer" from "an answer we would not trust".
  # The winner column names the outcome, and the reasoning column carries the
  # text rather than dropping it.
  @unit
  Scenario: An unsettled row exports its explanation
    Given a row whose two judge passes disagreed
    When I export the run to CSV
    Then that row's winner column reads "no_verdict"
    And its candidates column names the candidates that were judged
    And its reasoning column carries the judge's account of the disagreement
    And a row the judge never ran still exports three empty cells

  # Each pass writes prose with its own commas, semicolons and parentheses.
  # Joining two of them with more of the same nested to a depth no reader could
  # follow: a 900-character run-on where the one thing needed first, where one
  # pass's account ends and the other's begins, was the hardest thing to find.
  @unit
  Scenario: An unsettled row's account is readable, not a wall of text
    Given a row whose two judge passes disagreed
    When I read the judge's account of that row
    Then it opens by saying the row establishes no winner
    And each pass's pick and reasoning stand as their own block
    And the caveat that order or chance can change a close verdict comes last

  # Asking the judge for a winner is a request, not a guarantee: two of roughly
  # 200 live calls came back with nothing usable in them. Erroring the row
  # throws away both the money and the reason, when the honest report is that
  # the judge did not answer. An answer naming nobody is one of these, not a
  # win for whichever candidate happened to be listed first.
  @unit
  Scenario: A judge answer that names no winner is reported, not raised
    Given the judge answers without naming any candidate as the winner
    When the row is evaluated
    Then the row reports no verdict rather than an error
    And no candidate is recorded as having won it
    And it still reports the cost of the calls that were made
    And an answer that names a winner but gives no reason still counts as a verdict

  # A provider that refuses the key, the model or the request did not judge
  # anything, so the row says what failed instead of reporting no verdict.
  @unit
  Scenario: A judge call the provider refuses fails the row with its cause
    Given the judge's provider refuses the call
    When the row is evaluated
    Then the row reports an error that says what to do
    And a check that waits in a queue hands a passing failure back to be tried again
