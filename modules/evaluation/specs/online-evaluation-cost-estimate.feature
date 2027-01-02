Feature: Cost strip for a draft online evaluation
  As someone writing an online evaluation
  I want to see how many traces it matches, how many judge calls it makes and what it costs a day
  So that I find out before saving that a broad query would judge every trace

  The editor asks for an estimate while the query is being typed. It waits
  800 ms after the last keystroke (ONLINE_EVALUATION_ESTIMATE_DEBOUNCE_MS in
  the evaluation contract) before it asks. The server counts the draft's
  matches through LangWatchQL as the viewer, over the last 7 days, or the
  last 24 hours when the project sends more than 100,000 traces a day. Each
  count is capped and cached for 5 minutes under the normalised WHERE, and
  every read it runs counts against the project's LangWatchQL rate limit.
  See dev/docs/adr/243-online-evaluation-cost-estimate.md.

  Background:
    Given a project with the online evaluations editor on
    And a viewer who may read the project's traces

  Rule: The estimate is daily, counted over a window the traffic picks

    @unit
    Scenario: A quiet project is counted over the last 7 days
      Given the project sent 700 traces in the last day
      And the draft matches 1,400 traces in the last 7 days
      When the viewer asks for the estimate
      Then the window is the last 7 days
      And the draft matches 200 traces a day
      And it makes 200 judge calls a day

    @unit
    Scenario: A busy project is counted over the last 24 hours
      Given the project sent more than 100,000 traces in the last day
      When the viewer asks for the estimate
      Then the window is the last 24 hours
      And the project's traffic reads as at least 100,000 traces a day

    @unit
    Scenario: Sampling scales the calls but not the matches
      Given the draft matches 1,400 traces in the last 7 days
      And the draft samples a quarter of its matches
      When the viewer asks for the estimate
      Then the draft matches 200 traces a day
      And it makes 50 judge calls a day

    # A moved evaluation still answers to the conditions it kept, after its query matches (ADR-274).
    @unit
    Scenario: The estimate counts only the matches the kept conditions let through
      Given the draft matches 4 traces in the last 7 days and keeps the condition input contains "order"
      And 2 of the 4 hold "order"
      When the viewer asks for the estimate
      Then the matched traces and the judge calls count the 2
      And of more matches than are checked, the share that met the conditions stands for the rest
      And asking again reads no trace again

    @unit
    Scenario: An estimate scaled by the kept conditions is a minimum only when the count was
      Given the draft keeps a condition half of the checked matches meet
      When it matches more than 1,000,000 traces, so the count stopped there
      Then the matched traces are at least half of 1,000,000
      And of an exact count they are half of it, without "at least"
      And when none of the checked ones meets it and others went unchecked, the figure is at least 0

    @unit
    Scenario: A conversation's estimate checks the conditions on the conversations it counts
      Given a conversation-level draft over traces that keeps a condition
      When the viewer asks for the estimate
      Then the condition is checked on one trace of each matching conversation
      And a trace without a conversation is neither counted nor checked

    @unit
    Scenario: The estimate of a condition no trace meets is zero
      Given a draft whose stored conditions no run can read, sent as a condition no trace meets
      When the viewer asks for the estimate
      Then it matches 0 traces a day, without "at least", and no trace is read
      And it does too when the traces before the condition are more than the count's cap

    @unit
    Scenario: A batch's estimate leaves the kept conditions out, as it runs
      Given a batch-level draft with a kept condition
      When the viewer asks for the estimate
      Then every match counts

    @unit
    Scenario: A count that reaches its cap reads as a floor
      Given the draft matches more than 1,000,000 traces in the window
      When the viewer asks for the estimate
      Then the matched traces read as at least that many a day

    @unit
    Scenario: A project with no traffic estimates zero at the default size
      Given the project sent no traces in the last week
      When the viewer asks for an LLM judge estimate
      Then the draft matches 0 traces a day
      And it costs 0 a day
      And the call is sized from the default text size

    @unit
    Scenario: A conversation evaluation counts conversations, not traces
      Given the draft runs at conversation level
      When the viewer asks for the estimate
      Then the match statement groups the traces by their conversation id
      And traces with no conversation id are not counted

    @unit
    Scenario: A conversation call is sized as every turn of the conversation
      Given the draft runs at conversation level with an LLM judge
      And its matched conversations hold 3 traces each on average
      When the viewer asks for the estimate
      Then one call is sized as 3 times the sampled trace's text
      And a trace-level draft or a code check counts no turns

    @unit
    Scenario: A failed turns read sizes a conversation call as one trace
      Given the draft runs at conversation level with an LLM judge
      And counting the turns of its matched conversations fails
      When the viewer asks for the estimate
      Then one call is sized as the sampled trace alone

    @unit
    Scenario: A rate limit hit while counting the turns answers as an issue
      Given the draft runs at conversation level with an LLM judge
      And the project's LangWatchQL rate limit refuses the turns count
      When the viewer asks for the estimate
      Then the answer is an issue on the query that names the rate limit

    @unit
    Scenario: A second ask reuses the counted turns
      Given the turns of a conversation-level draft's matches were counted
      When the viewer asks for the same estimate again
      Then the turns come from the cache and are not counted again

    @unit
    Scenario: A conversation call whose turns count saturates is left unpriced
      Given the draft runs at conversation level with an LLM judge
      And the turns of its matched conversations reach the count limit
      When the viewer asks for the estimate
      Then the call has no price rather than a price from a partial count

    @unit
    Scenario: A line comment in a condition does not swallow the window
      Given a draft condition ends a line with a -- comment
      When its count statement is built
      Then the comment is dropped and the window bound still applies

    @unit
    Scenario: A batch draft is described with a nominal schedule
      Given the draft runs at batch level
      When the viewer asks for the estimate
      Then the query is described with a schedule the estimate supplies
      And the estimate is answered

    @unit
    Scenario: A batch over conversations counts conversations, not traces
      Given the draft runs at batch level and its statement reads FROM conversations
      When the viewer asks for the estimate
      Then the count reads the conversations view, so a condition on its columns such as TraceCount holds
      And the LastTraceAt window bound the editor writes is left out of the count, never an error
      And the turns and the size of a call are read from the traces of the matched conversations
      And the answer says which of the two it counted
      And a batch over traces still counts traces

    @unit
    Scenario: A batch evaluation's period condition is left out of the count
      Given the draft runs at batch level with a period condition
      When the viewer asks for the estimate
      Then the count runs without the period condition

    @integration
    Scenario: The estimate's statements count and size the right traces on ClickHouse
      Given traces stored in ClickHouse inside and outside the window
      When the viewer asks for the estimate of a draft with an attribute condition
      Then only the matching traces inside the window are counted
      And the call is sized from the sampled matches' text

  Rule: The cost is priced from the engine

    @unit
    Scenario: An LLM judge is priced at its model's rate
      Given the draft is judged by an LLM judge on a known model
      When the viewer asks for the estimate
      Then each call is priced at the model's rate for the sampled text plus the judge prompt
      And the daily cost is the cost of a call times the calls a day

    @unit
    Scenario: The same text is counted in the tokens each judge model bills
      Given one draft priced on an OpenAI model, on Claude Opus 5.6 and on LangWatch Judge
      When the viewer asks for the estimate of each
      Then the OpenAI model and LangWatch Judge count the text at four bytes a token
      And Claude from 4.7 on counts the same check, and its answer, as 1.54 times the tokens

    @unit
    Scenario: The images and audio an LLM judge reads are priced
      Given the matched traces hold stored images and audio clips
      When the viewer asks for an LLM judge estimate
      Then an image is counted as 1,600 tokens at the model's input rate
      And a clip is counted as 60 seconds of audio at the model's audio rate
      And no more files are counted than one judge call carries
      And a kind of file the model does not read costs nothing
      And the files leave less of the model's window for the text

    @unit
    Scenario: The examples a judge reads are priced
      Given a judge that holds examples of corrected results
      When its cost is estimated
      Then each call counts the bytes of the examples once, also over a conversation of many turns
      And the bytes counted are never fewer than the call carries, for an LLM judge or a decision model

    @unit
    Scenario: An LLM judge on an unknown model is not priced
      Given the draft is judged by an LLM judge on a model with no known price
      When the viewer asks for the estimate
      Then the cost reads as unpriced
      And the matches and calls are still counted

    @unit
    Scenario: An LLM judge is priced at the project's cost rule for its model
      Given the project has a cost rule for the judge's model
      When the viewer asks for the estimate
      Then each call is priced at the project's rule, not the catalogue rate
      And a model only the project's rule names is priced, at 0 when the rule says 0

    @unit @regression
    Scenario: An LLM judge on a provider LangWatch supplies is priced at the catalogue rate
      Given the judge's model runs on a provider LangWatch supplies to the organization
      And the project has a cost rule for that model
      When the viewer asks for the estimate
      Then each call is priced at the catalogue rate, as the call itself is charged
      And a model the catalogue does not list is left unpriced, so the daily cap warns

    @unit @regression
    Scenario: A project cost rule that would price an LLM judge below zero is ignored
      Given the project has a cost rule for the judge's model that prices a call below 0 USD
      When the viewer asks for the estimate
      Then each call is priced at the catalogue rate, as the call itself is charged

    @unit
    Scenario: Cost rules that cannot be read leave an LLM judge unpriced
      Given the project's cost rules cannot be read
      When the viewer asks for an LLM judge estimate
      Then the cost reads as unpriced
      And the matches and calls are still counted

    @unit
    Scenario: Instant Evals is priced at the decision rate
      Given the draft is judged by Instant Evals with two questions
      When the viewer asks for the estimate
      Then each call is priced at the Instant Evals rate for the sampled text and the questions

    @unit
    Scenario: The estimate asks the judge's route rule with the kinds the draft asks
      Given every Instant call of the project's organization is routed
      And the draft asks a score, a yes or no question and a reason
      When the viewer asks for the estimate
      Then the judge's own route rule is asked with one question of each kind
      And the call is priced as routed

    @unit
    Scenario: A draft's questions and question count have to agree
      Given a draft that names the extra questions and the reasons of a Decision model
      When it names a number of questions that differs
      Then the draft is refused, naming the count
      And either one alone is taken

    @unit
    Scenario: A draft still being written is priced
      Given a Decision model draft with an answer that has no name yet
      When the viewer asks for the estimate
      Then the draft is taken as it stands

    @unit
    Scenario: No estimate writes out more levels than a judge asks
      Given a draft with an extra score question
      When its range is not 2 to 10 whole levels
      Then the draft is refused, naming the range
      And a verdict on a wider scale is priced on ten levels, as a run asks it

    @unit
    Scenario: A draft past what a save takes is refused
      Given a draft whose extra questions, their answers or its reasons are past the saved limits
      Or two extra questions with the same id, or one with an id the run itself uses
      When the viewer asks for the estimate
      Then the draft is refused

    @unit
    Scenario: A category check is estimated up to the answers a judge runs
      Given a category check with 255 categories
      When the viewer asks for the estimate
      Then the draft is taken, and one with 256 is refused

    @unit
    Scenario: A score with one bound is priced on the scale a run asks
      Given a score check that sets only its lowest or only its highest score
      When the viewer asks for the estimate
      Then the bound left out is the one a run fills in, 0 or 1, and the other one is kept

    @unit
    Scenario: A decision call is priced on each question's own words
      Given a Decision model draft with extra questions much shorter than its prompt
      Or one with extra questions much longer than its prompt
      When the viewer asks for the estimate
      Then the price is asked for the questions a run of it sends, each in its own words
      And the reason question names every reason and the check it is about

    @unit
    Scenario: A draft that only counts its questions is priced with the prompt for each
      Given a REST caller that sends how many questions a Decision model asks and not their text
      When it asks for the estimate
      Then each question it does not name is priced with the prompt as its text

    @unit
    Scenario: A draft on LangWatch Judge is priced at its listed price
      Given an organization that has LangWatch Judge, and a draft whose LLM judge runs on it
      When the estimate of the draft is asked for
      Then the call is priced at what LangWatch Judge lists for a call of that size

    @unit
    Scenario: A draft no hosted model may answer has no price
      Given LangWatch's hosted model, or the LangWatch Judge the draft names, is off for the organization
      Or the draft names LangWatch Judge, and the organization is kept on the hosted classifier
      Or this installation is not set up to answer it
      When the estimate of a draft on it is asked for, from the editor, over REST or for a backfill
      Then the cost reads as unpriced and says hosted models are off, because a run is skipped
      And the matches and calls are still counted

    @unit
    Scenario: A client published before routed prices reads every estimate
      Given a published client that refuses a basis it does not know
      When an estimate is priced as routed or runs on the organization's own Decision model
      Then the basis is one the client knows: the decision rate, or unpriced
      And an optional field says what the basis leaves out

    @unit
    Scenario: A decision call is priced on the text the judge sends
      Given a conversation longer than the room a Decision model's questions leave
      When the viewer asks for the estimate
      Then the route and the price are asked for the text cut to that room, as the judge cuts it

    @unit
    Scenario: With no hosted classifier every hosted draft is priced as routed, flags off
      Given the deployed route table names no hosted classifier
      And no routing flag is on
      When the viewer asks for the estimate of a draft on LangWatch's decision model
      Then the call is priced as routed
      And a route that cannot be read is left to the judge, which gives the call the search route

    @unit
    Scenario: With the routed Instant flag off a yes or no judge keeps the decision rate
      Given the project's organization has release_instant_evals_routed off
      When the viewer asks for the estimate of a yes or no judge on LangWatch Instant
      Then the estimate is the one answered before the flag existed

    @unit
    Scenario: A decision call that would not be routed keeps the decision rate
      Given the project's organization has release_instant_evals_routed on
      And the hosted classifier answers calls that are not routed
      When the judge module says the call is not routed
      Or the model or the route cannot be read
      Then the estimate is the same as with the flag off

    @unit
    Scenario: A draft on the organization's own decision model is not priced at our rate
      Given the draft runs on the organization's own decision model, with the routed flags on or off
      When the viewer asks for the estimate
      Then the cost reads as unpriced and says the organization's own provider bills the call
      And a call that is unpriced because its size could not be read says no such thing
      And the matches and calls are still counted
      And no route is asked for

    @unit
    Scenario: A draft on an own decision model that cannot run is not said to be billed
      Given the draft names the organization's own decision model
      And its provider has no key, is switched off or is not there
      When the viewer asks for the estimate
      Then the cost reads as unpriced and says that model can't run
      And nothing says a provider bills the call

    @unit
    Scenario: The routed Instant flag changes no other engine's estimate
      Given the project's organization has release_instant_evals_routed on
      When the viewer asks for the estimate of an LLM judge, code, query or specialised draft
      Then the estimate is the same as with the flag off
      And no route is asked for

    @unit
    Scenario: A draft the judge would route is priced at the judge's own expected charge
      Given the judge would send the draft's call on the search or the LLM-judge route
      And the draft runs on LangWatch's decision model
      When the viewer asks for the estimate
      Then each call is priced at what the judge says it would charge for the sampled text
      And the price is the one the charge's rules give for the deployed table and prices, at the markup
      And each question is sent with its kind, and a draft that names no result type asks a yes or no verdict
      And the answer says the price is the expected charge on LangWatch Instant (preview)
      And a judge that says unrouted or cannot be read leaves the decision rate
      And a judge that knows no price for the call leaves it unpriced, never at 0

    @unit
    Scenario: A code check costs nothing
      Given the draft is judged by a code check
      When the viewer asks for the estimate
      Then each call costs 0
      And no sampled text is read

    @unit
    Scenario: PII detection is priced at the PII model's rate per character
      Given the draft is judged by PII detection
      When the viewer asks for the estimate
      Then each call is priced at the PII model's published rate for the sampled text
      And the price reads as a model rate, with no tokens counted

    @unit
    Scenario: An agent or specialised evaluator is not priced
      Given the draft is judged by a specialised evaluator
      When the viewer asks for the estimate
      Then the cost reads as unpriced

  Rule: Counts are cached by the normalised WHERE, per viewer

    @unit
    Scenario: The same WHERE written differently is answered from the cache
      Given the viewer asked for the estimate of a draft
      When the viewer asks again with the same conditions in another order and spacing
      Then the answer comes from the cache
      And no count runs

    @unit
    Scenario: A cached estimate runs nothing against the rate limit
      Given the viewer asked for the estimate of a draft
      When the viewer asks again for the same draft
      Then the answer comes from the cache
      And no read counts against the project's LangWatchQL rate limit

    @unit
    Scenario: A changed condition is counted again and reuses the sampled size
      Given the viewer asked for the estimate of a draft
      When the viewer changes one condition
      Then the matches are counted again
      And the call size comes from the cache

    @unit
    Scenario: Turning the routed Instant flag on or off reprices a cached draft
      Given the viewer asked for the estimate of a yes or no judge on LangWatch Instant
      When release_instant_evals_routed changes and the viewer asks again within 5 minutes
      Then the counts come from the cache
      And the call is priced by the flag as it is now

    @unit
    Scenario: A cached count expires after 5 minutes
      Given the viewer asked for the estimate of a draft
      When 5 minutes pass and the viewer asks again
      Then the matches are counted again

    @unit
    Scenario: Viewers with different protections never share a count
      Given a viewer who may see costs asked for the estimate of a draft
      When a viewer who may not see costs asks for the same draft
      Then the matches are counted again for that viewer

    @unit
    Scenario: A viewer who cannot see tool calls never shares a count with one who can
      Given a viewer who may see tool calls asked for the estimate of a draft
      When a viewer who may not see tool calls asks for the same draft
      Then the matches are counted again for that viewer

    @unit
    Scenario: An unreachable cache still answers the estimate
      Given the cache cannot be reached
      When the viewer asks for the estimate
      Then the matches are counted
      And the estimate is answered

    @integration
    Scenario: The cache keeps an answer in Redis until it expires
      Given an estimate saved in the Redis cache with a short expiry
      When the estimate is read back before and after the expiry
      Then it is found before and gone after

  # Langy's card before spending reads it, so no card waits for a count (langy-spending-confirmation.feature).
  Rule: The last price each person was quoted is kept for 5 minutes

    @unit
    Scenario: The last price is found again for exactly the same draft
      Given a person asked for the estimate of a draft with a priced judge
      When the last price of the same project, level, query, conditions, share and evaluator is read
      Then it is the cost a day that person was quoted
      And no count runs

    @unit
    Scenario: The last price is not found for any other draft
      Given a person asked for the estimate of a draft with a priced judge
      When the last price of a draft that differs in any of those is read
      Then there is none

    @unit
    Scenario: The last price is only shown to who was quoted it
      Given an API key asked for the estimate of a draft
      When the last price of that draft is read
      Then the key's owner is answered what the key was quoted
      And another person is answered none, since the price counts what the key may read

    @unit
    Scenario: An estimate answers when its price cannot be kept
      Given a draft whose prompt is too long for its price to be kept
      When a person asks for its estimate
      Then the estimate is answered

    @unit
    Scenario: A draft that could not be priced leaves no last price
      Given a person asked for the estimate of a draft whose evaluator has no price
      When the last price of that draft is read
      Then there is none

  Rule: A draft that cannot be counted answers issues, not a count

    @unit
    Scenario: An unparseable query answers its issues and runs no count
      Given the draft's query does not parse
      When the viewer asks for the estimate
      Then the estimate is not valid
      And it carries the query issues
      And no count runs

    @unit
    Scenario: A query the viewer may not run answers the refusal as issues
      Given the draft reads content the viewer may not see
      When the viewer asks for the estimate
      Then the estimate is not valid
      And it carries the refusal's violations as query issues

    @unit
    Scenario: A count past the scan limit answers the refusal as an issue
      Given the draft's count would read more than the scan limit allows
      When the viewer asks for the estimate
      Then the estimate is not valid
      And it carries the scan-limit refusal as a query issue

    @unit
    Scenario: A member over the LangWatchQL rate limit gets a refusal
      Given the project has used up its LangWatchQL rate limit
      When the viewer asks for the estimate
      Then the estimate is not valid
      And it carries the rate-limit refusal as a query issue
      And no read runs past the limit

    @unit
    Scenario: A variable that calls an app function is priced at the default size
      Given a draft variable calls an app function such as eval
      When the viewer asks for an LLM judge estimate
      Then the call is sized from the default text size
      And no sampled text is read

    @unit
    Scenario: The sampled text is read as a page that judges nothing
      When the viewer asks for an LLM judge estimate
      Then the sampled variables are read as a page pass of the sampled trace ids
      And eval functions are off for that read

    @unit
    Scenario: Empty sampled text is priced at the default size
      Given the sampled matches carry no text
      When the viewer asks for an LLM judge estimate
      Then the call is sized from the default text size

    @unit
    Scenario: A default size is cached like a sampled one
      Given the viewer asked for an estimate of a draft with no matches
      When the viewer changes one condition
      Then no new sample is read

    @unit
    Scenario: A cache that does not answer in time is a miss
      Given the cache never answers
      When the viewer asks for the estimate
      Then the estimate is answered after a short wait

    @unit
    Scenario: A rate limit hit while sizing the call answers as an issue
      Given the project's LangWatchQL rate limit runs out after the counts
      When the viewer asks for an LLM judge estimate
      Then the estimate is not valid
      And it carries the rate-limit refusal as a query issue
      And the call is not sized from the default text size

    @unit
    Scenario: A failed sample read prices at the default size
      Given reading the sampled matches fails
      When the viewer asks for an LLM judge estimate
      Then the call is sized from the default text size
      And the estimate is answered

    @unit
    Scenario: The estimate is unavailable while the editor flag is off
      Given the online evaluations editor is off for the project
      When the viewer asks for the estimate
      Then the estimate is not valid
      And no query is described or counted

    @unit
    Scenario: The estimate asks for the viewer's trace read permission
      When the estimate procedure is mounted
      Then it needs both evaluations:view and traces:view

  Rule: A caller with an API key gets the same estimate

    @unit
    Scenario: An API key's estimate counts what that key may read
      Given a request with an API key instead of a signed-in member
      When the key asks for the estimate
      Then every read runs with the protections of that key
      And no member's protections are resolved

    @integration
    Scenario: The REST API answers the estimate of a draft
      When a draft is sent to POST /api/v1/monitors/estimate
      Then the application is asked for the estimate of the key's project, with the key's credential
      And the answer carries numbers only

    @integration
    Scenario: The REST estimate counts only the matches the conditions let through
      Given a draft that keeps the condition input contains "refund"
      When it is sent to POST /api/v1/monitors/estimate
      Then the application is asked for the estimate with that condition
      And a condition on a field no run reads is refused with 422 naming the fields, and nothing is counted
      And a batch, which reads no conditions, is counted without them

    @unit
    Scenario: An estimate from a server that does not name what it counted still reads
      Given a valid estimate without the unit matched is counted in
      When a client reads it with the published schema
      Then it is accepted, and so is one that names traces or conversations

    @integration
    Scenario: The REST estimate answers issues, not an error, for a query it cannot count
      When a draft whose query does not parse is sent to POST /api/v1/monitors/estimate
      Then the request succeeds with valid false and the query issues

    @integration
    Scenario: The REST estimate needs permission to view evaluations and traces
      Given a key that may view only one of evaluations and traces
      When a draft is sent to POST /api/v1/monitors/estimate
      Then the request is refused with 403
