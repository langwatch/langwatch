Feature: Instant Evals inside the Trace Explorer

  As someone searching traces
  I want a sentence that needs a judgement of each trace to become an eval chip in the search bar
  So that the traces the judge matched show in the same table, with the same counts, as any other filter

  The shape:
  - A sentence Enter routes to a judgement is handed to the Explorer as a question, the unit
    judged, the explicit terms typed beside it and the phrase search to fall back to.
  - The run starts under a cost rule: an estimate first, then a start when the estimate is under
    half a dollar, and a confirm dialog otherwise.
  - Progress is visible on the table, matches appear as pages finish, and every refusal is a
    closable popover that keeps the eval chip in the bar, never an error state. Only Skip searches
    the words another way, routed again with the eval option left out.

  # The run service is the Instant Eval module's own. What is here is the search bar's half:
  # the handover, how a chip is spelled and keyed, the four procedures the Explorer drives a
  # run through, and the popover a refusal opens.

  Background:
    Given a project with traces in the window
    And the Instant Evals flag is on for the project
    And a classifier is configured

  Rule: A run starts under the cost rule

    @integration
    Scenario: A new search supersedes a pending Instant Eval
      Given an estimate for one sentence is still in flight
      When the reader submits anything else, a filter, a phrase or a question for the assistant
      Then the pending estimate is abandoned before the new search runs
      And it cannot come back, start a run and put its chip over what is now on screen
      And the dialog and the refusal popover close with it

    @integration
    Scenario: A routed run's confirm dialog says the cost is the most it can be
      Given an estimate for a routed run, whose price is its cost ceiling
      When the confirm dialog opens
      Then it reads "Cost, at most" beside the price, rounded up to the cent as the CLI does
      And an estimate that is not a routed run's still reads "Estimated cost"

    @integration
    Scenario: A run starts held to the maximum the dialog showed
      Given an estimate for a routed run, whose price is a maximum
      When the run starts, from the dialog or on its own under the cost line
      Then the start carries that maximum, so the run is never charged more
      And a start after an estimate of a typical price carries none

    @integration
    Scenario: A chip typed by hand starts its run on Enter
      Given the reader types `status:error AND eval:"the user is annoyed"` and no run has answered that chip
      When Enter is pressed
      Then the chip is applied so the reader sees what they typed
      And the run is estimated and started on the question as written, with the other terms as its filter
      And no model rewrites the question on the way, since the reader wrote it
      And a chip spelled `eval.conversation:` keeps judging conversations, whatever the lens shows
      And a chip typed under NOT keeps its NOT, so the run lists the rows it judged and did not pass
      And a chip under an OR is rebuilt beside the other terms, as its run judges only those
      And a chip a NOT reaches across other terms or an OR is refused instead, as no rebuild keeps what was typed
      And the same question under another target is another chip, kept in the filter of the run that starts
      And a chip a run already answered is applied with no call at all
      And a refusal leaves the typed chip where it is rather than replacing it with a phrase search
      And "Judge these results" under an empty table starts the same run the same way

    @integration
    Scenario: A NOT the run of a typed chip cannot answer is refused
      Given the reader types `NOT eval.trace:"the user is annoyed" OR status:error` or `NOT (eval:"the user is annoyed" AND status:error)`
      And the chip is spelled with a target, was submitted on this page, has a run registered under its key, or is judged by a sibling chip in the same submit
      When Enter is pressed
      Then a warning says a NOT on an eval chip must sit beside the other terms with AND
      And nothing is searched and no run is estimated or started, whether Instant Evals are on or off
      And the same holds when a run is already registered under the chip's key
      And the reads send no run for such a chip, so a loaded link shows its rows as not judged
      And a chip the compiler recognises (a forcing spelling or a registered run) compiles to no rows, so counts and facets list no row the table hides
      And the empty table says the NOT must be rewritten beside the other terms, with no action to judge it
      And a sibling chip with the same question that no NOT reaches keeps its run
      But a bare chip never submitted here, like `NOT eval:my_evaluator OR status:error`, is searched as an evaluator name

    @unit
    Scenario: A space belongs to the question being typed
      Given the reader has typed `eval:annoyed` with no quotes
      When they press space
      Then the value is quoted and the caret stays inside the quotes, so the next words join the question
      And picking `eval` from the field list opens the quotes for them in the same way
      And a space inside a value already quoted is typed as a space
      And a space after an ordinary field's value still ends the term
      And while the caret is inside the quotes no field list opens on a word of the question
      And Arrow Right, End or a click leaves the quotes, Enter searches from inside them, and a quote typed against the closing quote steps over it rather than opening a second pair

    @unit
    Scenario: The bar names the step between Enter and the progress bar
      Given a sentence the router answered as an Instant Eval
      When the estimate is being made, and then the run is being started
      Then the search bar reads "Estimating the Instant Eval" and then "Starting the Instant Eval"
      And while the router decides it reads "Searching"

  Rule: A run is keyed to the scope it judged

    @unit
    Scenario: The same question over the same scope shares one key
      Given a question, a target, the other chips of the query and an absolute window
      When the run key is computed twice
      Then the two keys are equal

    @unit
    Scenario: A change of range, target or other chips invalidates the key
      Given a run key for a question over a scope
      When the range, the target or one of the other chips changes
      Then the key is a different key

    @unit
    Scenario: A rolling preset does not re-run every tick
      Given a run key computed under the "Last 7 days" preset
      When the preset's bounds roll forward
      Then the key is the same key

    @unit
    Scenario: A chip forcing a unit is spelled by that unit's field
      Given a question whose target is not what the lens judges
      When the chip is spelled
      Then it carries the forcing field, quoted, and the bare field otherwise

    @integration
    Scenario: A registered run is sent with every read the Explorer makes
      Given a chip `eval:"the user is annoyed"` and a run registered under its key
      When the list, the facets and the new count are read
      Then each read carries evalRuns with the question, the target and the run id

    @unit
    Scenario: An eval chip is green, whatever its target
      Given the search bar holds `eval:"the user is annoyed"`, `eval.trace:"a"`, `eval.conversation:"b"` and `eval.llm:"c"`
      When the chips are drawn
      Then each is drawn as an eval chip, apart from the blue filter chips

    @unit
    Scenario: An eval question still being typed is green from its opening quote
      Given the reader is typing `eval:"the assistant refused to help"` one character at a time
      When the chips are drawn after each character from the opening quote on
      Then each time one eval chip covers the field, the quote and the whole question so far

    @integration
    Scenario: The editor draws an eval question still being typed as one eval chip
      Given the search bar editor holds `eval:"the assistant refused to` with the quote not closed
      When the chips are drawn
      Then the editor shows one eval chip holding the whole text

    @integration
    Scenario: An eval chip sweeps while its run is under way
      Given an eval chip in the search bar
      When its run is being estimated, started, queued, planned or judged
      Then a band of light sweeps across the chip from left to right
      And once the run has finished, stopped or failed the chip rests

    @integration
    Scenario: A chip with no registered run is pending
      Given a chip `eval:"the user is annoyed"` and no run under its key
      When the chips are resolved
      Then the chip is reported as pending and no evalRuns entry is sent for it

    @unit
    Scenario: An empty table after a run with no matches says what was judged and what it cost
      Given an eval chip whose run finished, judged 1,840 rows and matched none
      When the table has no rows
      Then it reads "The Instant Eval found no matches", with the rows judged and the cost
      And rows the judge skipped or failed are not counted as judged
      And a charge under a cent reads "less than 0.01 USD", never zero
      And a run that cost nothing says nothing was charged so far, as a late answer may still be
      And a chip under NOT is not blamed, as it keeps the rows it matched none of
      And a run still judging, or one that failed, speaks first

    @unit @integration
    Scenario: An empty table after a run that skipped every row says it judged nothing
      Given an eval chip whose run finished with every row skipped, so none got a verdict
      When the table has no rows
      Then it reads "The Instant Eval judged nothing", never "Nothing matches these filters"
      And it says the judge gave no verdict for any row and links to Model Providers
      And it offers Retry

    @integration
    Scenario: A pending chip under NOT is not judged yet
      Given a chip `NOT eval:"the user is annoyed"` and no run under its key
      And the chip is spelled with a target, or was submitted on this page
      When the table and the counts read the results
      Then the table shows "These results are not judged yet" rather than every row as a non-match
      And the counts read zero, with no progress of another chip's run, as no row was judged
      And the sidebar facets show no counts and no trace is counted as new, as neither read is sent
      And a chip submitted here stays so for its project after the time range changes
      But a bare chip never submitted here, like `NOT eval:my_evaluator`, keeps its evaluator-name rows
      And so does one whose refused judgement the reader skipped, declined, closed or replaced with a later Enter, or one submitted in another project
      But a skip, decline or close keeps a mark made before that submit, so a chip run earlier stays pending
      And a chip whose run a link restored stays pending after the time range changes, as a submitted one does
      And a failed read shows its error, not the not-judged state

  Rule: tRPC wraps the run service for the Explorer

    @unit
    Scenario: The Explorer's request becomes the shorthand
      Given a target, the other chips as the filter, an exact window and a question
      When the request is turned into the run service's input
      Then it is a shorthand with the window as ISO instants and one boolean question
      And the run's counters are answered in the Explorer's own shape

    @unit
    Scenario: A window outside the calendar range is refused as a validation error
      Given a request whose window bound is past what a date can represent
      When the request is validated
      Then it is refused as invalid input rather than raising while the instants are written

    @unit
    Scenario: A run judges the rows the Explorer shows
      Given the other chips name no origin
      When the request is turned into the run service's input
      Then the filter leaves out the Langy origin, as the table does
      And an eval chip of the query is not part of what the run judges
      And a request whose chips name an origin is left as asked

    @unit
    Scenario: Switching Instant Eval on is audited against the organization
      Given an organization manager on a project
      When they switch Instant Eval on through instantEval.enable
      Then the audit row names the project's organization as its scope and its target

  Rule: Instant Eval serves the Explorer's procedures under its own namespace

    # Round 36 D4: the namespace moves with its owner; traces.instantEval.* is no longer served.

    @unit
    Scenario: The Explorer's procedures are served under instantEval
      When the instant-eval tRPC contract is read
      Then it declares estimate, start, cancel, get, access, freeAllowance, enable and classifySearch under instantEval
      And trace's tRPC contracts declare no instantEval procedure

    @unit
    Scenario: Spending on a run asks analytics:manage
      Given a member without analytics:manage on the project
      When they ask instantEval.estimate, instantEval.start or instantEval.cancel
      Then each is refused as forbidden before the run service is asked

    @unit
    Scenario: Reading a run asks analytics:view
      Given a member without analytics:view on the project
      When they ask instantEval.get or instantEval.access
      Then each is refused as forbidden before the run service is asked

    @unit
    Scenario: The opt-in switch asks organization:manage through the project
      Given a member of the project without organization:manage on its organization
      When they ask instantEval.enable
      Then it is refused as forbidden and nothing is switched or audited

  Rule: An eval chip filters by a run's verdicts

    @unit
    Scenario: An eval chip with a registered run compiles to a verdict subquery
      Given a query with an eval chip and the run registered for it
      When the filter is compiled
      Then it keeps the traces whose latest verdict for that run passed
      And the run and the window its judgements were written in are bound as parameters

    @unit
    Scenario: A conversation chip keeps every trace of a matched conversation
      Given a chip whose run judged conversations
      When the filter is compiled
      Then it compares the conversation id rather than the trace id

    @unit
    Scenario: A negated eval chip keeps the traces the judge did not match
      Given a query negating an eval chip with a registered run
      When the filter is compiled
      Then it keeps the rows whose latest verdict for the run is a judged "no", and no row that passed
      And a row the run never judged, past the cap, after a stop or newer than the run, is left out
      And a threads run's row is a conversation, so a conversation judged "no" keeps every turn, a later one too, as a matched one does

    @unit
    Scenario: A target modifier only resolves a run of that target
      Given a chip forcing a unit and a run of another unit
      When the filter is compiled
      Then it matches no rows

    @unit
    Scenario: An eval chip with no registered run matches nothing
      Given a chip forcing a unit and no run registered for it
      When the filter is compiled
      Then it matches no rows, so the table is empty while the run starts
      And under NOT it still matches no rows, never every row

    @unit
    Scenario: A bare eval chip with no registered run keeps its older meaning
      Given a bare eval chip and no run registered for it
      When the filter is compiled
      Then it reads the value as an evaluator name, as it did before Instant Evals

    @unit
    Scenario: The run id rides in the URL fragment
      Given a fragment carrying `run=<key>:<runId>` twice
      When the fragment is parsed
      Then both runs are read back keyed by their key
      And building the fragment from that state writes the same two entries

    # A lens brings its own filter back, and a fragment naming only a lens
    # carries no query and therefore no run keys. Dropping the runs there left
    # an identical query offering "Judge these results", and taking it would
    # have started a second run over rows the first one had already judged.
    @integration
    Scenario: A lens round trip keeps the run behind a restored chip
      Given a lens whose filter carries an eval chip and a run held for its key
      When the fragment names only that lens
      Then the restored chip keeps its run, because the question, the target, the other chips and the window all still match its key
      And a run held under any other key is not carried, so a changed scope is judged again

    @unit
    Scenario: Every explorer read checks the runs its chips claim
      Given a table, sessions, facets or new-count read naming a run for its chip
      When the read compiles its filter
      Then the claimed run is checked against the project and dated before the compiler binds it
      And a run the project does not own leaves its chip pending, selecting no rows

    @unit
    Scenario: A claimed run is dated from the run table instant-eval shares with trace
      Given instant-eval recorded a run for the project, accepted at 10:00 and finished at 11:00
      When an Explorer read checks the chip that claims it
      Then trace reads the run from instant-eval's run table, shared with it for reading, without calling instant-eval
      And the window opens an hour before acceptance and closes an hour after the finish, for the writers' clock skew
      And the resolved run keeps the chip's own question and target

    @unit
    Scenario: A claimed run still judging is dated up to the read
      Given a claimed run instant-eval has not finished
      When an Explorer read checks the claim
      Then the window closes an hour after the read

    @unit
    Scenario: A claimed run another project recorded is not dated
      Given a chip claiming a run instant-eval recorded for another project
      When an Explorer read checks the claim
      Then no window is answered for it, so the chip stays pending

    @unit
    Scenario: The eval field cannot be evaluated in memory
      Given a trigger evaluating a saved query with a forcing eval chip
      When the field is evaluated against a trace in memory
      Then it answers unsupported, so the query fails closed

    @unit
    Scenario: The eval field is in the query reference and the autocomplete
      When the search field registry is read
      Then eval and its three target spellings are published under the eval group

  Rule: Progress is visible while a run judges

    @integration
    Scenario: A determinate bar reads the run's counters
      Given a run with total 10,000, progress 3,200 and 412 matched
      When the progress bar renders
      Then it reads "Judging 3,200 / 10,000 · 412 matched" with a Stop button
      And the bar is at 32 percent

    @integration
    Scenario: Matches appear as pages finish
      Given a run whose progress moves from 1,000 to 2,000
      When the poll reports the new progress
      Then the list and the facets are refetched
      And while the run judges the list is read again at most every 2 seconds and the facets at most every 8
      And a read still in flight is left to finish instead of being started again
      And when the run ends both are read once more, so the settled numbers are final

    @integration
    Scenario: The header count reads the run's counters during a run
      Given a run with total 10,000, progress 3,200 and 412 matched
      When the explorer counts are read
      Then the summary reads "412 matched so far · 3,200 of 10,000 judged"
      And after the run finishes the summary is the plain count

    @integration
    Scenario: Stop cancels the run and keeps the chip as partial
      Given a running run
      When Stop is pressed
      Then cancel is called with the run id
      And the chip stays, marked partial, with a tooltip naming judged versus total
      And the partial chip shows the question in quotes, as the running chip does

    @integration
    Scenario: A stopped run is read until its numbers hold still
      Given a running run that was asked to stop
      Then the bar stays and says it is stopping, with Stop disabled
      When the run's status turns cancelled
      Then the run is read again, because the page it held lands its verdicts last
      And the header, the pagination and the sidebar keep reading the run's counters
      When a second read answers the same counters
      Then the list and the facets are read one last time
      And only after they answer do the bar leave, the chip read partial and the counts read the list's total

    # The end of a run reaches the page as a read hint, and the hint can land before the run's
    # own row says it ended. The run has no later event to hint again, so the page asks.
    @integration
    Scenario: A run waiting on its end is read again until it says it ended
      Given a run that has judged every row, or one the reader asked to stop, that still reads as judging
      When no hint brings a read that says it ended
      Then the run is read again 1, 2 and 4 seconds later, then every 8 seconds, for at most two minutes
      And as soon as a read says it ended, the bar settles as it does after any other end

    @unit
    Scenario: Only a run waiting on its end is read on a timer
      Given a run still judging with rows left and no stop asked
      Then it is never read on a timer, only when a hint arrives
      And a run that ended, or one waited on for two minutes, is not read on a timer either

    @unit
    Scenario: A run that ended long before the page opened is settled at once
      Given a run that finished more than fifteen seconds ago
      When the page reads it for the first time
      Then it is settled without a second read, and no bar is shown

  Rule: A run that fails says so, with a way to try again

    @integration
    Scenario: A run that fails on the server shows the failure instead of judging
      Given a run behind the query's eval chip that LangWatch could not reach
      When its status turns failed with nothing charged
      Then the bar is replaced by "Instant Evals could not reach LangWatch. Nothing was charged so far."
      And it offers Retry
      And neither the bar nor the empty table says the run is still judging

    @integration
    Scenario: A failed run over an empty table says why once
      Given a run behind the query's eval chip that stopped before it finished
      And the table has no rows
      Then the bar over the table says why, with Retry
      And the empty table reads "No judged results to show" without repeating the reason
      And Retry is offered once

    @integration
    Scenario: A failed chip keeps its bar when a later chip has settled
      Given two eval chips, where the earlier run failed and the later run settled
      When the table shows its results
      Then the failure and Retry for the earlier chip are shown

    @unit
    Scenario Outline: A failed run says why, as far as the server knows
      Given a run that failed with "<code>" and charged <charged>
      When the failure is worded
      Then it reads "<message>"

      Examples:
        | code                                    | charged | message                                                                                                                                      |
        | connect_unreachable                     | 0       | Instant Evals could not reach LangWatch. Nothing was charged so far.                                                                         |
        | hosted_service_unavailable              | 0       | Instant Evals could not reach LangWatch. Nothing was charged so far.                                                                         |
        | connect_license_revoked                 | 0       | This license is no longer active, so Instant Evals are off. Nothing was charged so far.                                                      |
        | instant_eval_classifier_unavailable     | 0       | The judge did not answer. Nothing was charged so far.                                                                                        |
        | instant_eval_stalled                    | 0.02    | This Instant Eval stopped before it finished. This run has cost 0.02 USD so far.                                                             |
        | instant_eval_decision_model_key_invalid | 0       | Your model provider refused the key for this Instant Evals model. Check it in Settings, Model Providers. Nothing was charged so far.         |
        | instant_eval_decision_model_not_found   | 0       | Your model provider could not find the model set for Instant Evals. Check its name in Settings, Model Providers. Nothing was charged so far. |
        | instant_eval_classifier_unavailable     | 0.004   | The judge did not answer. This run has cost less than 0.01 USD so far.                                                                       |

    @integration
    Scenario: Retry starts the same eval again
      Given a failed run behind the query's eval chip
      When Retry is pressed
      Then the chip's failed run is forgotten
      And the query is submitted again, so the same question is estimated and started as on Enter

    @unit
    Scenario: A failed run read after a reload still shows the failure
      Given a run that failed more than fifteen seconds before the page opened
      When the page reads it for the first time
      Then its phase is failed, not settled
      And the empty table says the run failed rather than "Nothing matches these filters"

    @integration
    Scenario: An ended run is read once more without a timer
      Given a run whose status turns finished, failed or cancelled
      When its first ended answer is stored
      Then the run is read once more, straight away
      And when that read answers the same counters the run settles

  # ---------------------------------------------------------------------------
  # Refusals
  # ---------------------------------------------------------------------------

  Rule: A refusal is a popover, never an error state

    @integration
    Scenario: A spent free budget opens the budget popover and keeps the eval chip
      Given the organization has spent its free Instant Evals budget
      When the Explorer receives an Instant Eval payload
      Then a closable popover anchored under the search bar says what an Instant Eval does, in two sentences
      And the eval chip for the question stays in the bar above it, with no phrase search applied
      And it offers an Upgrade link, without the spend or budget figures
      And closing it leaves the chip where it is

    @integration
    Scenario: A missing classifier opens the model popover and keeps the eval chip
      Given the deployment has no classifier, or the server refuses the run as not enabled for a released project
      When the Explorer receives an Instant Eval payload
      Then a closable popover says Instant Evals can't run right now and offers to contact us
      And the eval chip for the question stays in the bar, with no phrase search applied
      And it does not send the reader to the model settings, which cannot fix this
      And the copy never says the words are searched in the meantime

    @integration
    Scenario: Skip routes the words again with the eval option left out
      Given a refusal popover is open over an eval chip the router chose for a sentence
      When the reader presses "Skip"
      Then the popover closes
      And the sentence and the terms typed beside it are routed again with Instant Evals unavailable
      And the router's answer is applied: a filter, a phrase or a question for the assistant, never an eval chip

    # Instant Evals off for the organization: the popover offers the switch, the
    # project's own decision model, or a word with us, depending on the plan. All are
    # specified in modules/instant-eval/specs/instant-eval-opt-in.feature ("Instant
    # Evals off for a self-serve organization open the enable popover", "Instant Evals
    # off for an enterprise organization ask for a decision model of its own", "Instant
    # Evals off for an enterprise organization open the contact-us popover"). Either way no estimate
    # is requested, the typed query stays in the bar, and a chip typed alongside
    # other words is refused the same way, before any request.

    @integration
    Scenario: A flag read still in flight lets the submit reach the estimate
      Given the flag read has not answered yet
      When the user submits an eval chip
      Then the estimate is requested
      And no popover opens before the estimate responds
      And a server refusal of not_enabled then opens the model popover, never the contact-us one

    @integration
    Scenario: Any other refusal falls back to the phrase search
      Given the estimate fails for a reason the registry names
      When the Explorer receives an Instant Eval payload
      Then the phrase search is applied
      And the refusal's copy is shown from the presentation registry

  # ---------------------------------------------------------------------------
  # Routing a sentence: instant-eval classifies, trace routes
  # ---------------------------------------------------------------------------

  Rule: The browser asks Instant Eval to classify before trace routes the sentence

    @unit
    Scenario: A sentence classified as a judgement routes to Instant Eval
      Given Instant Evals are released for the project
      And Instant Eval's classifier answers "instant_eval" for "frustrated users"
      When the user submits "frustrated users"
      Then trace routes the search with that classification and Instant Evals available
      And the route is an Instant Eval decided by the classifier
      And trace does not ask Instant Eval anything itself

    @unit
    Scenario: A sentence routes to the plain search when Instant Evals are unavailable
      Given Instant Evals are not released for the project
      And Instant Eval's classifier answers "instant_eval" for "frustrated users"
      When the user submits "frustrated users"
      Then trace routes the search with Instant Evals unavailable
      And the route is a filter or the phrase search, never an Instant Eval

    @integration
    Scenario: A missing classification falls back as it does today
      Given Instant Eval's classifier skips, fails, or is not composed
      When the user submits "frustrated users"
      Then trace routes the search with no classification
      And the model decides and builds the route, as when no classifier is configured
      And Instant Evals count as unavailable unless the browser says otherwise

  Rule: Instant Eval classifies a search sentence in the context trace routes it in

    # Coordinator 2026-10-08 (T2 D3): instantEval.classifySearch takes instant-eval-owned plain
    # fields, so the classifier keeps today's context and never answers langy without Langy.

    @unit
    Scenario: The classifier reads the sentence next to the search's context
      Given Instant Evals are released for the project
      And the project has evaluator "ragas/faithfulness" and event "thumbs_up_down" in the window
      When the browser asks instantEval.classifySearch for "frustrated users status:error" in the conversations lens over 24 hours, after "model:gpt-5-mini"
      Then the classifier reads the sentence, the lens, the window, the filters typed beside it, the search applied before it and the known evaluators and events
      And the answer is the classifier's route with Instant Evals available

    @unit
    Scenario: Without Langy the classifier is never offered langy
      Given the browser says Langy is not open to the user
      When the browser asks instantEval.classifySearch for "why did costs rise this week"
      Then the routing question offers filter, instant_eval and free_text, and not langy

    @unit
    Scenario: Instant Evals not released are neither offered nor reported available
      Given Instant Evals are not released for the project, or the release cannot be read
      When the browser asks instantEval.classifySearch for "frustrated users"
      Then the routing question does not offer instant_eval
      And the answer reports Instant Evals unavailable

    @unit
    Scenario: A classifier that has no route answers no classification
      Given the classifier skips, fails, or answers a label that names no route
      When the browser asks instantEval.classifySearch for "frustrated users"
      Then the answer has no classification and reports the release as read

    @unit
    Scenario: Known signals that cannot be read leave the context without them
      Given the project's evaluator and event names cannot be read
      When the browser asks instantEval.classifySearch for "frustrated users"
      Then the classifier is still asked, with no evaluators and no events in its context

    @unit
    Scenario: Text with no sentence asks the classifier nothing
      When the browser asks instantEval.classifySearch for "status:error"
      Then the classifier is not asked and the answer has no classification

    @unit
    Scenario: Classifying a search asks analytics:view
      Given a member without analytics:view on the project
      When they ask instantEval.classifySearch
      Then it is refused as forbidden before the classifier is asked

    @integration
    Scenario: The search bar asks Instant Eval to classify, then trace to route
      When the user submits "frustrated users"
      Then the browser asks instantEval.classifySearch with the text, the window, the applied query, the lens and whether Langy is open
      And hands traces.routeSearch the classification when it names a route, with Instant Evals' availability

    @integration
    Scenario: A classification the browser could not get still routes the sentence
      Given instantEval.classifySearch fails
      When the user submits "frustrated users"
      Then traces.routeSearch is asked with no classification and no availability

  Rule: A sentence that would have been an Instant Eval says Instant Evals are off, never silently searches

    # Bug B8 (new-user test, 28 Dec): with Instant Evals off, a typed sentence went to a filter or
    # a phrase search with no word that Instant Evals exist, and the opt-in popover opened only for
    # a typed eval chip, so a new admin could not find the switch.

    @unit
    Scenario: A sentence that would have been an Instant Eval is still recognised while they are off
      Given a self-serve organization on the hosted service that has not switched Instant Evals on
      When the browser asks instantEval.classifySearch to classify "conversations where the user is annoyed"
      Then the classifier is offered instant_eval, since one switch turns them on
      And the answer still says Instant Evals are not available
      And an enterprise organization, one with LangWatch's hosted model switched off, or a self-hosted install is not offered instant_eval

    @unit
    Scenario: A sentence that would have been an Instant Eval is marked while they are off
      Given Instant Evals are not available to the project
      When the classifier or the routing model answers instant_eval, or a question is searched as a phrase
      Then the route is the filter or phrase search it was before, marked as one that would have been an Instant Eval
      And a route while Instant Evals are available, or a phrase that is no question, is never marked

    @integration
    Scenario: A sentence that would have been an Instant Eval says Instant Evals are off
      Given a route marked as one that would have been an Instant Eval
      When the search lands
      Then a strip under the bar says it reads like an Instant Eval and was searched rather than judged, because Instant Evals are off for the organization
      And an organization admin is offered "Turn on Instant Evals", linking to the switch in Settings > Model providers
      And a member who may not manage the organization is told to ask an organization admin, with no link
      And the strip shows only while the bar holds the query it is about
      And an organization whose plan or license decides sees no strip
