Feature: Dashboards v2 polish and bring-your-own-AI
  As a project member
  I want an empty board that offers one clear way to start, template cards that
  tell me what I will get, numbers that read correctly, a board that uses my
  screen, and fresh data
  And as a developer using my own AI agent, I want to add widgets to a board
  from Claude Code
  So that I can trust and use the board, and build boards without the UI

  # ---------------------------------------------------------------------------
  # UI polish
  # ---------------------------------------------------------------------------

  @integration
  Scenario: AC10 A non-empty board still offers a way to add a widget
    Given a board with at least one widget
    Then "Add a widget" in the header and the "Add a widget" box below the widgets
      both open the picker
    # Evidence: screenshot of a board with widgets and its add control

  @e2e @unimplemented
  Scenario: AC2 Template cards say what the board shows
    Given a member opens the templates library
    Then each question-group template card shows a summary of what the board shows
    And the summary comes from its own field, not the picker's "why" line
    And the summary is not cut off on a 1440px wide screen
    # Evidence: screenshot of the template cards

  @unit @unimplemented
  Scenario: AC3 A status tile without an earlier period says so
    Given the previous period has no traces and the current period has traces
    When the Status widget renders
    Then each tile shows "No earlier data" as its change label instead of "New"
    # Evidence: screenshot of the Status widget

  @unit
  Scenario: AC3c A status tile caps a change past tenfold
    Given the current period has more than eleven times the figure of the period before
    When the Status widget renders
    Then the tile's change reads "more than 10 times the previous period"

  @unit @unimplemented
  Scenario: AC4 Money has cents
    Then a cost of 0 dollars shows as "$0.00"
    And a cost of 0.0042 dollars shows as "$0.0042"
    And a cost of 0.01 dollars shows as "$0.01"
    And a cost of 1.6 dollars shows as "$1.60"
    And a cost of 999.99 dollars shows as "$999.99"
    And a cost of 1000 dollars shows as "$1K"
    And a cost of 12345 dollars shows as "$12.3K"
    # Evidence: unit test of the formatter and a board screenshot showing a cost

  @unit @integration
  Scenario: AC214 Count axis whole numbers
    Given a count chart whose largest value is below 5, such as 3
    Then every y-axis tick is a whole number
    And so is every tick of an axis whose formatter is chosen at run time and can be the count
    # Evidence: errors-by-day card, haven screenshot

  @unit
  Scenario: AC215 Partial cost: no span priced
    Given a per-source cost row where no span has a cost
    Then it shows "Not priced"
    And never "$0.00+"
    # Deferred: a card whose figure has no priced span shows the cost setup view (langwatch/tasks#1263)

  @unit
  Scenario: AC215b Partial cost: some spans priced at zero
    Given at least one span is priced, every priced span is priced at 0, and some spans have no cost
    Then the card figure or source row shows "$0.00, some requests not priced"
    And never "$0.00+"

  @unit
  Scenario: AC215c Partial cost: the loops card cannot count priced spans
    Given the "up-loops" card, whose sum is 0 and some of whose repeats have no cost
    Then it shows "$0.00, some requests not priced"
    And never "Not priced" or "$0.00+"
    And with no spend to divide by, its label reads "Cost of the repeats", with no share of spend

  @unit
  Scenario: AC215d Partial cost: a sum above 0 with some requests not priced
    Given a cost card or a per-source cost row where at least one span is priced above 0 and some spans have no cost
    Then it shows the sum marked "+"
    And a sum with every span priced shows no "+"

  @unit
  Scenario: AC215e Partial cost: the evaluations source row keeps the dash for a null cost
    Given the evaluations source row, whose unpriced count is a constant 0
    When its cost sums to null, which may mean its spans are not priced
    Then it shows "–"
    And never "$0.00"

  @e2e @unimplemented
  Scenario: AC5 The board uses a wide screen
    Given a 1440px wide window
    When a member opens a board
    Then the widget grid fills the content area beside the sidebar, less the page padding
    And the page has no horizontal scroll
    # Evidence: screenshot at 1440px

  @unit
  Scenario: AC6 Template tables are shorter than template charts
    When a member creates a board from any template
    Then every table widget is at most 4 grid rows high
    And no two widgets on the board overlap
    # Evidence: unit test over every template, and a board screenshot

  @integration
  Scenario: AC7 Refresh sits inside the period menu
    When a member opens the period menu on a board
    Then "Refresh now" is its last item and reloads every widget
    And the board shows no "Updated just now" and the period pill no "· auto"
    # Evidence: screenshot of the open period menu

  @integration
  Scenario: AC19 One control sets the range, the grain and the refresh
    Given a member opens a board
    Then the header has one period control showing the range, and the grain when it is not auto,
      such as "30d" or "30d · 1d", and never the refresh
    And its menu has three columns: Range, Grain and Refresh, each with a check on the current choice
    And there is no separate auto-refresh control in the header
    # Evidence: screenshot of the open menu

  @unit
  Scenario: AC19b A grain that does not fit the range cannot be picked
    Given a board's range
    Then a grain is offered only when the range divided by that grain stays within the bucket budget
    And 1m is offered for Live, 1h and 24h only
    And 5m is listed but never offered, as LangWatchQL has no five-minute step
    And changing to a range the current grain does not fit sets the grain to auto
    # Decision: shown greyed out rather than hidden, as in the prototype

  @unit @integration
  Scenario: AC19c Live is the last hour, rolling, refreshed every minute
    When the member picks Live
    Then the board reads the last hour at auto grain, which is one-minute buckets
    And the control shows a green dot and "Live"
    And the board refreshes every minute and the window moves forward with each refresh
    And the other refresh choices are greyed out until the member picks another range
    # Decision: Live overrides the refresh choice without changing it; the member's own choice
    # applies again on any other range

  @unit @integration
  Scenario: AC19d A fixed range moves its end to now on each refresh
    Given a board on a fixed range such as 24h
    When the board refreshes, on its interval or from Refresh now
    Then every widget reads the same length of range, now ending at the minute of the refresh
    And a trace that arrived since the board opened shows
    # Decision: the end rounds up to the minute, as Live does, so a re-render does not refetch

  @unit @integration
  Scenario: AC19e A custom range reads a fixed window from a start to an end
    Given a member opens the period menu on a board
    When they pick "Custom" under Range and choose a start and an end in the date range fields
      the traces page and Analytics Reports use
    Then every widget on the board reads exactly that window
    And the pill shows the window's first and last day
    And auto grain picks the grain it picks for a preset range of that length
    And a grain the window cannot carry is greyed out
    And the window is written to the address, so a reload or a shared link opens the same window
    # Decision: range=custom with from and to as ISO instants; a preset range reads as before

  @unit @integration
  Scenario: AC19f Refresh does not apply to a custom range that has ended
    Given a board on a custom range whose end has passed
    Then the Refresh choices are greyed out with a note that refresh applies only when the range
      ends now
    And the board does not poll, whatever refresh the member picked
    And Refresh now still re-reads the window
    # Decision: a custom range whose end is still ahead keeps the member's refresh

  @unit
  Scenario: AC19g An address without a usable custom window reads the remembered range, else the default
    Given an address with range=custom and a from or to that is missing, unreadable or reversed
    Then the board reads the remembered range, else 30 days

  @unit @integration
  Scenario: AC19h The board remembers the last preset range the member picked
    Given a signed-in member picked 7d on a board
    When they open a board whose address has no range, in this browser
    Then the board reads 7d
    And a range in the address wins over the remembered one, so a link with a range opens on it
    And a custom range is not remembered, so the next visit reads the last preset picked
    # Decision: kept in this browser for the signed-in member only and forgotten at sign-out;
    # a custom window is not kept as it goes stale. Live is a preset, so it is remembered

  # ---------------------------------------------------------------------------
  # Bring-your-own-AI
  # ---------------------------------------------------------------------------

  @integration
  Scenario: AC8 An MCP agent adds a widget to a board
    Given an MCP client connected with a project API key
    When it calls add_dashboard_widget with a dashboard id, a name, widget code and named LWQL queries
    Then the widget is stored and placed on that dashboard
    And the tool returns the widget id
    And the widget shows on the board in the app
    # Evidence: the MCP call output and a screenshot of the board with the new widget

  @integration
  Scenario: AC8b add_dashboard_widget rejects an unknown dashboard
    Given an MCP client with a project API key
    When it calls add_dashboard_widget with a dashboard id that does not exist in the project
    Then the tool returns an error naming the dashboard id
    And no new widget is left in the project
    # Evidence: the MCP call output and the widget count before and after

  @unit
  Scenario: AC8c An agent reads a Dashboards board by its id
    Given a project with a Dashboards board and an Analytics Report
    When an agent reads the board by its id with the get_dashboard tool or `langwatch dashboard get`
    Then it receives the board's name, id and link from /api/v1/dashboards
    And the Analytics Report's id there fails with the not found error, with no second request
    When it reads the report with platform_get_analytics_report or `langwatch analytics-report get`
    Then it reads only /api/v1/analytics/reports, and a Dashboards board's id there is not found
    # Evidence: the unit tests for get_dashboard and dashboard get

  @unit @unimplemented
  Scenario: AC9 The docs explain how to build boards from an agent
    Then the Dashboards docs page has a section that lists the MCP dashboard tools, the widget definition format and the LW widget API
    # Evidence: the docs diff

  # ---------------------------------------------------------------------------
  # Question picker
  # ---------------------------------------------------------------------------

  @integration
  Scenario: AC12 A picked question adds its widget and seeds Langy
    Given a board with a widget on it, Langy enabled and the member may start a conversation
    When the member opens the picker and picks a question
    Then the picker closes
    And the question's widget is stored on the board below the existing widgets
    And Langy opens with the question's prompt ready to send and not sent
    And the open board is passed as context
    # Evidence: screenshot of the board with the new widget and Langy's drafted prompt

  @integration
  Scenario: AC12b Without Langy a picked question still adds its widget
    Given a board and Langy is not available to the member
    When the member opens the picker
    Then every question is still listed with no "Ask Langy" footer
    And picking one stores its widget on the board and opens no Langy conversation
    # Evidence: screenshot of the picker without Langy and the board with the new widget

  @integration
  Scenario: AC12c A failed add takes the widget off again and does not seed Langy
    Given a board with Langy enabled and the member may start a conversation
    When the member picks a question and the widget write is rejected
    Then the picker has closed and the board says the widget could not be added
    And no widget is stored on the board
    And Langy opens no conversation
    # Changed 2026-10-08 (owner list): a pick closes the picker at once, see "Add a widget: a
    # picked widget shows on the board at once" in dashboards-widget-flow.feature

  # ---------------------------------------------------------------------------
  # Empty widgets
  # ---------------------------------------------------------------------------

  @unit
  Scenario: AC13 A quiet period does not ask the member to connect a source
    Given a template widget whose source sent data in the last 90 days
    And none of that data falls in the board's period
    Then the widget says there is nothing in this period, naming what it counts
    And it shows no setup button
    # Evidence: a connected project's widget over an empty period

  @unit
  Scenario: AC13b A source that was never set up shows its setup step
    Given a template widget whose source sent no data in the last 90 days
    Then the widget shows that source's setup step and the button to its setup page
    # Evidence: a new project's widget

  @unit
  Scenario: AC13c Every template widget checks its own source
    Then each template widget with a source to connect or set up stores a query that asks
      whether its source sent data in the last 90 days
    And the widget runs that query only when its own queries return nothing
    # A trace field such as a conversation id is named by the query's completeness report instead

  @unit @integration
  Scenario: AC13d Several empty widgets offer to ask Langy to set them up
    Given a board with Langy enabled and the member may start a conversation
    And a project that has never received a trace
    When two or more of its widgets show no data
    Then the board says how many widgets have no data and offers "Ask Langy to set this up"
    And it drafts a prompt naming those widgets, ready to send and not sent
    And with one empty widget, without Langy, or in a project that has received traces, the board offers no such button
    # A quiet period is not a setup step (AC13)
    # Evidence: a new project's board with the banner and Langy's drafted prompt

  @unit @integration
  Scenario: AC217 Needs model
    Given an evaluations widget whose query reads a model column no row carries
    Then it shows "Needs model"
    And it reads "Choose a model in the evaluator's settings."

  @unit
  Scenario: AC14 Reviewer thumbs are named as reviewer thumbs
    Given a template widget that reads thumbs from the annotations table
    Then its name, summary, subtitle and labels say the thumbs come from reviewers in LangWatch
    And none of them call those thumbs feedback from users
    # Decision: the Flight Deck's "User feedback" title stays, as dashboards-v1 AC4 pins it;
    # its empty face no longer says the thumbs come from users

  # ---------------------------------------------------------------------------
  # The catalogue
  # ---------------------------------------------------------------------------

  @unit
  Scenario: AC15 Every widget answers a question from the question tree
    Given the dashboards catalogue
    Then every widget names the tree question it answers and the data it needs
    And every template lists only widgets from the catalogue, none of them twice

  @unit
  Scenario: AC15b A project's preloaded boards never repeat a widget
    Given an agent kind
    When its preloaded templates are resolved for that kind
    Then no widget appears on more than one of those boards

  @unit
  Scenario: AC15c The prototype's boards are the starter set, under the My agent at a glance name
    Given the dashboards catalogue
    Then the default template is named "My agent at a glance" and every application agent kind
      gets it preloaded, adapted to that kind where it has widgets of its own for it
    And coding agents get the six personal boards preloaded instead
    And the library's own templates are in the gallery only
    # Decision (2026-10-07): "Flight deck" is the org-wide board, future scope
    # Owner, 2026-11-24: templates are renamed in plain words; "Agent health" is now "My agent at a glance"

  @unit @integration
  Scenario: AC16 The picker offers every catalogue widget that has code, most asked-about first
    Given the picker is open on a board with "All" picked
    Then every built widget is in one list, ranked by how many teams ask that question, so
      "Is my agent doing its job?" comes first and the categories are mixed
    And each row shows its question, what it shows, and a small tag naming its branch of the question tree
    And picking one stores it on the board under that question, as AC12 describes
    # Decision (2026-10-07): a catalogue widget without code is not listed at all
    # Owner, 2026-11-24: the list is ranked by what customers need most, not grouped by category

  @unit
  Scenario: AC17 Only what is built is offered
    Given the "Add a widget" picker or the templates finder is open
    Then the picker lists only widgets with code, and the finder only templates whose every widget has code
    And the gallery still holds every catalogue template, a coming-soon one saying how many of its widgets are built

  @unit
  Scenario: AC18 Every widget and template carries a default Langy prompt
    Given the dashboards catalogue
    Then every widget has a prompt that asks its own question over the dashboard period
    And every template has a report prompt that asks each of its widgets' questions
    # Langy drafts the widget's prompt when it is picked (AC12); the template's report prompt is drafted on create next

  # ---------------------------------------------------------------------------
  # Flight Deck cockpit and Running costs widgets, from the prototype's cards
  # ---------------------------------------------------------------------------

  @unit
  Scenario: AC20 Flight Deck: This period sets four figures against the period before
    Given the "This period" widget on a board
    Then it shows the share of ended conversations that were resolved and the conversations
    And it shows the share of checks passing and the AI cost per resolved conversation
    And each figure shows its change from the equally long period before
    And checks leave out guardrails and the outcome judge
    And without outcomes the resolved figure says it is not measured and offers to add a judge

  @unit
  Scenario: AC21 Flight Deck: An outcome is the outcome judge's label or the outcome a trace sends
    Given a conversation whose last trace the "Conversation Outcome Judge" labelled
    And another whose last trace sends "outcome" in its metadata
    Then the cockpit and cost widgets count each conversation once, the sent outcome first
    And the outcome is dated by its trace, not by when the judge ran
    # Decision: the judge name is the dev seed's; a project's own judge needs the same name

  @unit
  Scenario: AC22 Flight Deck: Needs attention names the one problem to look at first
    Given the "Needs attention" widget on a board
    Then it names the customer or topic whose pass rate fell most, beyond noise
    And failing that, the failure reason that grew most
    And failing that, a judge whose verdicts drifted from the reviewers' thumbs
    And failing that, the step whose errors most often reach the user
    And it says "Nothing got worse in this period." when none of them holds
    And the card shows the problem and its figure, and the sentence that explains it is its hover

  @unit
  Scenario: AC23 Flight Deck: Top request my agent cannot serve names a topic, a count and an example
    Given conversations that ended as a capability gap in the period
    Then the widget names the topic with the most of them, how many, and one request with its trace

  @unit
  Scenario: AC24 Flight Deck: An outcome widget tells a quiet period from a missing judge
    Given an outcome widget with no outcomes in the board's period
    When the project sent an outcome in the last 90 days
    Then the widget says there were no outcomes in this period
    When it never did
    Then the widget says how to send outcomes and offers to add a judge

  @unit
  Scenario: AC25 Flight Deck: Resolved per day marks model and prompt changes
    Given the resolved-per-day widget on a board
    Then it draws the conversations resolved per bucket and their share of those that ended
    And it marks each model and prompt version first seen in the period on its bucket

  @unit
  Scenario: AC26 Flight Deck: Task success is the share of calls that got the job done, per language
    Given a voice agent's calls with an outcome
    Then the widget shows, per language from the trace metadata, the share that were resolved
    And calls without an outcome are left out

  @unit
  Scenario: AC27 Flight Deck: Accepted, edited or regenerated reads each output's action
    Given traces that send "output_action" in their metadata
    Then the widget shows per bucket the share accepted, edited, regenerated and ignored
    # Missing in LangWatch: a first-class output action event; the metadata key is the dev seed's

  @unit
  Scenario: AC28 Running costs: Spend shows the period, the cost per success and the month forecast
    Given the "Spend" widget on a board
    Then it shows trace and evaluator cost against the period before
    And it shows the cost per resolved conversation
    And it shows the month to date run on to month end at the pace of the last 7 days,
      counting only the days that had traces
    # Missing in LangWatch: a project budget, so the prototype's budget figure is not shown

  @unit
  Scenario: AC29 Running costs: Production vs testing splits spend by where it came from
    Given the "Production vs testing" widget on a board
    Then it splits spend per bucket by trace origin into production, evaluations, simulations and experiments
    And evaluator runs count as evaluations
    And it shows the share of the spend that is test traffic as one figure, with no sentence

  @unit
  Scenario: AC29b Running costs: the testing share counts only the rows that are tests
    # Why: the headline read "2% of AI spend goes on testing" while every test row was 0%; the 2%
    # was the Other row, counted as testing because testing was all spend outside your app (2026-11-24).
    Given the "Production vs testing" widget with spend on your app, automatic checks, simulated tests, the playground and workflows, and other sources
    Then the headline's share counts automatic checks, simulated tests, and the playground and workflows only
    And neither your app nor the Other row counts as testing
    And the chart keeps a readable height above its rows of sources

  @unit
  Scenario: AC30 Running costs: Wasted spend counts each production trace once
    Given the "Wasted spend" widget on a board
    Then a trace whose root span failed counts its whole cost as failed
    And a trace that called one tool three times or more counts its share of repeated spans
    And a trace that recovered counts each failed LLM call at its successful calls' price
    And the widget shows the total as a share of production spend

  @unit
  Scenario: AC31 Running costs: Cost per call shows speech as not priced
    Given the "Cost per call with speech vendors" widget on a board
    Then it shows the LLM cost per call from production traces
    And it shows speech as not priced, since LangWatch has no speech vendor rates

  @unit
  Scenario: AC32 Running costs: Cost per document is production cost per production trace
    Given the "Cost per document" widget on a board
    Then it shows the cost per document overall and per model, with model changes marked
    And it shows the second half of the period against the first, and the cheapest model

  # ---------------------------------------------------------------------------
  # Answer quality and What users ask widgets
  # ---------------------------------------------------------------------------

  @unit
  Scenario: AC40 Answer quality: How conversations ended reads the app's outcome first, then the judge
    Given the "How conversations ended" widget
    Then its queries take the outcome from the trace's "metadata.outcome" when the app sends one
    And otherwise from the label of the "Conversation Outcome Judge" evaluation on that trace
    And it charts the share of closed conversations misunderstood, not doable, refused and handed to a person per bucket
    And it lists the top 5 reasons with their share against the period before

  @unit
  Scenario: AC41 Answer quality: Unanswered, by topic is the refused share of closed conversations per topic
    Given the "Unanswered, by topic" widget
    Then it ranks topics by the share of their closed conversations with the outcome "refusal"
    And it shows the share over all closed conversations and its line per bucket

  @unit
  Scenario: AC42 Answer quality: Judges vs reviewers scores agreement per week from reviewer thumbs
    Given the "Judges vs reviewers" widget
    Then it pairs each evaluator's pass or fail with the reviewer thumbs on the same trace from the annotations view
    And it charts Cohen's kappa per evaluator per week against a 0.8 target
    And without reviewer thumbs it shows the setup step for reviewer annotations

  @unit
  Scenario: AC43 Answer quality: To review lists failed checks from the last 3 days with one random audit
    Given the "To review" widget
    Then it lists up to 4 traces a check failed in the last 3 days of the period, each with the check's reason
    And it adds one trace every check passed, picked without regard to its verdicts

  @unit
  Scenario: AC44 Answer quality: Retrieval or generation splits failed searches by cause
    Given the "Retrieval or generation" widget
    Then a failed trace that searched counts once: as "search found nothing" when a retrieval span returned no contexts
    And otherwise as an error when a span errored, else as a wrong answer when a check failed

  @unit
  Scenario: AC45 Answer quality: Empty retrieval rate counts questions whose search returned nothing
    Given the "Empty retrieval rate" widget
    Then it divides traces with a retrieval span that returned no contexts by traces with a retrieval span, per bucket

  @unit
  Scenario: AC46 What users ask: Requests my agent cannot serve counts capability gaps per topic
    Given the "Requests my agent cannot serve" widget
    Then it counts closed conversations with the outcome "capability_gap" per topic, with the most common reason

  @unit
  Scenario: AC47 What users ask: Rising and new topics compares topic shares with the period before
    Given the "Rising and new topics" widget
    Then it compares each topic's share of traces in the period with the equally long period before
    And it marks a topic with no traces in the period before as new
    And with no traces in the period before it says there is nothing to compare with

  @unit
  Scenario: AC48 What users ask: Topics people ask about shows volume, success and cannot-do per topic
    Given the "Topics people ask about" widget
    Then it shows per topic its traces, the resolved share of its closed conversations and its capability gaps
    And without judged outcomes it shows the checks' pass rate instead, under its own header

  @unit
  Scenario: AC49 What users ask: Asked again shows misread conversations and returning users
    Given the "Asked again" widget
    Then it charts the share of closed conversations with the outcome "misunderstood" per bucket
    And it shows the share of people active in the period who were also active in the period before

  # ---------------------------------------------------------------------------
  # Where my agent breaks, and Release check
  # ---------------------------------------------------------------------------

  @unit
  Scenario: AC60 Where my agent breaks: errors per day are split by what failed first, with changes marked
    Given the "up-errors" widget
    Then it counts traces with an error per bucket, named by the error type, else the first step below the root that failed
    And it draws the error rate of all traces as a line
    And it marks each prompt version and each newly used model in the period on the time axis
    # Decision: LangWatch records no deploys, so deploys are not marked

  @integration
  Scenario: AC216 Change markers
    Given Errors per day, Wrong tool rate, Conversations resolved per day and Cost per document at 1280 px and at the narrowest card width, with markers 1 day apart
    Then no marker label is drawn on the plot or past the right axis
    And every tick label on a right axis fits inside the card, "100.0%" included
    And hovering a marker shows its readable name, never a raw id
    And the "Span data from" note sits clear of the x-axis and the legend
    And the note is in the card's footer row, after the chart's body, which clips a chart taller than its room
    # Evidence: haven screenshots at both widths

  @unit
  Scenario: AC61 Where my agent breaks: failing steps show the failures that reached the user
    Given the "up-where-fails" widget
    Then it lists the steps below the root with their calls, failures and recovered failures
    And a failure counts as recovered when the span above it still ended without an error
    And the steps are ordered by the failures that reached the user

  @unit
  Scenario: AC61b Where my agent breaks: a top-level span with nothing below it is a step
    Given the "up-where-fails" and "tools-error-rate" widgets
    And a trace whose spans are not nested, such as a trace of one span
    Then each top-level span with no span below it counts as a step
    And its failure counts as reaching the user
    # Fix 2026-10-08: traces with no child spans made the widget say "No spans in this period"

  # ---------------------------------------------------------------------------
  # Why: "Missing on 31%: 31% of what? Not all traces are LLM traces", and the card gave no action
  # (owner, 2026-11-24). How: each field counts against the requests it applies to, chat fields
  # show only for chat agents, and each gap carries its own Langy ask and links.

  @unit
  Scenario: AC166 Can I trust my numbers?: data health names each missing field and what it unlocks
    Given the "data-health" widget
    Then it shows how many requests in the period carry a model name, cost, conversation id, user id, customer or labels and an outcome
    And each field it reads is a filter, so a missing field shows as a gap on the card, never as a setup view
    And its hover on a field lists the cards that read it, by their question
    And when every field is on every request it says "Your agent sends everything the dashboards need" with a check, filling the card

  @unit
  Scenario: AC166b Data health: model name and cost count only the requests that call a model
    Given the "data-health" widget
    Then the model name row divides by the requests that call a model: a step LangWatch types as a model call, or a model name on the request
    And the cost row divides by the requests that name a model, and counts cost present only when the request has a cost and no step without a price
    And a missing cost is split into requests that sent no token counts and requests on a model with no price
    And requests that made no model call are left out of both rows, and the card says how many
    # Decision: no per-call model check, as span_metrics keeps no model; a request counts as named when its Models list is not empty

  @unit
  Scenario: AC166c Data health: conversation id and user id rows show only for chat agents
    Given the "data-health" widget
    When 5% or more of the period's requests carry a conversation id or a user id
    Then the conversation id and user id rows show under "Chat agents" and are scored
    And otherwise they show under the optional rows, never red, with a line on when to send them
    And customer or labels and how it ended are always optional, with no bar and never red
    And a required row is red under 90%, orange from 90% and green from 99%
    # Decision: a board does not know its agent kind, so the 5% presence rule alone decides

  @unit
  Scenario: AC166d Data health: the headline names what is missing
    Given the "data-health" widget
    When one required row has a gap
    Then the headline names that field and its share, such as "Your agent does not send a conversation id on 31% of requests."
    When two or three required rows have gaps
    Then the headline names them, such as "Conversation id and user id are missing on 31% of requests"
    When more than three do
    Then it reads "Your agent's data is missing 4 things"
    When no required row has a gap but an optional one does
    Then it reads "Your agent sends everything the dashboards need" and "Sending 2 optional extras would add more answers."
    And when the same requests carry neither a conversation id nor a user id, one line says so above the rows
    And the widget reports its problem while any required row is red or orange

  @unit
  Scenario: AC166e Data health: each gap asks Langy its own question and links to the fix
    Given the "data-health" widget with a field missing on some requests, with Langy available
    Then the field's row offers "Ask Langy to add it", which drafts that field's own ask with the counts and the period
    And a conversation id, user id, customer or outcome row offers "Show me how", opening the metadata and labels docs page
    And a cost row with a model that has no price offers "Add a price for" that model, opening Settings, Model costs
    And a required row offers "Open an example", opening one request that misses the field

  @unit
  Scenario: AC167 Can I trust my numbers?: cost accuracy counts traces with a model but no price
    Given the "cost-accuracy" widget
    Then it shows the share of traces with a model that have a span with no price, per bucket
    And it lists the models with no price by the traces that used them
    And its info tip says traces stored before 7 October 2026 have no unpriced record
    And when nothing is unpriced it says "All costs priced" with a check, filling the card

  @unit
  Scenario: AC168 Can I trust my numbers?: noise is traffic that clearly comes from tests, staging and the like
    Given the "noise" widget
    Then a trace is noise when its origin is evaluation, simulation or playground
    Or when its span resource attribute deployment.environment, its metadata environment or a label names a test, staging or dev environment
    And it shows each source's traces, its share of traffic and its share of cost
    And it counts no health checks or duplicates
    And when nothing is noise it says "No test traffic" with a check, filling the card
    # Owner, 2026-10-08: noise is traffic that clearly comes from tests, staging and the like

  @unit
  Scenario: AC61c Board cards: a list card is as tall as its longest list
    Given the failing steps, the release verdict and the flaky tests widgets
    Then each is a list card the height of a table, beside the table it pairs with
    And it lists no more rows than that card holds: 3 failing steps, 4 changed scenarios, 5 flaky scenarios

  @unit
  Scenario: AC61d Where my agent breaks: a step's name is readable on a phone
    Given the "up-where-fails" widget on a screen 390px wide
    Then each step's whole name shows, on a second line when it is long, never cut at its end
    And at every width the row leaves out "times the user saw it", which its last column shows under "User saw it"
    And a card wide enough for both keeps them on one line

  @unit
  Scenario: AC62 Where my agent breaks: loops and retries are read from repeated spans
    Given the "up-loops" widget
    Then a trace has looped when it calls one tool 3 or more times with the same input
    And a trace has retried when a failed span is followed under the same parent by the same step, or by another model call
    And it shows those traces per bucket, their share of all traces, and the cost of the repeated calls
    And that cost reads as a lower bound, marked "+", when its sum is above 0 and a repeated span carries no cost

  @unit
  Scenario: AC62a Where my agent breaks: a trace that both loops and retries counts once in the share
    Given the "up-loops" widget
    When a trace both loops and retries, or repeats in two buckets
    Then the share of requests counts it once over the period, never above all requests
    And the bars still count it once for each kind and bucket it repeats in

  @unit
  Scenario: AC63 Where my agent breaks: tool error rate says how many tool errors the agent recovered
    Given the "tools-error-rate" widget
    Then it reads only tool spans
    And it shows the error rate over all tool calls, the share of errors recovered and the worst tool

  @unit
  Scenario: AC64 Where my agent breaks: wrong tool rate reads one named judge
    Given the "tools-wrong-tool" widget
    Then it reads the failures of the evaluator named "Tool choice" per bucket, with changes marked
    And with no results from that evaluator it names the evaluator it needs and shows the setup step

  @unit
  Scenario: AC65 Release check: the newest test run is compared with the runs before it
    Given the "ship-verdict" widget
    Then it compares the newest batch of scenario runs with every earlier batch of the same scenarios in the period
    And a scenario got worse only when its pass rate fell by more than its own flake rate
    And it shows the pass rates, the worse scenarios, the typical run time and the cost per run of both
    And the card face carries no ship or hold sentence
    # Decision: the scenario view does not name the target a run tested, so the newest batch stands in for the new version

  @unit
  Scenario: AC66 Release check: flaky tests show each scenario's last ten runs
    Given the "ship-flaky" widget
    Then it shows each scenario's last ten runs in the period, oldest first, as passes and fails
    And a scenario is flaky when it both passed and failed and its 95% interval does not place it above 90% or below 10%

  @unit
  Scenario: AC67 Release check: the last test runs are compared with a baseline
    Given the "ship-compare" widget
    Then it shows the last five runs of the suite that ran last, newest first
    And for each it shows scenarios passed, criteria met, cost per scenario and typical run time
    And each figure is coloured against the run before the newest
    # Decision: grader scores are left out until the scenario view exposes its evaluations

  @unit
  Scenario: AC68 Release check: production is compared before and after the newest change
    Given the "ship-rollout" widget
    Then it compares up to 7 days after the newest release, prompt or model change with the same days a week earlier
    And it shows the error rate, p95 response time and cost per trace on both sides
    And the checks passed after the change are reweighted to the topic mix before it
    And with no change in the period it says there is nothing to compare around

  @unit
  Scenario: AC69 Release check: models are compared from experiments that ran them side by side
    Given the "ship-models" widget
    Then it reads experiment runs with two or more targets, naming each target by its model
    And it shows pass rate, cost per test and p95 reply per model, best quality first

  @unit
  Scenario: AC70 Release check: the test set is weighted to the topic mix of real traffic
    Given the "rag-dataset-versions" widget
    Then it shows each recent run of the experiment that ran last, as run and weighted to production's topic shares
    And production leaves out traces LangWatch's own runs produced
    # Decision: datasets carry no version, so each run stands in for a test-set version

  @unit
  Scenario: AC71 Release check: field accuracy per test run reads two named evaluators
    Given the "ext-precision-recall" widget
    Then it shows the average scores of the evaluators named "Field precision" and "Field recall" for each of the last 12 experiment runs
    And with none of those results it names the evaluators it needs
    # Decision: no allowlisted page sets up experiments, so the experiment widgets show no setup button

  # ---------------------------------------------------------------------------
  # Boards preloaded for one agent kind
  # ---------------------------------------------------------------------------

  @unit
  Scenario: AC80 By customer: the board groups by the first key the traces carry
    Given a project whose traces carry a customer id, or a document type, language, team, flow,
      segment or topic in their metadata, or labels
    Then each per-customer widget groups the period's traces by the first of those keys any trace carries
    And it names the unit by that key, such as "customer" or "document type"
    And traces without that key are counted on their own "No customer" row
    # Decision: the keys are the ones the dashboards dev seed sends; a label groups by the first label

  @unit
  Scenario: AC80b By customer: no grouping key says what to send
    Given traces in the period, none carrying a customer id, labels or a grouping key in metadata
    Then the per-customer widgets say that no trace carries one, instead of an empty list

  @unit
  Scenario: AC81 By customer: conversations by customer with each one's share
    Then the widget lists the six customers with the most conversations and each one's share of all
    And it says how many more customers there are
    # A conversation is a thread; a trace without a thread is a conversation of one

  @unit
  Scenario: AC82 By customer: one row per customer with pass rate, the period before and AI cost
    Then each row shows conversations, the judged pass rate, the pass rate the period before,
      AI cost and cost per conversation
    And a pass rate from fewer than 30 judged answers shows "-"
    And the earlier pass rate turns red when the rate fell at least 2 points and beyond chance
    # Verdicts count at the time of the answer they judged, not when the judge ran

  @unit
  Scenario: AC83 By customer: pass rate on the newest prompt version against the one before
    Given a prompt version that first ran in the period, after another version
    Then the widget names both versions and the day the newest started
    And it lists each customer's pass rate on the old version and the new, those that fell first
    And with no new version in the period it says so
    # Decision: version against version over the period, not 7 fixed days around the change

  @unit
  Scenario: AC84 By customer: spend by customer, top six
    Then the widget ranks the six customers that cost the most, untagged traffic as its own row
    And it sums the rest as "and N more customers" with their cost

  @unit
  Scenario: AC85 Call quality: reply time by stage
    Given voice replies, traces with a speech to text or text to speech span
    Then the widget shows the slowest-5% reply time, the largest stage and its share of the reply
    And the stage that grew most from the first half of the period to the second
    And a line per stage over the period
    # Stages: "stt" spans, LLM spans, "tts" spans, summed per reply

  @unit
  Scenario: AC86 Call quality: calls not ended and repeated sentences
    Then the widget counts calls whose last turn ended in an error, per 1,000 calls
    And calls the "Repeated Sentence Check" failed, per 1,000 calls
    And without that check it asks for it instead of showing zero

  @unit
  Scenario: AC87 Field accuracy: accuracy per field and document type
    Given the "Field accuracy per field" check, which lists wrong fields as "Wrong: a, b"
    Then the widget shows each field's share of checked documents right, per document type and overall
    And a cell under 90% is red, and a cell from fewer than 30 documents is faint

  @unit
  Scenario: AC88 Field accuracy: share sent to human review
    Given documents whose metadata says sent_to_review, or whose outcome is a hand-over
    Then the widget shows the share sent to review, against the first half of the period
    And the document type sent most by share of its own documents
    And without either key it says what to send

  @unit
  Scenario: AC89 Outputs users keep: drop-off after generation
    Given outputs whose metadata reports output_action
    Then the widget counts generated, kept or edited, and accepted as is, with the drop at each step
    And it names the step with the biggest drop

  @unit
  Scenario: AC90 Risk sign-off: sign-off status
    Then the widget shows the share of traces the weakest guardrail checked,
      answers a guardrail flagged but did not block against the period before,
      and review items waiting against the start of the period
    And a figure that calls for action is red, and the card face carries no sign-off sentence
    # Thresholds are the prototype's; judge agreement with reviewers is not measured yet

  @unit
  Scenario: AC91 Risk sign-off: policy checks with their margin
    Then the widget shows each judge's pass rate with its 95% margin against a 90% minimum, lowest first
    And guardrails are not listed as policy checks

  @unit
  Scenario: AC92 Risk sign-off: review queue
    Then the widget shows annotation queue items that came in, were reviewed and wait,
      the typical wait, and the pending count over the period

  @unit
  Scenario: AC93 Risk sign-off: change log
    Then the widget lists prompt versions, new evaluators and changed online evaluations in the period,
      newest first, with when each happened

  # ---------------------------------------------------------------------------
  # Templates library
  # ---------------------------------------------------------------------------

  @integration
  Scenario: AC100b Templates library: the library is behind the dashboards gate
    Given the dashboards flag is off for the project
    When a member opens /[project]/dashboards/templates
    Then they see the not-found page

  @unit @integration
  Scenario: AC101 Templates library: All lists one template per job, most needed first
    Given the member opens the templates finder with no search and no filters
    Then they see "Dashboard templates" and a one-line introduction
    And every template that can be made today is listed once in one grid, with no category
      headings, ranked by how many teams need it, so "My agent at a glance" comes first and the
      categories are mixed
    And no template is listed twice for different agent kinds
    When the member picks a category
    Then that category's templates are listed under its heading, in the same order, the heading
      in its trunk's colour
    # Owner, 2026-11-24: "All" is ranked by what customers need most, not grouped by category

  # Owner, 2026-11-25: "there is yet another search bar that looks like it but this one is not
  # 'what do you want to know?', I don't like it I would just drop it".
  @integration
  Scenario: AC102 Templates library: the finder has no search box of its own
    Given the templates finder, or the templates on an empty board
    Then there is no template search box: "What do you want to know?" is the one search
    And the chips are the way to narrow the templates

  @unit @integration
  Scenario: AC103 Templates library: one category chip and one agent-type chip narrow the finder
    Given the category chips "All", Grow, Protect, Profit and Trust,
      and a chip for each agent type with something made for it
    When the member picks a category
    Then only that category's templates are listed
    And clicking the picked category again, or "All", clears it
    And there is no "Any agent" chip and no coding agent chip
    And each category counts the templates it would show

  @unit @integration
  Scenario: AC104 Templates library: the filters are kept in the address
    When the member picks a chip on the templates finder
    Then the address carries the category and the agent type
    And opening that address shows the same view

  @integration
  Scenario: AC105 Templates library: no match says so and offers to clear the filters
    Given filters that match no template
    Then the library says no template matches
    And clearing the filters shows every template again

  @integration
  Scenario: AC106 Templates library: a template creates a board for the whole project
    Then each card shows a preview, the name, the job and the number of widgets
    And "Add to this project" makes a board for the whole project, named after the template,
      opens it and drafts the template's report prompt in Langy, unsent

  @integration
  Scenario: AC107c Templates library: each card reads like the prototype's
    Given the templates finder
    Then each card shows, in order: the name, what the board is for, a short preview with
      the number of widgets in a pill over its bottom-right corner, then one footer row
    And the footer row holds "Add to this project" on the left, and on the right the agent type
      the template is made for, then the category as a coloured icon badge named by its hover
    And a card shows no status
    And the footer has one height on every card, so the buttons line up across a row
    # Owner, 2026-10-08: no empty space above the button
    And the cards fill the page's width: one to a row on a phone, up to three on a wide screen
    # Evidence: screenshot of the finder beside the prototype's gallery

  @unit @integration
  Scenario: AC107d Templates library: a card previews the template's real board
    Given a template with a captured image of its board
    Then its preview shows the top of that image in a short inset frame
    And a template without an image shows faint blocks, with no text, where its widgets sit on the board
    And a widget that is not built yet is sketched at the height a new widget takes on a board
    And the preview runs no query and cannot be focused

  @integration
  Scenario: AC107 Sidebar menu: each board offers its actions in order
    Given a member opens the "⋮" menu of a board in the sidebar
    Then they see Pin or Unpin, then Move up and Move down when it is pinned,
      a separator, Rename, Duplicate, a separator and Delete, each with its icon
    And Delete is in red
    And a From LangWatch board offers Pin or Unpin, the moves when pinned, and "Duplicate to edit"
    And there is no Share action anywhere; who sees a board is its scope (AC178)

  @integration
  Scenario: AC107b Sidebar menu: reorder is bounded by the Pinned list's ends
    Given a member opens the "⋮" menu of the first pinned board
    Then Move up is disabled
    When they open the "⋮" menu of the last pinned board
    Then Move down is disabled

  @integration
  Scenario: AC109 Sidebar menu: Duplicate copies the board and its widgets
    When the member picks Duplicate on a board
    Then a new board named "<name> copy" is made, pinned by nobody
    And every widget on the board is copied to it at the same place
    And the new board opens
    # Decision: no server procedure copies a board; the browser repeats the create and widget writes

  # ---------------------------------------------------------------------------
  # Dashboards page and favourites (langwatch/tasks#911)
  # ---------------------------------------------------------------------------

  @unit @integration
  Scenario: AC155 Move up and Move down reorder the member's pins
    Given the member has several pinned boards, some of them From LangWatch boards
    When the member picks Move up on a board in the sidebar
    Then that board swaps with the one above it and the new order is saved

  @unit @integration
  Scenario: AC155b Pins the section does not show keep their place in the pin order
    Given the member's pin order holds a pin the Pinned section does not show, such as My dashboard
    When the member moves a board in the Pinned section
    Then only the two boards that swapped change place
    And the pin it does not show keeps its position in the saved order

  @unit
  Scenario: AC156 No board is pinned unless the member pins it
    Given a member creates a board, duplicates one, or adds one from a template
    When the board is made
    Then it is pinned for nobody, its creator included
    # My dashboard is the one exception: it starts pinned for its maker (AC160b)
    # The LLM Ops sidebar's "+" pins its new board for its maker (product-sidebars.feature)

  @unit
  Scenario: AC157 Pins are per member
    Given one member pins a board
    When another member lists their pinned boards
    Then that board is not among them

  # ---------------------------------------------------------------------------
  # Board scope: Only me, Project, Organization (owner decisions, 2026-10-09).
  # A board belongs to one project and has a scope, as a prompt does. An
  # Organization board is one shared definition: in each project of the
  # organization it shows that project's data, with the reader's own permissions.
  # AC159 "No sharing control appears anywhere" is retired by these.
  # Not built: share links or pages, named people or groups, folders, and
  # boards that mix several projects.
  # ---------------------------------------------------------------------------

  @unit
  Scenario: AC170 Scope: a new board starts at Project and My dashboard at Only me
    When a member creates a board or adds one from a template
    Then its scope is Project, and the project it was made in owns it
    And a member's My dashboard is made with the scope Only me
    And a board made with a project credential has the scope Project
    # A board made in the create dialog will take the scope picked there
    # (dashboards-organization-area.feature).

  @unit @integration
  Scenario: AC171 Scope: an Only me board exists for its author alone
    Given a board its author set to Only me
    When another member of the project, or a project credential, lists the boards or the
      pinned boards, opens the board by its id, renames, deletes, pins or copies it,
      or reads, adds, edits, moves or deletes a widget on it
    Then every one of these answers as it does for a board that does not exist
    And the author lists it, opens it and edits it as before
    And a LangWatchQL query reads neither the board nor what is placed on it, for any caller:
      a query names no reader, so the "dashboards" and "custom_graphs" views leave them out

  @unit @integration
  Scenario: AC172 Scope: an Organization board is listed in every project of its organization
    Given a board its author set to Organization
    When a member with analytics:view lists the boards of another project of the same organization
    Then the board is listed there, marked as owned by the other project
    And a member who cannot open the owning project sees it listed with no project named
    And it opens there by its id, with its widgets, for a member and for a project credential
    And a project of another organization neither lists it nor opens it

  @unit @integration
  Scenario: AC173 Scope: an Organization board is read-only outside the project that owns it
    Given an Organization board opened in a project that does not own it
    When the reader renames it, describes it, deletes it, changes its scope,
      or adds, edits, moves or deletes a widget on it
    Then the server refuses each write and the board is unchanged
    And the same writes are accepted in the project that owns it
    And a member may pin it, and copy it into the project they are in

  @unit
  Scenario: AC174 Scope: only the author changes a board's scope
    Given a board made by one member
    When another member, a project administrator or a project credential changes its scope
    Then the server refuses with "dashboard_scope_author_only" and the scope is unchanged
    And a board with no recorded author keeps the scope Project
    And who may edit or delete a board is still the analytics permissions' to say

  @unit
  Scenario: AC175 Scope: any board can be set to Only me, My dashboard like any other
    Given a member with several boards of their own
    Then they can set every one of them to Only me, with no limit
    And they can set their My dashboard to Project or Organization, and back to Only me
    # This holds for the earlier per-project My dashboards. The personal My dashboard is Only me
    # and cannot be deleted (dashboards-organization-area.feature).

  @unit
  Scenario: AC176 Scope: a narrower scope keeps other members' pins
    Given a board other members pinned
    When its author sets it to Only me
    Then it leaves the other members' pinned lists
    And their pins come back when the author widens the scope again
    And a pin on an Organization board is one pin: it shows in every project that lists the board

  @unit @integration
  Scenario: AC177 Scope control: the board header shows the scope beside the title
    Given a board opened by its author in the project that owns it
    Then a control beside the title names the scope, "Only me", "Project" or "Organization",
      with a lock, people or building icon, as the prompt scope picker does
    When they open it
    Then it is titled "Scope" with "Who can see this dashboard.", and offers Only me "Only you",
      Project "Everyone in <project>" and Organization "Everyone in <organization>, in each of
      their projects", with a tick on the current one
    And a reader who is not the author sees the same value as a badge that cannot be opened,
      whose hover says only the person who made the dashboard can change its scope
    # A board homed outside LLM Ops will offer no Project (dashboards-organization-area.feature).

  @integration
  Scenario: AC178 Scope control: the sidebar menu offers the same three choices
    When the author opens the "⋮" menu of their board in the sidebar
    Then under "Scope" it offers Only me, Project and Organization with a tick on the current one
    And their My dashboard offers the same three
    And a board they did not make, or one another project owns, offers none
    # A board homed outside LLM Ops will offer Only me and Organization, and no Project
    # (dashboards-organization-area.feature).

  @unit @integration
  Scenario: AC179 Scope change: it asks first only when someone loses the board
    When the author sets a board to Only me that other members pinned
    Then a confirmation says how many other people pinned it before anything changes
    When the author lowers a board from Organization to Project or Only me
    Then a confirmation says the other projects will no longer see it
    And cancelling either leaves the scope as it was

  @unit @integration
  Scenario: AC180 Scope change: any other change is made at once and offers Undo
    When the author widens a board, or sets a board nobody else pinned to Only me
    Then the scope changes at once, with no confirmation
    And a note names the new audience and offers "Undo", which puts the scope back

  @unit @integration
  Scenario: AC181 Sidebar: scope marks and the organization's group
    Then an Only me board carries a small lock by its name and an Organization board a building
    And a Project board carries no mark
    And the Organization boards other projects own sit in their own group "From <organization>",
      by name, after Pinned and before From LangWatch, unless the member pinned them
    And with no such board there is no such group

  @unit @integration
  Scenario: AC182 Organization board: the Project chip says whose data it shows
    Given an Organization board homed in LLM Ops
    Then its header reads "Data from <project>", read-only, naming the project in view whose data is on screen
    And it offers no project to switch to; the LLM Ops top bar switches the project in view
    And a Project board's header reads "Data from <its own project>", read-only
    And an Organization board homed in Gateway or Governance names no project, since it reads the organization's data
    And with release_dashboards_organization_area off, an Organization board's header instead has a chip
      "Project <project>"; opening it lists the projects of the organization the reader can open,
      one to choose, with "Whose data this dashboard shows. One project at a time.", no
      "All projects", the owning project marked "owner" and a note on who edits it
    And choosing one opens the same board under that project, and a Project board has no such chip
    # Title kept for its bound tests; the chip became a read-only label (owner, 2026-11-23; D2,
    # dashboards-organization-area.feature).

  @integration
  Scenario: AC183 A board the reader may not open is not available
    Given the address of a board that was deleted, or that its author set to Only me
    When a member who is not its author opens it
    Then the page reads "This dashboard is not available" and "It was deleted, or the person who
      made it set its scope to Only me. If you need it, ask them to set it to Project."
    And it shows nothing of the board's name, description or widgets
    # That text holds with Dashboards in every product off. With it on, the page reads "This
    # dashboard was deleted or isn't shared with you." with "Back to Dashboards" (dashboards-organization-area.feature).

  @unit @integration
  Scenario: AC184 View-only: a board the reader cannot edit offers no edit control
    Given an Organization board opened in a project that does not own it,
      or any board opened by a member without analytics:update
    Then there is no "Add a widget", no add card, no widget menu action that edits, duplicates
      or deletes, and nothing can be moved or resized
    And the widget menu still offers "Copy widget id" and "Export CSV", which change nothing
    And the description cannot be edited, and the sidebar menu offers no Rename and no Delete
    And outside the owning project the header reads "<organization> · owned by <project>"
    # When the reader cannot read the owner, it will read "<organization> · owned by another
    # project" (dashboards-organization-area.feature).

  @integration
  Scenario: AC185 View-only: Duplicate to edit makes the reader's own copy
    Given a board the reader cannot edit, and a reader with analytics:create
    When they pick "Duplicate to edit" in the board's sidebar menu
    Then a copy with every widget is made in the project they are in, at the scope Project,
      with them as its author, and it opens
    And a reader without analytics:create is offered no copy
    And the board's header has no such button, as on a From LangWatch board
    # At a project address. In the library, see "Duplicate and Delete from the library"
    # (dashboards-organization-area.feature).

  @unit
  Scenario: AC186 Scope: the migration keeps today's audience
    Given the boards that exist before the scope column
    When the scope migration runs
    Then every board has the scope Project
    And the migration only adds: a column with a default, a nullable column and an index,
      the two columns in one statement on the table
    And it changes no row
    # No board made before this release has an author, so none is a member's own "My dashboard".
    # One made from this release on starts at Only me (AC170).

  @unit @integration
  Scenario: AC187 Scope: an alert or a scheduled report reads nothing from an Only me board
    Given a chart-builder graph on a board its author set to Only me
    When a member attaches a graph alert to that graph, or schedules a report on the graph or the board
    Then the alert is refused as it is for a graph the project does not have
    And the report is sent as it is for a board or a graph that does not exist: no chart, no title
    And the automations list names no such graph beside an alert that watches one
    And an alert or a report already there reads the graph again once the author widens the board
    # Automation has no reader at send time, so it stands where a project credential does (AC171).

  @integration
  Scenario: AC188 Scope: an Organization board of an archived project is listed nowhere
    Given an Organization board whose project was archived
    When a member of another project of the organization lists the boards, opens it by its id
      or reads their pinned boards
    Then it is in none of them, and their pin on it is kept but not listed
    And the archived project still reaches its own board

  @unit
  Scenario: AC189 Scope: board scope reaches only a project where Dashboards is switched on
    Given a project where Dashboards is switched off
    When a member or a project credential makes or deletes a Dashboards board there
    Then it is refused as dashboards_not_enabled, My dashboard included
    When a member or a project credential of that project lists or opens an Organization board
      another project owns
    Then every answer is the one a board that does not exist gets
    And the project that owns a board lists and opens it whether Dashboards is on there or not

  # Board scope over REST (owner, 2026-10-10). A key that names a person stands where that
  # person does; a key that names nobody stands where a project credential always stood.

  @unit
  Scenario: AC196 Scope: a key that names a person reads and writes as that person over REST
    Given a board its author set to Only me, with a widget on it
    When a REST call arrives with the author's own API key or access token
    Then it lists, reads and edits the widget placed on it
    When a REST call arrives with another person's key
    Then every route answers as it does for a board that does not exist
    # Why: a scheduled Langy run holds its person's key and must read that person's own board

  @unit
  Scenario: AC197 Scope: a key that names no person stands where a project credential does
    Given a legacy project key, a service key or the key of an unattended run
    When it calls a dashboards, graphs, widgets or saved charts route
    Then it reads Project boards, an Organization board by its id, and never an Only me board
    And a board it makes is a Reports board, with no recorded author and the scope Project
    And no REST route changes a board's scope, whichever key calls it

  # Dashboards and Analytics Reports keep their boards apart (owner, 2026-10-15). A Dashboards
  # board lives in DashboardsV2 with its widgets in DashboardWidget; a Reports board stays in
  # Dashboard with its charts in CustomGraph. The split migration copies each existing board by
  # what it holds and changes no Reports row, so a board made before it can sit in both areas,
  # under the same id. Its srcdoc rows left in CustomGraph are stale copies that only a delete in
  # Dashboards removes.

  @unit @integration
  Scenario: AC199 Split: Dashboards and Analytics Reports each list and open only their own boards
    Given a board that holds only charts made in Analytics Reports
    And a board that holds only widgets
    And a mixed board that holds widgets and a saved workbench chart
    When a member lists the boards or reads their pinned boards in the Dashboards area
    Then the board made in Analytics Reports is in neither list
    And opened by its Dashboards address it is not available, so no delete is offered there
    And the widgets board and the mixed board are listed, read from DashboardsV2
    When the member lists the boards in Analytics Reports
    Then the board made there and the mixed board are listed, read from Dashboard
    And the widgets board is not, since it holds no chart made in Reports

  @unit @integration
  Scenario: AC199b Split: a Dashboards delete removes the board and its stale copy, and keeps every Reports chart
    Given a mixed board, in both areas under one id, whose Reports chart carries an alert
      that has been sent
    When a member deletes the board from the Dashboards area
    Then its DashboardsV2 board, its DashboardWidget rows and the stars on it are deleted
    And its stale srcdoc rows in CustomGraph are deleted with it
    And the Reports board, its charts, their Trigger and their TriggerSent rows are unchanged
    When a member deletes from the Dashboards area a board that holds no chart made in Reports
    Then its stale Dashboard row is deleted too, so Reports does not list an empty copy
    When a member deletes from the Dashboards area the id of a board only Reports holds
    Then it is not available, and that board and its charts are kept

  @unit @integration
  Scenario: AC199c Legacy board: Langy saves a chart only onto a board made in Analytics Reports
    Given a board made in Analytics Reports, a Dashboards board copied from an empty one
      and a Dashboards board holding widgets
    When a member opens "Save to dashboard" on a chart Langy drew
    Then only the Reports list is offered: the board made in Analytics Reports, with "New dashboard"
    And no Dashboards board is offered, since a builder chart has no place on one

  @unit @integration
  Scenario: AC199d Split: a Reports delete leaves the Dashboards area unchanged
    Given a mixed board, in both areas under one id, with widgets and stars in Dashboards
    And a board made in Analytics Reports
    When a member deletes either board from Analytics Reports
    Then the Dashboard row and its charts are deleted, as before
    And every DashboardsV2, DashboardWidget and DashboardFavourite row is unchanged,
      the mixed board's Dashboards copy included

  @integration
  Scenario: AC199e Split: each existing board lands in Dashboards, Reports or both by what it holds
    Given boards made before the split, one of each class below
    When the split migration runs
    Then each lands as follows:
      | the board holds                                                   | Dashboards | Reports |
      | widgets only                                                      | yes        | no      |
      | charts made in Reports only (builder)                             | no         | yes     |
      | saved workbench charts only                                       | no         | yes     |
      | widgets and a chart made in Reports                               | yes        | yes     |
      | charts made in Reports and a star                                 | yes        | yes     |
      | nothing, and a star                                               | yes        | no      |
      | nothing, at Only me                                               | yes        | no      |
      | nothing, with an author, in a project with a widget or a star     | yes        | no      |
      | nothing, with an author, in a project with neither                | no         | yes     |
      | nothing, with no author and no Dashboards sign                    | no         | yes     |
    And a description, a scope other than Project or an organization counts as a star does
    And every widget is copied to DashboardWidget, placed or not, and no chart made in Reports is
    And no Dashboard or CustomGraph row is changed or deleted
    When it runs a second time
    Then nothing changes: a copy edited since is kept as it is and no row is added
    # "Reports: no" means Reports hides it: it is in DashboardsV2 and holds no chart made there.

  @integration
  Scenario: AC199f Split: a copied board and widget keep their ids
    Given a board and a widget made before the split, a star on the board, an insight pointing
      at the board and a daily schedule for it
    When the split migration copies them
    Then the DashboardsV2 board and the DashboardWidget keep the ids, fields and placement they had
    And the star, the insight and the schedule still name the board, with no row rewritten

  @unit
  Scenario: AC199h Split: the LangWatchQL views leave out the stale copies
    Given a stale srcdoc row in CustomGraph and a board in DashboardsV2 that holds no Reports chart
    When a member queries the custom_graphs or the dashboards view in LangWatchQL
    Then custom_graphs leaves out every srcdoc row
    And dashboards leaves out that board, and lists a mixed board once

  @unit
  Scenario: AC199i Split: a board made in Analytics Reports is not pinned and not Only me
    Given Dashboards is switched on for the project
    When a member makes a board in Analytics Reports, named "My dashboard" or not
    Then it is made at the scope Project with no pin
    And only a board made in the Dashboards area starts pinned and at Only me (AC160b, AC170)

  @unit
  Scenario: AC199j Split: a Reports write refuses the id of a board only Dashboards holds
    Given a board in DashboardsV2 whose legacy Dashboard row holds no chart made in Reports
    When any caller renames, deletes or reorders that id through Analytics Reports or its REST routes
    Then it is not available, as for a board that does not exist
    And opening the Reports area never lands on that board as its first board

  @unit
  Scenario: AC199k Split: a saved workbench chart is placed only on a Reports board
    Given a board made in Analytics Reports and a board only Dashboards holds
    When a member places a saved workbench chart on either
    Then the Reports board takes it
    And the Dashboards board is not available to it, as for a board that does not exist

  @unit @integration
  Scenario: AC199l Split: the public API reads Dashboards boards apart from the Reports boards
    Given a board made in Analytics Reports and a Dashboards board holding a widget
    And Dashboards is switched on for the API key's project
    When the key lists the boards at /api/v1/dashboards, with no project id in the path
    Then only the Dashboards board is listed, with its widget count and the address it opens at
    And reading the Reports board's id there is not found
    And /api/v1/analytics/reports lists only the Reports board
    When the key creates a widget at /api/v1/dashboards/{dashboardId}/widgets for either board
    Then the Dashboards board takes it, and the Reports board is not found
    When the CLI reads a board by id with only an API key, so no project is in scope
    Then it reads the board under the project the key belongs to

  @unit @integration
  Scenario: AC199m Split: Analytics Reports keeps another member's Only me board hidden
    Given a mixed board one member made at Only me before the split, holding a chart made in Reports
      and a saved workbench chart
    When another member or a project credential lists, opens or writes the Reports boards, their
      charts or the saved workbench charts
    Then that board and its charts are not there, as for a board that does not exist
    And the member who made it lists, opens and writes it as before
    And once that member is erased the board is there for nobody

  @integration
  Scenario: AC199n Split: the public API creates, renames and deletes Dashboards boards
    Given an API key with analytics:create, analytics:update and analytics:delete
    And Dashboards is switched on for the key's project
    When it creates a board at /api/v1/dashboards
    Then it answers 201 with the board, the board is listed with no widgets and no author
    When the key renames the board at /api/v1/dashboards/{dashboardId}
    Then it answers with the new name
    When the key deletes the board
    Then it answers with the board's id and name, and the board and its widgets are gone
    And reading or deleting the board again is not found
    And deleting a Reports board, another project's board or a member's Only me board is not found

  @integration
  Scenario: AC199o Split: a member's REST create follows the board scope rules
    Given a member signed in with analytics:create
    When they create a board named "My dashboard" at /api/v1/dashboards
    Then they are recorded as its author, it is at Only me and it is pinned for them

  @integration
  Scenario: AC199p Split: a board's widgets are a sub-resource of the board
    Given a Dashboards board holding a widget, and a second Dashboards board
    When an API key lists /api/v1/dashboards/{dashboardId}/widgets
    Then only the widgets on that board are listed
    When the key creates a widget at /api/v1/dashboards/{dashboardId}/widgets
    Then it answers 201 with the widget, placed on that board
    And the key reads, updates and deletes it at /api/v1/dashboards/{dashboardId}/widgets/{widgetId}
    And a widget read, updated or deleted through the other board's path is not found
    And a Langy session key deleting it through the other board's path is shown no card for it
    And a widget created under a Reports board, another project's board or a missing board is
      refused with dashboard_not_found

  @integration
  Scenario: AC199q Split: /api/v1/dashboards is not there while Dashboards is off
    Given Dashboards is switched off for the API key's project
    When the key calls any /api/v1/dashboards route, its widget routes included
    Then it answers 404, and nothing is read or written
    And a Langy session key deleting a board or a widget there gets the same 404, before any
      confirmation card is shown or any board name is read

  @integration
  Scenario: Split: /api/v1/dashboards stays shut when the Dashboards flag cannot be read
    Given a Dashboards board, and the release_dashboards lookup for the key's project fails
    When the key calls /api/v1/dashboards or /api/dashboards, a board and its widgets included
    Then each answers an error, 404 or 5xx, and never a Dashboards board

  @integration
  Scenario: AC199r Split: the Reports boards answer at /api/v1/analytics/reports
    Given an API key whose project holds a board made in Analytics Reports
    When it lists, creates, reorders, reads, renames or deletes Reports boards at
      /api/v1/analytics/reports
    Then they answer as /api/v1/dashboards did before Dashboards took that path, whether
      Dashboards is on or off
    And every answer carries Deprecation true and a successor-version Link to /api/v1/dashboards
    And the published document marks each of those operations deprecated
    And POST /api/v1/analytics still answers the timeseries query, with no Deprecation header
    And the project-path dashboards read carries no Deprecation header

  @integration
  Scenario: AC199u Split: /api/v1/dashboards answers by the API version the caller names
    Given a board made in Analytics Reports and a Dashboards board, with Dashboards switched on
    When a key lists /api/v1/dashboards naming no version, or X-API-Version 2026-10-26
    Then the Dashboards board is listed, as the Dashboards API answers it
    When the key names X-API-Version 2026-08-07, or calls /api/v1/dashboards/2026-08-07
    Then it answers 404, as for a date before the Dashboards API existed, and lists no board
    And the Reports boards answer only at /api/v1/analytics/reports
    When the key names an X-API-Version that is not a real date
    Then it answers 400 invalid_api_version

  @integration
  Scenario: AC199v Split: /api/dashboards answers as /api/v1/dashboards, deprecated
    Given a Dashboards board, with Dashboards switched on
    When a key calls /api/dashboards, its dated and latest addresses or its widget routes
    Then each answers as the same /api/v1/dashboards address does
    And each answer carries Deprecation true and a successor-version Link to /api/v1/dashboards
    And so does its 404 while Dashboards is switched off
    And no /api/v1/dashboards answer carries a Deprecation header

  @unit
  Scenario: AC199s Split: the CLI and MCP manage Dashboards boards at /api/v1/dashboards
    Given the langwatch CLI and the LangWatch MCP server
    Then `langwatch dashboard` lists, reads, creates, renames and deletes dashboards over
      /api/v1/dashboards
    And `langwatch dashboard widget` lists, adds, reads, updates and deletes a dashboard's widgets
    And the MCP tools list_dashboards, get_dashboard, create_dashboard, rename_dashboard,
      delete_dashboard and list_dashboard_widgets do the same, naming the dashboard dashboardId
    And `langwatch analytics-report` and the platform_*_analytics_report(s) MCP tools manage
      Analytics Reports over /api/v1/analytics/reports
    When the CLI or the MCP `list_dashboards` tool lists dashboards
    Then it reads /api/v1/dashboards, and only that path
    And a failure there, a 404 while Dashboards is off included, is reported as it is, with no
      second request

  @unit
  Scenario: AC199w Names: the SDKs call the Dashboards API dashboards and the Reports API analytics reports
    Given the TypeScript and Python SDKs
    Then `client.dashboards` and `langwatch.dashboards` manage Dashboards over /api/v1/dashboards,
      naming the dashboard dashboardId and dashboard_id
    And `client.analyticsReports` and `langwatch.analytics_reports` manage Analytics Reports over
      /api/v1/analytics/reports
    And neither SDK has a `boards` name: `client.boards` and `langwatch.boards` are gone

  @unit
  Scenario: AC199x Names: the CLI has one dashboard tree and no old command names
    Given the langwatch CLI
    Then `langwatch dashboard` manages the Dashboards, with their widgets under
      `langwatch dashboard widget`
    And `langwatch analytics-report` manages the Analytics Reports
    And there is no `langwatch dashboards`, `langwatch dashboard-widget` or
      `langwatch analytics-reports` command

  @integration
  Scenario: AC199y Names: the project-path dashboards read answers at /analytics/dashboards
    Given a Dashboards board, with Dashboards switched on
    When an API key lists /api/v1/projects/{projectId}/analytics/dashboards or reads one by its id
    Then it answers with the board, as /analytics/boards did, and carries no Deprecation header
    And /api/v1/projects/{projectId}/analytics/boards answers the same, with Deprecation true and
      a successor-version Link to the /analytics/dashboards path
    And the published document marks the /analytics/boards operations deprecated

  @unit
  Scenario: AC199z Names: Langy opens a Dashboards board in Dashboards and a report in Analytics Reports
    Given Langy ran `langwatch dashboard` or `langwatch analytics-report` and shows its card
    When the card links a dashboard by its id
    Then a Dashboards dashboard opens at /<project>/dashboards/<id>
    And an Analytics Report, a custom graph or a saved chart opens at
      /<project>/analytics/reports?dashboard=<id>, labelled Open in Analytics Reports

  @unit
  Scenario: AC199t The MCP widget tools use only the board routes
    Given the MCP tools `add_dashboard_widget` and `update_dashboard_widget`
    Then they create and change the widget under /api/v1/dashboards/{dashboardId}/widgets, and
      call no other path
    And a 404 there is refused naming the dashboard id, and any other failure is reported as it is

  # ---------------------------------------------------------------------------
  # Sidebar, My dashboard, From LangWatch and the ask bar (langwatch/tasks#911)
  # ---------------------------------------------------------------------------

  @integration
  Scenario: AC160 The dashboards area lands on My dashboard
    Given a member with analytics:view who has a board named "My dashboard"
    When they open /[project]/dashboards
    Then their My dashboard opens in place of the area
    And there is no All dashboards page

  @integration
  Scenario: AC160b A member with no My dashboard gets one made, pinned for them
    Given a member with no board named "My dashboard"
    When they open /[project]/dashboards
    Then one "My dashboard" is made for them and opens
    And it is in their Pinned list, stored as their star, and in nobody else's
    And its scope is Only me, so the server lists it for nobody else (AC170, AC171)
    # Existing members' My dashboards get the same star once, by migration: favourites had not
    # shipped, so none of them could have unpinned one

  # A Lite Member seat reads boards but holds no analytics:create, so it cannot make one.
  @integration
  Scenario: AC160f A member who cannot make boards lands on a board the project lists
    Given a member with analytics:view but not analytics:create, and no My dashboard
    And the project lists the board "Weekly review"
    When they open /[project]/dashboards
    Then "Weekly review" opens
    And no board is made, so no access refusal shows

  # An organization board is listed beside the project's own, so it is a board they can open.
  @integration
  Scenario: AC160e A member who cannot make boards lands on an organization board listed
    Given a member with analytics:view but not analytics:create, and no My dashboard
    And the project has no board of its own but lists the organization board "Company costs"
    When they open /[project]/dashboards
    Then "Company costs" opens
    And no board is made

  # The From LangWatch boards read every project's data, so a reader always has one to open.
  @integration
  Scenario: AC160d A member who cannot make boards, in a project with none, lands on a From LangWatch board
    Given a member with analytics:view but not analytics:create, and no My dashboard
    And the project lists no board
    When they open /[project]/dashboards
    Then "Ready to ship?", the first From LangWatch board, opens
    And no board is made, and no "no dashboards" page shows

  @integration
  Scenario: AC160g A member who cannot make boards and has none listed sees no empty Your dashboards heading
    Given a member with analytics:view but not analytics:create
    And the project lists no board of its own
    When they look at the Dashboards sidebar
    Then there is no "Your dashboards" heading and no "+"
    And From LangWatch is still listed

  @unit
  Scenario: AC160c A member who unpins My dashboard keeps it unpinned
    Given a member's My dashboard is pinned
    When they unpin it
    Then it stays unpinned, also after they open Dashboards again

  @unit @integration
  Scenario: AC161 The sidebar lists Your dashboards, Pinned and From LangWatch in order
    When the member looks at the Dashboards sidebar
    Then they see "Your dashboards" with a "+", then Pinned, then From LangWatch
    And From LangWatch holds "Ready to ship?", "Fix missing data" and "Errors and failures"
    And the sidebar has no Browse templates item; a new board offers the templates

  @unit @integration
  Scenario: AC161b Your dashboards: My dashboard first, then the team's unpinned boards by name
    Then the member's My dashboard comes first
    And the project's other boards follow by name, leaving out pinned ones
    And another member's My dashboard is listed only once its author widened its scope (AC175)

  @unit @integration
  Scenario: AC161c Pinned shows only when the member has pins, in their own order
    Given the member has pinned boards and From LangWatch boards
    Then Pinned lists each once, in the member's order, and they leave their own group
    And with no pins there is no Pinned group

  @integration
  Scenario: AC162 The '+' on Your dashboards opens a new board without storing it
    When the member presses "+" by "Your dashboards"
    Then a new blank board opens at "/dashboards/new", with no menu in between
    And it is named "Untitled dashboard <n>" and listed under "Your dashboards" while it is open
    And the new board offers "Or start from a template"
    But no dashboard is stored yet

  # v4: with the organization's Dashboards area on, the dialog's Create stores at once, so AC162b
  # to AC162l hold only where a new board still opens unsaved (dashboards-v4.feature, item 6).
  @integration
  Scenario: AC162h The product sidebar lists the new board while it is open
    Given the member opened a new board in a project
    When the project's sidebar shows its Dashboards section
    Then the new board is listed first, by its current name, as the page in view
    And an unnamed new board is listed as "Untitled dashboard <n>"
    And once it is stored, or the member leaves it unedited, that row is gone

  # Owner, 2026-11-25: "when i hover on the menu the ... are not there ... still i wish i could
  # remove it already".
  @integration
  Scenario: AC162k The new board's sidebar row has its menu before it is stored
    Given the member opened a new board in a project
    When they hover its sidebar row
    Then its "⋮" shows, offering Rename and Delete
    And Rename stores the board under the new name (AC162d)
    And Delete throws the new board away without storing anything, and leaves for the project's dashboards

  # v4 (dashboards-v4.feature, item 6): the dialog's Create stores the board at once.
  @integration
  Scenario: AC162i A product sidebar's '+' in a project opens the new board in that project
    Given the member is in a project where they may create dashboards
    When they press "+" in the LLM Ops sidebar's Dashboards section, choose "New dashboard" and create a board in the dialog
    Then it is stored at once and opens at its own address in that project's LLM Ops chrome, under the name they typed
    And the project's sidebar lists it as the page in view
    And a "+" in another product's sidebar stores it at once too, and it opens in that product's chrome at the board's own address
    And an unnamed new board is offered the first "Untitled dashboard <n>" no listed board has, as the dialog offers it

  @integration
  Scenario: AC162b Leaving a new board unedited stores nothing
    Given the member opened a new board with "+"
    When they go to another page without editing it
    Then no dashboard is stored and none is left in the sidebar

  @integration
  Scenario: AC162c A new board's first widget stores it once
    Given the member opened a new board with "+"
    When they add a widget, or press Save again while it is being stored
    Then exactly one dashboard is stored, holding the widget once
    And the address becomes the stored board's without a page reload or a new history entry

  @integration
  Scenario: AC162d Renaming, describing or pinning a new board stores it with that edit
    Given the member opened a new board with "+"
    When they rename it from its sidebar row, describe it, pin it or pick its scope
    Then one dashboard is stored with that name, description, pin or scope

  @unit
  Scenario: AC162e Asking Langy on a new board stores it first
    Given the member opened a new board with "+"
    When they ask Langy about it
    Then the board is stored first, and the ask names the stored board's id

  # Owner, 2026-11-25 (screen recording): a question typed into the bar of a new board opened
  # "Add a widget" again on the stored board, with Langy already answering behind it.
  @integration
  Scenario: AC162l A question asked from a new board's ask bar only goes to Langy
    Given the member opened a new board with "+"
    When they type a question in the ask bar's "Add a widget" and press Enter
    Then the board is stored and its address moves to it in place, with no "addBlock=open"
    And "Add a widget" stays closed, and Langy is asked the question

  @integration
  Scenario: AC162f A refused store keeps the new board open
    Given the member opened a new board with "+"
    When the server refuses to store it on the first edit
    Then they see why, the board stays open unsaved, and the next edit tries again

  @integration
  Scenario: AC162j Edits made while a new board is being stored land on it in the order made
    Given the member opened a new board with "+"
    When they add a widget and change the description while the board is being stored
    Then exactly one dashboard is stored, and it holds the widget and the new description
    And two descriptions given while it is being stored are written in the order given, so the last one is kept
    And a pin taken off while it is being stored is not written

  @integration
  Scenario: AC162g Opening the new board's address again starts a new unsaved board
    Given a new board was stored by its first edit
    When the member opens "/dashboards/new" again, by address or by reload
    Then a new unsaved board opens, and nothing is written to the stored one

  @integration
  Scenario: AC163 My dashboard cannot be deleted
    When the member opens the "⋮" menu of their My dashboard
    Then Delete is disabled and Rename is offered
    And its scope is not locked: the menu offers the three scope choices (AC178)

  # Teammate report, 2026-11-25: "I can't rename 'My dashboard'". A stored mark, not the name,
  # says whose My dashboard a board is, so a new name keeps it theirs.
  @integration
  Scenario: My dashboard can be renamed and stays the member's My dashboard
    Given a member's My dashboard
    When they rename it to "Team pulse" from its row menu
    Then "Team pulse" is still first in the sidebar and still cannot be deleted
    And /[project]/dashboards opens "Team pulse", and no new "My dashboard" is made

  @unit
  Scenario: My dashboards made before the mark are marked by a background step
    Given a member made boards named "My dashboard" before boards carried the mark
    When the upgrade's background step runs
    Then the first of them in each project is marked theirs, and a second run changes nothing
    And until it runs, that board is found by its name and creator, and Rename is not offered on it

  @integration
  Scenario: AC164 From LangWatch folds only when the member clicks it
    When the member clicks "From LangWatch"
    Then its boards fold away, and stay folded after a reload until it is clicked again

  @integration
  Scenario: From LangWatch: the heading's (i) says what these boards are
    Given the Dashboards sidebar shows the From LangWatch group
    When the member hovers over the (i) beside its heading, or moves keyboard focus to it
    Then it says "Dashboards LangWatch made for you. They improve over time. Change one and it
      becomes your own copy."
    And the heading and its fold control stay exactly where they were
    # Owner list, 2026-10-08; words changed on 2026-11-24, when a change began to make a copy

  @unit @integration
  Scenario: AC165 A pin can point at a From LangWatch board
    When the member pins a From LangWatch board
    Then it is listed under Pinned and is kept for them per project
    And a pin names either a stored board or a template, never both

  @integration
  Scenario: Boards: every board has the ask bar
    Given any stored or From LangWatch board
    Then "What do you want to know?" sits under the header
    And without Langy a stored board keeps it to find a widget, and a From LangWatch board has none unless the member may create dashboards

  # Owner, 2026-11-23: "templates should only be llm ops, not also on the dashboards page".
  # A board homed elsewhere shows no templates; an LLM Ops one shows them at "/dashboards/<id>" too
  # (dashboards-organization-area.feature, "Only an empty LLM Ops board offers templates").
  # Owner, 2026-11-25: "the untitled dashboard part below the search, until you add a first widget
  # or so should actually be just the view all templates page"; "if I created a new and started
  # from template I expected it to replace my current".
  @integration
  Scenario: Boards: every empty board shows one view
    Given an LLM Ops board with no widgets, opened in its project
    Then it shows the ask bar, the suggested questions, and under "Or start from a template"
      every template with the category and agent-type chips, as the templates finder lists them
    And there is no "View all templates" card and no template search box
    And once the board has a widget the templates are gone

  @integration
  Scenario: Boards: a template used on an empty board fills that board
    Given an empty LLM Ops board, stored or new
    When the member presses "Use this template" on a template's card
    Then the template's widgets land on this board, and no other dashboard is made
    And a board still named "Untitled dashboard <n>" takes the template's name
    And a board with no description takes the template's job
    And on a new board this is its first edit: it stores the board once (AC162c)
    And Langy drafts the template's report, unsent, as AC140 does
    And a template whose widgets cannot be added leaves the board empty, told why

  @integration
  Scenario: Boards: the suggested questions show in full at every width
    Given an empty board with Langy available
    Then each suggested question under the ask bar shows its whole text
    And at a narrow width they wrap onto more lines instead of scrolling or being cut at the edges
    # Owner list, 2026-10-08

  @integration
  Scenario: Boards: the ask bar opens its modal on a click, with the cursor in the modal
    Given the ask bar is a button that looks like a search field and never holds text
    When the member clicks it, or presses Enter or Space on it, on a stored board
    Then "Add a widget" opens at once with the cursor in its search
    And Langy is asked nothing
    # Owner, 2026-10-08: the bar opens the modal; it is not a search of its own

  @integration
  Scenario: Boards: no pin or pencil by the board title
    Then the board title has no pin and no rename pencil
    And a board is renamed by clicking its title, or by Rename in a library or sidebar row's menu

  # Owner, 2026-11-23: "I want to be able to click to edit the title of the dashboards on the
  # dashboard pages". Rename is offered by the rule the library and sidebar menus use.
  @integration
  Scenario: Boards: clicking the title renames the board
    Given a board of a project where the member holds analytics:update, their My dashboard included
    When they click the board's title
    Then the title becomes a field holding the name
    When they type a new name and press Enter, or leave the field
    Then the name, trimmed, is saved in the project that owns the board, a toast says "Dashboard renamed" and the title shows it
    And a blank or unchanged name saves nothing and shows the title again
    # Evidence: haven browser screenshots of the title, the field and the renamed title, light and dark, and the quoted boards.update input

  @integration
  Scenario: Boards: Escape cancels a rename from the title
    Given the member is renaming a board from its title
    When they press Escape
    Then the title shows the old name and nothing is saved
    # Evidence: a haven browser screenshot after Escape, and no boards.update call

  @integration
  Scenario: Boards: a reader who may not rename sees a plain title
    Given a board of a project where the member does not hold analytics:update
    Then its title is plain text, and clicking it edits nothing
    # Evidence: a haven browser screenshot of a view-only member's board title

  @integration
  Scenario: Boards: My dashboard has no description placeholder
    Given the member's My dashboard with no description
    Then it shows no "Add a description"
    And every other board without a description offers "Add a description"

  # Owner, 2026-11-24: "we should always give users full options, and just ask 'this is a
  # langwatch maintained dashboard, are you sure you want to modify it' ... 'Yes, modify it'".
  @integration
  Scenario: From LangWatch: a template board is live and offers every edit
    Given a member who may create dashboards
    When the member opens /[project]/dashboards/curated/<template id>
    Then the template's widgets run over the project's data, badged "From LangWatch", and nothing is stored
    And it offers what an own board does: "Add a widget", the title and description to click, and on each widget a drag handle, "Edit code" and "Delete"
    And its header offers "Use this template" and no "Duplicate to edit" button
    And an unknown template id shows the not-found page

  @integration
  Scenario: From LangWatch: a member who may not create dashboards gets no edit control
    Given a member who may not create dashboards
    When the member opens a From LangWatch board
    Then it has no "Add a widget" and no "Use this template", its title and description are plain text
    And each widget's menu holds only Export CSV, with no drag handle

  @unit @integration
  Scenario: From LangWatch: the first change asks before it makes the member's own copy
    Given a member who may create dashboards on a From LangWatch board
    When they rename it, change its description, press "Add a widget", move a widget, or pick a widget's "Edit code" or "Delete"
    Then "Modify a LangWatch dashboard?" says "This dashboard is maintained by LangWatch. If you change it, it becomes your own copy and stops getting LangWatch updates. You can add the original again from Templates at any time."
    And it offers "Cancel" and "Yes, modify it"
    And a blank or unchanged name or description asks nothing

  @integration
  Scenario: From LangWatch: Cancel changes nothing
    Given "Modify a LangWatch dashboard?" is open
    When the member presses "Cancel"
    Then the dialog closes, nothing is stored and the member stays on the unchanged board

  @unit @integration
  Scenario: From LangWatch: Yes, modify it makes the member's own copy and opens it on their change
    Given "Modify a LangWatch dashboard?" is open after a change
    When the member presses "Yes, modify it"
    Then a board with the template's name, numbered from 2 when taken, is made for the project with the template's widgets and description
    And a new name or description is saved on it, a deleted widget is left out, and a moved widget keeps where it was dropped
    And it opens, with "Add a widget" open after "Add a widget", and the widget's editor open after "Edit code"
    And "dashboards.created.dashboard" is sent with createdFrom "duplicate_curated" and the From LangWatch board's templateId

  # No state hides a From LangWatch board per member, so its entry stays where it is listed; a
  # pin is the one place the copy can take over.
  @integration
  Scenario: From LangWatch: the copy takes over the From LangWatch board's pin
    Given the member pinned a From LangWatch board
    When they change it and press "Yes, modify it"
    Then the copy is pinned in the From LangWatch board's place among their pins, and the From LangWatch board is unpinned

  @integration
  Scenario: From LangWatch: a copy that cannot be made leaves the member on the board
    Given "Modify a LangWatch dashboard?" is open
    When the member presses "Yes, modify it" and the copy cannot be made
    Then the member stays on the From LangWatch board and a toast says "Couldn't make your copy of the dashboard"
    And no half-made board is left behind

  @integration
  Scenario: From LangWatch: Use this template makes the member's own board from it
    Given a member who may create dashboards on a From LangWatch board
    When they press "Use this template"
    Then a board named after the template, numbered from 2 when taken, is made for the project with its widgets, and it opens
    And the template's report prompt is drafted in Langy, unsent, as adding a template does

  @unit @integration
  Scenario: From LangWatch: every widget on a template board has code
    Given the From LangWatch boards
    Then every widget on them runs its own query, and none is a placeholder
    And "Fix missing data" shows data health, cost accuracy, noise and evaluation coverage

  @integration
  Scenario: From LangWatch: Duplicate to edit makes an own board named after the template
    When the member presses "Duplicate to edit" in the board's sidebar menu
    Then a board named "<name> (copy)" is made for the project with the template's built widgets
    And it opens, with the template's report prompt drafted in Langy, unsent
    # The board's header has no such button: the sidebar menu is the only place

  @integration
  Scenario: From LangWatch: the ask bar opens Add a widget for a member who may create dashboards
    Given a member who may create dashboards
    When the member clicks the ask bar on a From LangWatch board
    Then "Add a widget" opens
    And nothing is stored and Langy is asked nothing

  @integration
  Scenario: From LangWatch: picking a widget makes a new dashboard with only that widget
    Given "Add a widget" is open on a From LangWatch board
    When the member picks a widget
    Then a dashboard named after that widget is made for the project, numbered from 2 when the name is taken
    And it holds only that widget
    And the member is taken to it
    And "dashboards.created.dashboard" is sent with createdFrom "widget_curated" and the From LangWatch board's templateId

  @integration
  Scenario: From LangWatch: the picker waits for the member's dashboards to load
    Given "Add a widget" is open on a From LangWatch board and the member's dashboards are still loading
    Then the picker is not shown and Langy is asked nothing
    When the dashboards have loaded
    Then the picker shows, and a new dashboard's name does not repeat one of the loaded dashboards

  @integration
  Scenario: From LangWatch: the picker has no I'll build it myself
    Given "Add a widget" is open on a From LangWatch board
    Then there is no "I'll build it myself" button
    And Langy stays reachable in the picker
    And a search that matches nothing shows "No widget matches. Clear the search and filters to see them all."

  @unit @integration
  Scenario: From LangWatch: the ask bar asks Langy for a member who may not create dashboards
    Given a member who may not create dashboards
    When the member clicks the ask bar on a From LangWatch board
    Then Langy opens with the cursor in its composer and nothing asked yet
    And the board is attached as context, named as read-only and not stored

  @unit
  Scenario: Langy drafts: a draft records the board it is about
    When a board or a widget drafts a prompt in Langy
    Then the draft records that board, and the widget when there is one

  @unit
  Scenario: Langy drafts: a draft waits until its board is on screen
    Given a draft about a board that is still loading
    Then the draft stays while another page is on screen, until its board arrives

  @unit
  Scenario: Langy drafts: an unsent draft is dropped when the member moves to another board
    Given a draft that was shown with its board and is untouched
    When the member moves to another board or widget
    Then the draft and its context chip leave the composer

  @unit
  Scenario: Langy drafts: text the member typed is never dropped
    Given the member edited a draft or typed their own text
    When they move to another board
    Then the composer keeps their text

  # ---------------------------------------------------------------------------
  # Widget description and fit
  # ---------------------------------------------------------------------------

  @unit
  Scenario: AC110 Widget description: a built widget carries its description, not in its code
    Given a widget built from the catalogue
    Then its stored definition has a description: what the panel is for, then why it matters
    And its stored code no longer draws that line inside the panel

  @integration
  Scenario: AC111 Widget description: the card shows the description behind an info icon
    Given a board with a widget whose definition has a description
    Then the card header shows only the title, with an info icon before the widget menu
    And hovering or focusing the info icon shows the description

  @integration
  Scenario: AC112 Widget description: a widget without a description has no info icon
    Given a board with a widget saved before descriptions existed
    Then its card shows no info icon

  @unit
  Scenario: AC113 Widget description: the description is stored and kept when the code is edited
    Given a widget created with a description
    When its code is edited
    Then the widget still has the description it was created with

  @unit
  Scenario: AC114 Widget fit: the empty face fits a short card
    Given a widget whose source was never set up, on a card of any height
    Then below 220px of frame height the empty face drops its icon
    And below 180px it is one row: title, truncated line and button
    And the button to set the source up is always visible

  @unit
  Scenario: AC115 Widget fit: a widget is never shorter than its title and one-row empty face
    Given a board placement shorter than 3 rows
    When it is laid out, resized or saved
    Then it is 3 rows high

  @unit
  Scenario: AC116 Widget fit: every built widget is at least the minimum height
    Given every catalogue and template widget
    Then each spans at least 3 rows

  # ---------------------------------------------------------------------------
  # Ask Langy about a widget
  # ---------------------------------------------------------------------------

  @integration
  Scenario: AC120 Ask Langy: each widget card offers Ask Langy only when Langy is available
    Given a board with widgets
    When Langy is on for the project and the member may start a conversation
    Then each card header shows an "Ask Langy" button between the info icon and the widget menu
    And the button spells out "Ask Langy" beside a speech-bubble icon
    And it shows with the drag handle and the menu while the card is hovered or has focus inside
      it, and always on a screen without hover, while the info icon stays faintly beside the title
    And when Langy is off or the member may not start a conversation, no card shows it
    # Changed (2026-11-25): Ask Langy was always visible; the owner asked for it on hover again

  @integration
  Scenario: AC120b Ask Langy: every widget on every board has Ask Langy, From LangWatch boards included
    Given Langy is on for the project and the member may start a conversation
    When the member opens a saved board or a read-only From LangWatch board
    Then every widget card on it has an "Ask Langy" button with its hover controls
    And on a From LangWatch board it sits beside a menu that holds only Export CSV for a member
      who may not create dashboards, and clicking it drafts that widget's prompt with the board as
      context, as on a saved board
    And when Langy is off or the member may not start a conversation, no card shows it

  @unit @integration
  Scenario: AC121 Ask Langy: clicking drafts the widget's prompt with its name, queries and the period
    Given a widget with a stored prompt, a description and named queries
    When the member clicks its "Ask Langy" button
    Then Langy opens with a draft to send, not a sent question
    And the draft is "Hey Langy, about the <widget name> chart: " with the cursor at its end
    And the open board and the widget are attached as context, the widget's carrying its stored
      prompt, its description, each query with its LangWatchQL and the period as instants
    And long LangWatchQL is cut with a marker so the widget's context stays within its bound
    # Changed (2026-11-25): the draft is the short opener the reader finishes in their words
    # (owner). Changed (2026-11-24): the queries and the period's instants moved out of the draft
    # into the widget's context (AC247)

  @unit @integration
  Scenario: AC121b Ask Langy: clicking opens the widget in a centred dialog shaped like its card
    Given a widget card on a saved board or a From LangWatch board, with Langy available
    When the member clicks its "Ask Langy" button
    Then a dialog opens in the middle of the room the window leaves beside a docked Langy, with the
      board blurred behind it, and the widget's chart over the board's period under its name and
      description, with its Langy actions and its sources line under the chart
    And the chart keeps its card's shape, its columns by its rows, grown to read
    And the dialog is never wider or taller than that room
    And no line under the chart tells the member where to ask
    # Changed (2026-11-27): the chart opened in a drawer Langy rode beside; the owner asked for a
    # centred dialog shaped like the card, with Langy left where it is

  @unit
  Scenario: AC121c Ask Langy: in a room smaller than the smallest readable chart, the dialog scrolls
    Given a window too small for the widget's chart at its smallest readable size
    When the member clicks its "Ask Langy" button
    Then the dialog fills the room and the chart keeps that smallest size, scrolling inside the dialog

  @integration
  Scenario: AC121d Ask Langy: Langy stays usable above the widget dialog
    Given the widget dialog is open, with Langy docked or floating
    Then Langy shows above the blurred board, where it was, and a floating Langy does not move aside
    And typing in Langy, clicking in it and pressing Escape in it leave the dialog open
    And Escape elsewhere, the dialog's close button and a click on the blurred board close it

  @integration
  Scenario: AC121e Ask Langy: clicking a value in the dialog drafts Langy about it, as on the card
    Given the widget dialog is open
    When the member clicks a bar, point or row in its chart
    Then Langy drafts about that value with the board and the widget, and the dialog stays open

  @integration
  Scenario: AC121f Ask Langy: the widget stays in Langy's context after the dialog closes
    Given the member asked Langy about a widget and closed its dialog
    Then Langy still lists the widget as context, as "widget:" and its name
    And the member's next message carries that widget's context

  @unit
  Scenario: AC121g Ask Langy: each chart asked about is one entry the member can remove
    Given the member asked Langy about one chart, then about another
    Then Langy lists both widgets as context
    And removing one takes it out of the composer and out of the next message's context
    And asking about the same chart twice lists it once

  @unit @integration
  Scenario: AC121h Ask Langy: the widget rides as a widget chip, its queries never in the text
    Given a widget on a saved board, with its board and widget ids
    When the member clicks its "Ask Langy" button
    Then the attached context holds a "widget: <widget name>" chip of kind widget, beside the
      board's chip
    And the chip's ref names the widget's id, the board's id and name, and each query's LangWatchQL
    And the draft text holds no SQL and no LangWatchQL, so the chip is removable like the others
    And a comment in a query is left out of the ref, and text in quotes that reads like one is kept
    And on a new board the ref stays within its bound once it names the stored board

  @unit
  Scenario: AC122 Ask Langy: a widget without a stored prompt gets a fallback
    Given a widget saved before prompts existed, or made by Langy
    When the member asks Langy about it
    Then the draft is the same short opener as for any widget, and its context carries no stored
      prompt

  @unit @integration
  Scenario: AC123 Ask Langy: the prompt is stored on built widgets and kept on edit and duplicate
    Given a widget built from the catalogue
    Then its stored definition carries the prompt the picker drafts, naming the views it reads
    And editing its code keeps the prompt
    And duplicating it copies the prompt

  @unit @integration
  Scenario: AC124 Chart asks: clicking a bar or a point drafts Langy about that category and the period
    Given a widget whose chart draws a breakdown bar list or a time series, with Langy available
    When the member clicks a category's bar, or a series' bar or point at one bucket
    Then Langy opens with a draft to send, not a sent question
    And the draft asks Langy about that category, or that series on that day, in the widget
    And the widget's own click prompt for that kind of value is used when it declares one (AC245)
    And the open board and the widget, with its queries, are attached as context

  @unit
  Scenario: AC124b Chart asks: a clickable bar is a keyboard-reachable button with a name
    Given a breakdown bar list with Langy available
    Then each bar with a value is a button named "Ask Langy about" and its category
    And it shows a pointer cursor on hover and answers Enter and Space like a click
    And in a time series each legend entry is a button that asks about that series over the period

  @integration
  Scenario: AC124c Chart asks: a chart with nothing to investigate offers no click
    Given Langy is off, or the member may not start a conversation
    Then no bar, point or legend entry is clickable and none shows a pointer cursor
    And a bar list row with no value, and a chart with no rows, offer no click either

  @unit @integration
  Scenario: AC125 Widget actions: a problem widget offers its declared actions under the chart
    Given a widget built from a catalogue widget whose definition declares actions
    When Langy is available
    Then the card shows one outline button per declared action under its chart
    And an action declared for a problem shows only while the widget reports that problem (AC244)
    And failures, test suite and evaluator widgets offer "Investigate" and "Propose a fix"
    And a widget whose fix is one thing names it, as "Fill the gaps" or "Add prices"
    # Decision: the actions are data on the catalogue widget, not code in the card
    # Changed (2026-11-24): a problem action shows only while the widget reports the problem (AC244)

  @unit @integration
  Scenario: AC125b Widget actions: each action drafts its own prompt about the widget
    When the member clicks an action button on a widget card
    Then Langy opens with that widget's own prompt for that action as a draft to send, with the
      widget attached as context
    And "Propose a fix" asks Langy to change nothing until the member agrees

  @integration
  Scenario: AC125c Widget actions: a widget that declares no actions shows no action row
    Given a widget whose catalogue widget declares no actions, or a widget written in the editor
    Then its card shows no action row
    And when Langy is off or the member may not start a conversation, no card shows one

  @integration
  Scenario: AC126 Widget asks on a new board store the board first
    Given a new board that is not stored yet
    When the member asks Langy from a widget's button, an action or a chart click
    Then the board is stored first and the draft names the stored board

  @unit
  Scenario: AC126b Langy context: the open board is listed once, and a widget says what Langy reads
    Given a board is open and Langy offers it as context, "dashboard: <name> · <period>"
    When the member asks Langy about the board or one of its widgets
    Then the board is listed once in Langy's context, under that label
    And the widget's entry, "widget: <name>", reads "Langy will read this widget's data and queries."

  @unit
  Scenario: AC126c Langy context: a board and a widget asked about again are still listed once
    Given a widget added from "Add a widget" drafted Langy about it, with the board and the widget
    When the member clicks a value on that widget's card before sending
    Then Langy lists the board once, as the board's own entry, and the widget once
    And the widget's entry reads what the latest ask handed over
    And a new chat starts with none of them attached

  # ---------------------------------------------------------------------------
  # Picker filters: "Add a widget" narrows like the templates finder
  # ---------------------------------------------------------------------------

  @integration
  Scenario: AC130 Picker filters: the picker offers the finder's search and chips
    Given the member opens "Add a widget"
    Then its search is the board's ask bar as a field: the same look, size and words, "What do you want to know?"
    And it shows the finder's category chips with "All" and the agent-type chips
    And its header holds "I'll build it myself" beside the close button
    And it is a solid surface over a dimmed, blurred page, readable in light and dark mode
    And it keeps its "Ask Langy" footer, in Langy's colours, while Langy is available
    And the field's "Ask" pill does what the footer's "Ask Langy" does with the typed text, and shows only while Langy is available
    And it never says "block"
    # Owner, 2026-10-09: the field is the bar the member just clicked, not a second control

  @unit @integration
  Scenario: AC131 Picker filters: chips narrow the widgets by category and agent type
    When the member picks a category in the picker
    Then only that category's widgets are listed, with the search applied, and picking it again lists all
    When the member picks an agent type
    Then only the widgets made for that type are listed
    # Decision: the picker and the templates finder narrow with one shared catalogue filter

  @unit @integration
  Scenario: AC132 Picker filters: each chip counts the widgets it would show
    Given the picker with a search applied
    Then each category counts the widgets it would show with the search applied, and "All" their sum
    And the counts change as the member searches

  @unit
  Scenario: AC133 Picker filters: search matches the question, line, prompt, branch and agent kinds
    When the member types in the picker's search box
    Then a widget matches on its question, its line, its Langy prompt, its branch or its agent kinds, ignoring case

  @unit @integration
  Scenario: AC134 Picker filters: a category lists its branches as sections, the best-ranked first
    Given the picker with a category picked
    Then each branch of that category with a widget left is a section, the one holding the
      best-ranked widget first, and each section lists its widgets in rank order
    And each section heading's icon and each row's icon take the trunk's colour, as in the templates finder

  @integration
  Scenario: AC135 Picker filters: a widget picked from a filtered list is added and drafts its Langy prompt
    Given the member narrowed the picker with a filter
    When they pick a built widget
    Then the picker closes and the widget is stored on the board
    And Langy opens with the widget's prompt ready to send

  @integration
  Scenario: AC136 Picker filters: the filters reset when the picker closes
    Given the member searched and picked chips in the picker
    When they close the picker and open it again
    Then the search is empty, the categories are on "All" and no agent type is picked
    And the address does not carry the picker's filters

  @integration
  Scenario: AC137 Picker filters: no match says so and offers to clear the search and filters
    Given a search and filters that match no widget
    Then the picker says no widget matches and offers Skip to write one with Langy
    And clearing the search and filters lists every widget again

  @unit
  Scenario: AC139 Picker copy: a widget is named by its question in plain words
    Given the widgets "Add a widget" offers
    Then each one's name is the question it answers and its line says what it shows, in words a
      member with no LangWatch knowledge reads: day or week, request, conversation, automatic check
    And neither says trace, span, bucket, percentile, evaluator, judge, metadata or LangWatchQL
    And the prompt Langy is drafted with starts with that same question

  @unit
  Scenario: AC139b Picker copy: a retired widget is not offered, and saved boards still draw it
    Given "How long are my agent's conversations?" is no longer offered in "Add a widget"
    Then the picker does not list it under any chip
    And a board that already holds it still draws it from its stored code

  @unit @integration
  Scenario: AC138 Picker filters: a row names the agent types its widget is made for
    Given a widget made for three agent types or fewer
    Then its row names those agent types after its question
    And a general widget's row names none

  # ---------------------------------------------------------------------------
  # Product direction: templates and widgets hand off to Langy; alerts and reports are actions
  # ---------------------------------------------------------------------------

  @integration
  Scenario: AC140 Template pick: the new board opens with the template's report drafted in Langy
    Given Langy is on for the project and the member may start a conversation
    When the member adds a ready template to this project
    Then the new board is made and opened
    And Langy opens with the template's report prompt as a draft to send, not a sent question
    And the draft ends with the dashboard period and grain the new board opens on
    And the new board, with its widgets, is attached as the context

  @unit
  Scenario: Template prompt: Langy also checks what the template needs that is not set up yet
    Given any template, base or focus
    Then its report prompt ends by asking Langy to check what the board needs that the project
      has not set up yet: the data its widgets need (such as cost, user id or evaluator
      results) and integrations not connected
    And it names the pieces the template's widgets need that the member can send or turn on
    And it lists each widget that waits for such data, as "<widget>" needs <data>
    And it asks Langy to say what is missing and offer to help set up each piece
    # Owner list, 2026-10-08. Plain traces and what LangWatch has still to build are not named.

  @integration
  Scenario: AC140b Template pick: without Langy the board is made and nothing is drafted
    Given Langy is off or the member may not start a conversation
    When the member adds a ready template to this project
    Then the new board is made and opened, and Langy is not asked anything

  @integration
  Scenario: AC141 Picker add: a picked widget drafts its own prompt with the widget, as Ask Langy does
    Given Langy is available
    When the member picks a built widget in the "Add a block" picker
    Then the draft is the one "Ask Langy" on that widget's card gives, in the reader's words
    And the widget is attached as context with its prompt, description and queries, as AC121 attaches it

  @unit @integration
  Scenario: AC142 Widget menu: Set an alert drafts Langy to alert on that widget
    Given Langy is available
    When the member picks "Set an alert" in a widget's menu
    Then Langy opens with a draft, not a sent question, asking to set up an alert on that widget:
      which number to watch, the threshold and where to send it
    And the draft names the widget, and its queries ride in the widget's attached context (AC247)
    # Decision: the automation drawer's graph alerts and reports read builder graphs only, and a
    # stored widget has no series to watch, so Langy sets them up from the widget's queries

  @unit @integration
  Scenario: AC143 Widget menu: Send as a report drafts Langy to schedule that widget
    Given Langy is available
    When the member picks "Send as a report" in a widget's menu
    Then Langy opens with a draft, not a sent question, asking to send that widget as a
      scheduled report: how often and where to send it
    And the draft names the widget, and its queries ride in the widget's attached context (AC247)

  @integration
  Scenario: AC143b Widget menu: without Langy the menu offers no alert or report
    Given Langy is off or the member may not start a conversation
    Then a widget's menu offers Edit code, Copy widget id, Copy API snippet, Export CSV,
      Duplicate and Delete only, with no Edit with Langy, Set an alert or Send as a report

  @integration
  Scenario: AC144 Template card: the primary button reads Add to this project
    Given a ready template's card
    Then its primary button reads "Add to this project"

  @unit @integration
  Scenario: AC145 Template card: a template already added shows Added, linking to its board
    Given this project has a board named after a template, or numbered from 2 after it
    Then that template's card shows a quiet "Added" link to that board instead of the add button
    And a board renamed away from the template's name no longer counts as added
    # Decision: no board column records its template and adding one needs a migration, so the
    # board is matched by the name it was made with

  @unit
  Scenario: AC145b Template card: a board made under a template's former name still counts as added
    Given this project has a board named "Agent health", made before the template was renamed
    Then the "My agent at a glance" card shows "Added", linking to that board
    And a board made from a former per-kind focus template, such as "Release check: RAG focus", counts as that kind's variant

  @integration
  Scenario: Template card: Add waits until the project's boards are known
    Given the templates page of a project whose dashboards have not loaded yet
    Then no card offers "Add to this project", and its place in the footer row is kept
    And once they load, each card shows "Added" or the add button

  @integration
  Scenario: Template card: Add is offered when the project's boards fail to load
    Given the templates page of a project whose dashboards failed to load
    Then each card offers "Add to this project"

  @integration
  Scenario: Templates library: a member who may not add dashboards is told so once
    Given a member without analytics:create or without analytics:update in the project
    Then no card offers "Add to this project"
    And one sentence under the page's heading says their role cannot, and whom to ask
    And a template already added still links to its board

  @integration
  Scenario: Templates library: an aggregate project says where templates can be added
    Given the templates page of an aggregate project, which keeps no dashboards and takes no writes
    Then no card offers "Add to this project"
    And one sentence under the page's heading says to open one of the projects it reads
    And it names no role and no admin, since nobody can add one there

  @integration
  Scenario: Template card: the category icon names its category and description on hover and focus
    Given a template's card
    When the member hovers over its category icon, or moves focus to it
    Then a tooltip names the category and its one-line description, such as
      "Protect: Can my agent hurt me?"
    # Owner list, 2026-10-08

  # ---------------------------------------------------------------------------
  # Dashboards show your agent, not Langy's work for you
  # ---------------------------------------------------------------------------
  # Why: Langy's own turns trace into the member's project with origin "langy" (ADR-061).
  # Counted, they move volume, cost, latency and error widgets because the member used Langy.
  # How: analytics ADR-003. Each widget query names the origins it counts, its sources (AC200);
  # a query that names none counts application traces, so Langy's turns stay out until a
  # query's sources name "langy" (owner, 2026-10-28; the board-wide list is gone).

  @integration
  Scenario: AC190 Sources: a run whose sources leave langy out counts none of Langy's traces or their rows
    Given a project with traces from its own agent and traces with origin "langy"
    And a statement filtering the Source column with {dashboard_context_sources:Array(String)}, and its spans and evaluations through the TraceId of those traces
    When it runs bound to sources that do not name "langy"
    Then it counts only the traces whose origin is not "langy"
    And so do the spans, evaluations and other rows that belong to those traces
    And the widget editor's preview counts the same rows as the card
    # Evidence: the card and the preview answers quoted with row counts over seeded traces, and a haven browser screenshot

  @unit @integration
  Scenario: AC191 Langy: a widget's own origin filter keeps its meaning
    Given a widget that already reads only production origins, such as Running costs
    When it runs with sources that leave Langy's conversations out
    Then it reads the same rows it read before
    # Why: the sources remove rows first; a row that passes still meets the widget's own
    # filter, so the sources never widen or reverse a deliberate filter

  @unit
  Scenario: AC192 Langy: data that is Langy's own is not filtered
    Given a widget that reads Langy's own usage events or conversation messages
    When it runs on a board
    Then it still reads every row
    # Why: those rows are about Langy itself, not traces in the member's project

  @unit @integration
  Scenario: AC193 Sources: a run whose sources hold every origin reads every trace, Langy's included
    Given a widget query whose sources hold all eleven sources and whose SQL reads the parameter
    When it runs
    Then it counts Langy's conversations too
    # Evidence: the card answer quoted with row counts

  @unit
  Scenario: AC194 Langy: a query run outside a board is not scoped
    Given a LangWatchQL statement run from anywhere but a dashboard, such as the REST query API
    When its SQL does not read {dashboard_context_sources:Array(String)}
    Then it counts every origin, Langy's conversations included, and the run answers a SOURCES_IGNORED diagnostic
    And when it reads the parameter and the run names no sources, the parameter is bound to ["application"]
    # Why: the Traces list keeps its own rule (ADR-061)
    # Evidence: two REST answers quoted with row counts

  @unit
  Scenario: AC195 Langy: per-minute rollups cannot leave Langy out yet
    Given a widget that reads trace_metrics_by_minute or model_usage_by_minute
    When it runs on a board
    Then it still counts Langy's spans
    And a card runs it naming no sources, so it answers no SOURCES_IGNORED diagnostic (AC202i)
    And a direct run that names sources answers SOURCES_IGNORED, since they change nothing
    And its card shows no sources line (AC240b), while its editor says "Sources don't apply: this widget reads a view that keeps no origin"
    # Known gap: the rollups are written per span before a trace's origin is known, so they
    # carry no origin; a follow-up would add one
    # Evidence: a haven browser screenshot of the card text

  # ---------------------------------------------------------------------------
  # A widget query's sources
  # ---------------------------------------------------------------------------
  # Why: a widget meant to show Langy's failed or refused requests was always empty, since every
  # board left Langy's conversations out with no way to change it (owner, 2026-10-27).
  # Where: the setting is part of each query, so it is the first row of that query's
  # parameters in the widget editor (owner, 2026-10-28; mock approved the same day).
  # How: a query stores `sources`, a list of the origins it counts: application, simulation,
  # evaluation, sample, coding_agent, ai_tool, gateway, workflow, playground, langy and other. An
  # unstamped trace (origin empty or NULL) is application's; other is every origin not listed. A
  # query that stores none counts application traces, the same as a new widget (owner,
  # 2026-10-28). The board-wide list and its header control (#9099) are gone, column included.

  @unit @integration
  Scenario: AC200 Sources: each query shows its sources as pills, and the card names them
    Given a stored widget on a board whose query reads the sources parameter and stores "application" and "langy"
    When a member who may edit the board opens its editor on the Queries tab
    Then each query's "Parameters" lead with a built-in "sources" row of pills, one per source it counts
    And an "Add source" menu offers the sources it does not count yet
    And "No parameters declared yet" does not show, while "Add parameter" still does
    And under the widget's card a quiet line says "Counts: your app and Langy"
    # The line names each query's own list when the queries differ

  @unit @integration
  Scenario: AC200b Sources: a query saved with picked sources counts only traces of those origins
    Given a member has added "langy" to a query's sources in the editor
    When they save the widget
    Then the query stores "application" and "langy" as its sources
    And its card runs with those sources, so it counts Langy's conversations too
    And every other widget on the board keeps its own sources

  @integration
  Scenario: AC200d Sources: only a member who can edit the board changes them
    Given a member who may read a board but not edit it
    When they open it
    Then each card shows its sources line where it has one (AC240)
    And no widget offers its editor, so the sources cannot be changed from there

  @unit @integration
  Scenario: AC200f Sources: a query that stores none counts application traces
    Given a widget saved before queries carried sources, in any project, personal ones too
    When its card or its editor's preview runs
    Then the parameter is bound to ["application"]
    And the editor shows "application" as the query's pills, the set bound to the parameter
    And reading the widget, or saving another change to it, stores no sources on the query
    # Evidence: a haven browser screenshot of the pills and the stored JSON before and after a save

  @integration
  Scenario: AC200g Sources: changing them runs the preview again
    Given a member is editing a widget
    When they add or remove a source
    Then the preview runs again with the new sources, before anything is saved
    And closing the editor without saving leaves the widget as it was stored

  @integration
  Scenario: AC200h Sources: a From LangWatch board's widgets count the sources their definitions declare
    Given a From LangWatch board, whose curated widgets are read-only and never stored
    When a member opens it
    Then every widget is bound to the list its definition declares (AC202b), in a personal project too
    # A catalogue widget added to a board keeps those sources
    # Evidence: a haven browser screenshot of three cards' sources lines

  @unit
  Scenario: AC200i Sources: the dashboard-widgets skill tells Langy about a query's sources
    Given Langy builds or edits a widget with the dashboard-widgets skill
    Then the skill names every source, that a new widget's query counts "application"
    And how `--sources` and the queries file set them
    And to add an origin, such as "langy" or "simulation", when the question is about those traces
    # The skill describes the field; it does not set sources on every widget (owner, 2026-10-28)

  @unit @integration
  Scenario: AC200j Sources: the API and the CLI read and write a query's sources
    Given an API key that may edit a board's widgets
    When it adds a widget whose query has "sources": ["langy", "other"]
    Then the widget reads back that list on that query
    And an update whose query names no "sources" keeps the list stored under the query's name
    And an update whose query sends "sources": null clears it, so the query counts application traces
    And `langwatch dashboard widget add` and `update` set every query's list with `--sources application,langy`

  @unit @integration
  Scenario: AC200k Sources: Undo puts a query's sources back, including back to none
    Given a member saved a widget with only a query's sources changed
    When they press Undo
    Then the query has the sources it had before the save
    And a query that stored none stores none again

  @unit @integration
  Scenario: AC200l Sources: other counts every origin outside the known ones
    Given traces whose origin is missing, empty, NULL, one LangWatch does not list, and each listed one
    When a statement filtering Source with {dashboard_context_sources:Array(String)} runs bound to ["application"], to ["other"] and to each listed origin
    Then the missing, empty and NULL origins have Source "application"
    And the unlisted origin has Source "other" and is counted only when "other" is bound
    And each listed origin has its own name as Source
    # Evidence: the three REST answers for application, other and one listed origin, quoted with row counts

  @unit @integration
  Scenario: AC200m Sources: a query with no source picked counts nothing and says so
    Given a member removes the last pill from a query's sources
    Then the query stores an empty list, which counts no trace where its SQL reads the parameter
    And the editor's preview and the widget's card say "No sources picked" instead of drawing
    # An empty list never falls back to the default: only a query that stores none does

  @unit @integration
  Scenario: AC200n Sources: an unknown source is refused at every door
    When a widget's query names a source outside the list, over REST, tRPC or the CLI
    Then the write is refused with a validation error that names the sources it takes
    And the LangWatchQL query door refuses it the same way, so no unknown source reaches a statement

  @unit @integration
  Scenario: AC200o Sources: a new widget's query counts application traces
    # Changed (2026-11-24): only a query whose SQL reads the parameter gets the default, see AC202i.
    Given a widget made in the editor, through REST or tRPC, or with `langwatch dashboard widget add`
    When one of its queries names no sources and its SQL reads {dashboard_context_sources:Array(String)}
    Then the query is stored with "sources": ["application"]

  # ---------------------------------------------------------------------------
  # What a custom widget's queries read
  # ---------------------------------------------------------------------------
  # Why: a widget counting `TraceName = 'langy.turn'` drew no bars while the same SQL run
  # directly returned rows (owner, 2026-10-28). Langy's turns are stored with the gateway as
  # their source and "langy" as their origin, so a query must name "langy" in its sources.

  @unit @integration
  Scenario: AC201 Widget data: a query whose sources hold langy reads Langy's turns, the gateway-stored ones included
    Given Langy's turns, stored with the gateway as their source and "langy" as their origin
    And a widget whose named query counts the traces with TraceName "langy.turn" and whose sources hold "langy"
    When the query runs
    Then LangWatchQL returns those traces
    And the same named query run through LW.useChartQuery returns the same rows on the card

  @unit @integration
  Scenario: AC201b Widget data: a query left at the default leaves Langy's turns out
    Given the same widget, whose SQL reads the parameter and whose query stores no sources, in any project
    When the query runs
    Then the parameter is bound to ["application"]
    And none of Langy's turns are read, the ones stored from the gateway included

  @integration
  Scenario: AC201c Widget data: every run is bound to the period and grain the board shows
    Given a board set to the last 30 days at one bucket per day
    When a widget's card or its editor's preview runs a query
    Then the run carries the board's period start and end and a granularity of 86400 seconds
    And the frame's dashboard context, which LW.useChartQuery binds from, carries the same values

  @integration
  Scenario: AC201d Widget data: a changed query never shows an earlier answer
    Given a widget on a board whose query returned no rows
    When its SQL changes, saved from the editor, by Langy or through the API
    Then the card starts the widget over and runs the new SQL
    And the earlier answer is not shown for the new query
    # What a run is keyed by: widget id, its queries (sources included), the chosen period and its
    # grain start the frame over; a refresh of the same choice moves only the window's end. Nothing
    # else caches a result: analytics.lwql.query is a mutation, and the server keeps no LangWatchQL cache

  # ---------------------------------------------------------------------------
  # A widget query's parameters: sources and projects
  # ---------------------------------------------------------------------------
  # Why: sources are the first setting a query carries beside its SQL. The owner wants every
  # such setting to be a parameter the query takes into account, with no hidden filter: "why
  # have a hidden filter?", "all of the stock widgets should be updated to have specific
  # sources set", "it can/should default to the current project" (owner, 2026-10-29).
  # How: two reserved bound parameters join the period and the grain:
  # {dashboard_context_sources:Array(String)} and {dashboard_context_projects:Array(String)}.
  # The editor labels them "sources" and "project". A query is kept to its sources only where
  # its SQL reads {dashboard_context_sources}; SQL that does not read it counts every origin and
  # says so. Who may read what is not a parameter: the row policy, the share windows and the
  # redaction come from the viewer's grants. Decided by the owner (2026-10-29): no hidden filter
  # ("why have a hidden filter?", "Everything should be a param, and the query should take it
  # into account"). AC190, AC193, AC194, AC195, AC200f, AC200h, AC200l, AC200m, AC201b, AC204
  # and AC204b stand as written; the earlier text is in git at c5743d82.
  # The helper (decided): a `Source` column the LWQL views expose, computed at read time from
  # `Origin` (lwql-view-catalog.rules.ts sourceColumns); no ClickHouse migration. It reads: a missing, empty or NULL origin reads "application", an origin outside the ten
  # listed reads "other", a listed origin reads as itself. A stock query over `traces` or `spans`
  # leaves out the traces of other sources, `NOT IN (… WHERE Source NOT IN {…})`, while the list holds
  # application, and keeps the traces of the list, `IN (… WHERE Source IN {…})`, while it does not; each
  # set's own WHERE carries the switch, so only one is filled (AC202g). One over `evaluations` or `annotations` keeps
  # `(TenantId, TraceId) IN (SELECT TenantId, TraceId FROM trace_metrics WHERE Source IN {…})` (AC202h;
  # why: analytics ADR-003). A view with
  # neither column carries no origin, so a query reading only such views stores no list (AC202f).

  @unit
  Scenario: AC202 Stock widgets: every stock query that names an origin-bearing view reads the sources parameter
    # Changed in phase 2: the exemption is derived from the views a query names, not listed in a fixture.
    Given the stock widgets of the catalogue
    Then each stock query's parsed SQL reads {dashboard_context_sources:Array(String)} in an expression
    And a query that names only views with no origin stores no list, and its editor says "Sources don't apply"
    And a placeholder that appears only in a comment or a string literal does not count
    And the check names every stock query that fails, by widget and query name
    # Evidence: the catalogue unit test output, and a call to POST /api/v1/query with a stock query's SQL showing no SOURCES_IGNORED diagnostic

  @unit
  Scenario: AC202b Stock widgets: each stock widget declares its own list of sources
    # Changed in phase 2 (coordinator, 2026-10-29): a stock query whose SQL never reads the parameter
    # stores no list, since a list the SQL ignores says what is not so.
    Given the stock widgets of the catalogue
    Then each query that reads the sources parameter stores its widget's non-empty list, with no list shared between widgets by a constant
    And a query that reads only views with no origin stores no list
    And a widget added from the picker or a template stores those lists
    And the constant CATALOGUE_QUERY_SOURCES is not exported
    # Evidence: the catalogue unit test output, and a screenshot of an added stock widget's sources pills in the editor

  @unit
  Scenario: AC202c Stock widgets: each widget family declares the list tasks#1025 names, and a change-table row carries any other
    # Changed in phase 2: the scenario, gateway and coding-agent widgets read only views with no origin, so
    # they store no list (AC202f); the change table lives in stock-widget-sources.unit.test.ts, not a fixture.
    Given the stock widgets of the catalogue
    Then every query that reads sources stores ["application"], except the change-table widgets
    And "cost-by-source" stores every source, because it slices spend by origin
    And "cost-waste", "voice-cost-per-call" and "ext-cost-per-doc" store ["application", "gateway"], the origins their SQL kept by hand before
    And a stock query holds no hand-written Origin condition
    # Evidence: the unit test output, and the SQL before and after for the four widgets, quoted

  @integration
  Scenario: AC202d Stock widgets: a widget whose list did not change returns the same rows
    Given a From LangWatch board run over seeded traces of every origin before and after this change
    When a widget's declared list equals the origins it counted before
    Then its rows are byte-equal to the rows before, apart from the traces and spans AC202g names
    And a widget that changed differs only by rows of the origins its change-table row names
    # Evidence: the same board run on the before and after builds over seeded traces, the two answers diffed, and a haven browser screenshot of the board

  @integration
  Scenario: AC202e Stock widgets: the Source column counts missing origins as application and unlisted ones as other
    Given seeded traces whose origin is missing, empty, NULL, "mystery", and each listed one
    When a statement with "WHERE Source IN {dashboard_context_sources:Array(String)}" runs bound to ["application"], then to ["other"], then to ["langy"]
    Then the first counts the missing, empty and NULL traces and the application ones
    And the second counts only the "mystery" traces
    And the third counts only Langy's
    # Evidence: three REST answers quoted with their row counts over the seeded traces

  @unit
  Scenario: AC202f Stock widgets: a widget that reads a view with no origin stores no sources and its editor says they do not apply
    # Changed (2026-11-24): the card no longer carries this line, see AC240b.
    Given a stock widget none of whose queries reads a view with an Origin or a TraceId, such as the per-minute rollups or simulations
    Then its queries store no sources list
    And its editor reads "Sources don't apply: this widget reads a view that keeps no origin"
    # Evidence: a haven browser screenshot of the editor

  @unit @integration
  Scenario: AC202g Stock widgets: a trace with no trace_metrics row counts as an application trace
    # Changed (2026-11-06): a list without "application" now keeps only its own sources' traces,
    # and the lookup reaches as far back as the query scans.
    Given spans of a trace with no trace_metrics row, of an application trace, of a Langy trace and of a simulation trace
    When a stock query over `traces` or `spans` reads those rows through their trace, bound to ["application"]
    Then it counts the trace with no row and the application trace, and neither of the others
    And a list of several sources that holds "application" keeps the trace with no row and the traces of each listed source
    And a list holding every source keeps every trace
    And a list without "application", such as ["langy"], keeps the traces of its sources and not the trace with no row
    And a source name no trace has keeps no trace
    And an empty list keeps no trace
    And the lookup reaches as far back as the query scans: one window back plus a day, or N days when the query scans from "subtractDays({dashboard_context_period_start:DateTime}, N)" and N days reach further
    And so a trace the query scans counts by its own source, such as an older prompt version's trace in the changes widget, which scans 90 days back
    And under a list that holds "application", a trace or span older than the lookup's bound counts, whatever the trace's source, but no stock query scans that far back
    And a trace with a trace_metrics row of "application" and one of another source counts under a list of that other source, and not under ["application"]
    # Why: on a large project the application traces are most of them, so the set of other sources'
    # traces is the small one while the list holds application, and the set of the list's traces is
    # the small one while it does not. Measured on prod, 30 days: analytics ADR-003.

  @unit @integration
  Scenario: AC202h Stock widgets: evaluation and annotation widgets still read the traces of the chosen sources
    Given a stock query over `evaluations` or `annotations`
    Then it reads the origin through `IN (SELECT TenantId, TraceId FROM trace_metrics WHERE Source IN {…})`
    And an evaluation on a trace of the list counts, and one on a trace of another source does not
    And an evaluation on a trace with no trace_metrics row, on a trace older than the lookup's bound, or with a NULL TraceId does not count

  @unit
  Scenario: AC202i Stock widgets: a query over views with no origin raises no note that sources were ignored
    # Why: "Which models does my agent use?" showed the raw note "This query doesn't read
    # {dashboard_context_sources}": its cost query over a per-minute rollup stored ["application"],
    # stamped on write although the SQL never reads the parameter (2026-11-24).
    Given a new widget whose query names no sources and never reads {dashboard_context_sources:Array(String)}
    Then the query is stored with no sources list
    And a card query over views with no origin, or the presence query, runs naming no sources, whatever it stores
    And so its run answers no SOURCES_IGNORED diagnostic

  @unit @integration
  Scenario: AC203 Sources: a query reading the parameter is kept to the list it stores
    Given a query whose SQL has "Origin IN {dashboard_context_sources:Array(String)}" and stores "application" and "langy"
    When the card runs
    Then the parameter is bound to ["application", "langy"] and the rows are those origins' only
    And a query that stores no sources is bound to ["application"]
    And a query that stores an empty list is bound to [] and returns no row
    # Evidence: a haven browser screenshot of the card, and params from the same query run through POST /api/v1/query

  @unit @integration
  Scenario: AC204 Sources: SQL that does not read the parameter counts every origin and says so
    Given a stored widget query storing ["application"] whose SQL reads a view that keeps an origin but has no {dashboard_context_sources:Array(String)}
    When the card runs
    Then the query counts every origin, with no hidden filter
    # Changed in phase 2: the wording is the one the editor shows, as the reason its Add source menu is disabled.
    And the editor says on that query: "The SQL does not read {dashboard_context_sources}"
    And the card line reads "Counts everything, tests included."
    And the run answers a SOURCES_IGNORED diagnostic
    # Why: the owner called a filter the SQL does not show a confusing surprise (2026-10-29)
    # Evidence: a haven browser screenshot of the editor warning and of the card line, and the answer's params from the same run

  @unit
  Scenario: AC204b Sources: the editor's sources row is disabled, with a reason, while the SQL ignores the parameter
    Given a query whose SQL has no {dashboard_context_sources:Array(String)}
    When a member opens its parameters
    Then the sources pills stay as stored and the "Add source" menu is disabled with the reason "The SQL does not read {dashboard_context_sources}"
    # Evidence: a haven browser screenshot of the disabled menu

  @unit
  Scenario: AC204c Sources: a placeholder only in a comment or a literal does not count as reading the parameter
    Given a query whose SQL names {dashboard_context_sources:Array(String)} only in a comment or in a string literal
    When it runs
    Then the run answers a SOURCES_IGNORED diagnostic and the editor says "The SQL does not read {dashboard_context_sources}"
    # Evidence: the answer's params quoted for both shapes

  @unit
  Scenario: AC205 Sources: a query declaring the parameter with another type is refused
    When a query's SQL has {dashboard_context_sources:String}
    Then the run is refused with the code "lwql_reserved_parameter_type" and the message names "Array(String)"
    # Evidence: the answer of POST /api/v1/query for that SQL, quoted

  @unit @integration
  Scenario: AC205b Params: a query cannot assign or alias a reserved name
    When a query's SQL has "SET param_dashboard_context_projects = 'C'", "WITH 'C' AS dashboard_context_projects", or a CTE named dashboard_context_sources
    Then the run is refused with the code "lwql_reserved_parameter_supplied" at tRPC, REST, MCP, the CLI and the editor's preview
    And declaring the typed placeholder {dashboard_context_projects:Array(String)} is allowed
    # Evidence: the refusals quoted from one tRPC call, one POST /api/v1/query, one run_query call, one CLI run and one preview

  @unit @integration
  Scenario: AC206 Project: a card reads the board's project unless its query names others
    # A board open in a project view. At org level see dashboards-organization-area.feature.
    Given a stored widget whose query stores no projects, on a board open in project "P"
    When the card runs
    Then the run reads project "P" alone and {dashboard_context_projects:Array(String)} is bound to ["P"]
    And the card line names no project, since the board already says whose data it is
    # Evidence: a haven browser screenshot of the card line, and the params of the same run

  @unit @integration
  Scenario: AC206b Project: a group project reads the members its grants share, each from its own date
    Given a group project "G" whose grants share projects "A" and "B", "B" from a date
    When a widget storing no projects runs in "G"
    Then it reads "A" and "B", and "B" only from its date
    And {dashboard_context_projects:Array(String)} is bound to ["A", "B"]
    # Evidence: a haven browser screenshot of a group board, and the answer's params and rows around the date

  @unit @integration
  Scenario: AC206c Project: an organization board reads the project its Project chip names
    Given an Organization board and a member viewing it from another project
    When its widgets run
    Then each widget storing no projects reads the project the chip names, not the viewer's own
    # Evidence: two haven browser screenshots of one board opened from two projects

  @unit @integration
  Scenario: AC207 Project: the editor offers only the projects the member can read
    Given a member who reads projects "A" and "B" and not "C", all in one organization, and an archived project "D" they can read
    When they open a query's parameters and add a project
    Then the menu offers "A" and "B" and does not list "C" or "D"
    And a project already picked is not offered again
    And the board's project is the one picked while the query stores none
    # Evidence: a haven browser screenshot of the open menu

  @unit @integration
  Scenario: AC207b Project: a query saved with picked projects reads only those projects, in the order picked
    Given a member has picked "B" then "A" on a query
    When they save the widget
    Then the query stores ["B", "A"] and its card runs over both
    And the card line reads "Projects: " and the names in that order
    And picking "A" twice stores it once
    And every other query keeps its own projects
    # Evidence: a haven browser screenshot of the card and the widget read back through GET /api/v1/dashboards

  @unit
  Scenario: AC207c Project: a query stores at most as many projects as a member's list may hold
    # Changed after the security review (2026-10-29): a member's list is proven readable one project at a
    # time, so the cap is LWQL_MAX_MEMBER_PROJECTS, 100, not the key door's 10,000.
    When a widget's query, or a card run, names more projects than LWQL_MAX_MEMBER_PROJECTS
    # Changed in phase 2: the REST door checks the body's shape first, so a write of 101 ids answers
    # "validation_error" (422) naming the field queries.0.projects. The service keeps the same cap
    # as a second guard, which answers "dashboard_widget_definition_refused" to a caller that skips the door.
    Then a write over the REST door is refused with the code "validation_error" (422), naming the field "queries.0.projects"
    And a card run over the tRPC door is refused by the schema, with the message "projects holds at most 100 ids"
    And a write of 101 ids is refused so
    And the editor offers no further project once the maximum is picked
    # Evidence: the refusal quoted from one dashboard API write of 10,001 ids, with the body size

  @integration
  Scenario: AC207d Project: a project that gets read access later is read without a new save
    Given a widget storing project "C", opened by a member who cannot read "C"
    When that member is given access to "C" and reloads
    Then the card draws "C"'s rows
    # Evidence: two haven browser screenshots, before and after the grant

  @unit @integration
  Scenario: AC208 Project: a widget naming a project the viewer cannot read draws the no-access state, on that card only
    Given a widget storing project "C" and a viewer who cannot read "C", whether "C" was revoked after the save, deleted or archived
    When the viewer opens the board
    Then the card draws nothing from "C" and says "You can't read a project this widget uses"
    And the card never names "C", shows its rows or says whether "C" exists
    And the board's other widgets draw as usual
    And no statement of the card reached the store
    # Why: a deliberate change from the tasks#1028 text, which named the project; naming it tells a
    # reader that an id they cannot read exists (@advisor, 2026-10-29)
    # Evidence: a haven browser screenshot as the viewer, the tRPC answer quoted, and the ClickHouse query log showing no statement for the card

  @unit @integration
  Scenario: AC208b Project: an editor sees the hidden project as a count and removes it by position
    Given the viewer of AC208 may edit the board
    When they open the card's editor
    Then the project row shows the projects they can read plus "1 project you can't read"
    And "Remove" on that entry drops it, and no other action changes it
    # Evidence: a haven browser screenshot of the editor row

  @unit @integration
  Scenario: AC208c Project: an alert or a scheduled report never reads a project its owner cannot
    Given a widget storing project "C" that the alert's owner cannot read
    When the alert or the report runs
    Then the run is refused with the code "project_not_found" and reads nothing from "C"
    And the refusal is reported as AC187 reports a board the owner cannot open
    # Alerts and reports watch chart-builder graphs today, not widget queries. The rule binds the
    # member resolver any such run uses: an owner without read access gets project_not_found.
    # Evidence: the refusal quoted from the alert's run history

  @unit @integration
  Scenario: AC208d Project: a crafted card run naming another organization's project is refused
    Given a member of organization "X" and a project "Z" of organization "Y"
    When a hand-made tRPC request to analytics.lwql.query names "Z" in projects
    Then it is refused with the code "project_not_found" and the status 404
    And the body is the one a missing id gets, byte for byte
    # Evidence: two real curl answers for "Z" and for an id that does not exist, diffed

  @unit @integration
  Scenario: AC209 Params: changing a parameter runs the preview again, and Undo puts the old value back
    Given a member changes a query's sources, or its projects, in the editor
    Then the preview runs again with the new values, before anything is saved
    And after saving, Undo puts back the sources and projects the query had, including none
    # Evidence: a haven browser walk through change, preview, save and Undo

  @unit @integration
  Scenario: AC210 Compatibility: a widget saved before projects existed reads the board's project
    Given a widget saved before this change, storing no projects, and, for a stock one, the list of the catalogue before it
    When its card runs
    Then it reads its board's project with the sources it stored, or ["application"] when it stored none
    And reading it, or saving another change to it, stores no projects on the query
    # Evidence: a haven browser screenshot of a seeded old widget, and its stored JSON before and after a save

  @unit @integration
  Scenario: AC210b Compatibility: the dashboard API, the CLI and the MCP tools read and write projects beside sources
    Given an API key that may edit a board's widgets
    When it adds a widget whose query has "projects": ["A", "B"] through REST, through `langwatch dashboard widget add --projects A,B`, or through the MCP widget tools
    Then the widget reads back that list on that query at all three
    And an update that names no "projects" keeps the list stored under the query's name
    And an update that sends "projects": null clears it, so the query reads the board's project
    And a widget stored without projects reads back without a "projects" key
    # Evidence: the REST body, the CLI output and the MCP tool result for one widget, quoted

  @unit @integration
  Scenario: AC210c Compatibility: a write naming a project that does not exist, lies in another organization or cannot be read is refused alike
    When a widget's query names such a project
    Then the write is refused with the code "project_not_found" and the status 404, for all three
    And the three bodies are equal byte for byte and name no project id
    # Evidence: three real curl answers, diffed

  @unit
  Scenario: AC210e Compatibility: a project key cannot change the SQL of a widget whose stored query names other projects
    # Own call (batch 12): intended. New SQL would read projects the key cannot, so the write
    # judges the merged queries, stored projects included, and refuses it alike (AC210c).
    Given a widget whose stored query names its own project and another
    When a project key updates that query's SQL without sending projects
    Then the write is refused with the code "project_not_found" and the status 404
    And the stored definition is unchanged

  @unit
  Scenario: AC210f Compatibility: a member who is no admin cannot name an aggregate project in a widget
    # Own call (batch 13): ADR-177 makes an aggregate project admin-only, and the batched grant
    # read applies that gate, so the write refuses it with the id-free 404 of AC210c.
    When a member who is not an organization admin saves a query naming an aggregate project
    Then the write is refused with the code "project_not_found" and the status 404
    And the body equals the body for a project that does not exist

  @integration
  Scenario: AC210d Rollback: a rollback is not supported for this feature
    When the previous release reads a widget this release saved
    Then it shows multi-project widgets for the board's project only
    And the release notes say so
    # Evidence: the release-notes line "Rolling back shows multi-project widgets for the board's project only"

  @unit
  Scenario: AC211 Insight: the daily insight gate validates a statement with the card's binder
    Given a finding whose statement reads the sources parameter and one that assigns a reserved name
    When the insight gate checks them
    Then the first is kept and the second is dropped, as the card would refuse it
    # The gate never runs the statement; the replay is the card's own run
    # Evidence: the gate's kept and dropped findings, quoted

  @unit
  Scenario: AC213 Diagnostics: a card shows what the server limited as one (i) line
    Given a card whose run answered SHARE_WINDOW_LIMITED or GRANULARITY_COARSENED
    Then the card shows one (i) line holding the messages of those diagnostics
    And a card whose run was not limited shows no such line
    And the line names no project and counts none
    # Evidence: a haven browser screenshot of a limited card and of an unlimited one

  @unit
  Scenario: AC213d Diagnostics: the (i) line speaks plain words, never a parameter name
    Given a run answering SHARE_WINDOW_LIMITED, SOURCES_IGNORED or GRANULARITY_COARSENED
    Then its message names no placeholder in braces and no request-internal term such as origin, trace or span
    And SOURCES_IGNORED reads "This query doesn't read the sources you picked, so they change nothing it counts."

  @unit
  Scenario: AC213b Diagnostics: a card leaves SOURCES_IGNORED to its sources line
    Given a widget whose query does not read {dashboard_context_sources:Array(String)}
    When its run answers a SOURCES_IGNORED diagnostic
    Then the card's (i) line leaves that diagnostic out
    And the sources line already says the widget counts every source
    And no card footer shows the "{dashboard_context_sources}" placeholder
    # The diagnostic is written for the query's author (CLI, MCP, the editor); a reader never wrote the SQL

  @unit
  Scenario: AC213c Sources line: a view named with its database still keeps its origin
    Given a widget whose query reads "langwatch.trace_metrics" or "analytics.trace_metrics" and not {dashboard_context_sources:Array(String)}
    Then its sources line says "Sources: all sources"
    And never that sources don't apply
    # The database a deployment serves the views from differs: "langwatch" on Cloud, "analytics" by default

  @unit
  Scenario: AC212 Skill: the dashboard-widgets skill teaches projects, the reserved names and params
    Given Langy builds or edits a widget with the dashboard-widgets skill
    Then the skill names {dashboard_context_sources} and {dashboard_context_projects} as reserved, the type Array(String), that a query is kept to its sources only where its SQL reads the first, that `projects` defaults to the board's project, and that every run answers with params, a flat map of each declared placeholder by its SQL name, and diagnostics, which say when the server limited the run or ignored a setting (SHARE_WINDOW_LIMITED, SOURCES_IGNORED, GRANULARITY_COARSENED)
    And it shows `--projects A,B` and the queries file's "projects"
    # Evidence: the compiled skill text, quoted

  # ---------------------------------------------------------------------------
  # What a card says: names, not internal ids, and a sources line only when it informs
  # ---------------------------------------------------------------------------
  # Why: the owner read "Sources: application", "Sources don't apply: ..." and bar labels such as
  # "__internal__suite_..." on the template boards as internal noise (2026-11-24).
  # How: a card shows its sources line only when the line changes how its figures read; a stock
  # widget labels a suite, a prompt version, a scenario or a topic by the name a person gave it.

  @unit @integration
  Scenario: AC240 Card sources line: a widget counting only the default application source shows no sources line
    Given a widget whose every query reads the sources parameter and counts only "application", stored or by default
    When its card is drawn
    Then the card shows no sources line
    And its editor still names the sources as pills

  @unit
  Scenario: AC240b Card sources line: a widget whose views keep no origin shows no sources line
    Given a widget whose queries read only views with no origin, such as simulations or the per-minute rollups
    When its card is drawn
    Then the card shows no sources line

  @unit
  Scenario: AC240c Card sources line: a widget counting more or other sources than the default names them
    Given a widget whose queries count "application" and "langy", or each count a different list, or ignore the parameter and count every origin
    When its card is drawn
    Then the card names them in plain words, as "Counts: your app and Langy", each query's own list, or "Counts everything, tests included."
    And a widget with no source picked says "Pick at least one source."

  @unit
  Scenario: AC241 Widget labels: the test pass rate widget names each suite by its own name
    Given scenario runs of a suite, runs started from the platform, runs an SDK sent with its own set id and runs with no set id
    When the "Do my test suites keep passing?" widget runs
    Then a suite's bar reads the suite's name, never its internal set id
    And the platform's runs read "Tests run by hand", an SDK set reads the set id its author chose, and no set id reads "default"
    And a suite that no longer exists reads "Untitled test suite"

  @unit
  Scenario: AC241b Widget labels: a managed prompt version reads as its prompt handle and number
    Given a widget that marks or compares prompt versions, such as the resolved trend or the by-customer change widget
    When a trace's managed prompt version is named
    Then it reads as the prompt's handle and version number, never the version id
    And a version sent only in metadata reads as the value sent

  @unit
  Scenario: AC241c Widget labels: a scenario or a topic with no name reads as unnamed, never as its id
    Given a scenario run or a topic whose name is empty
    When a stock widget lists it
    Then it reads "Unnamed scenario" or "Unnamed topic"

  @unit
  Scenario: AC242 Widget cards speak the reader's words: no request-internal terms on any card face
    Given every stock widget, from the catalogue and from the gallery templates
    When its card face, info tip, title and setup step are read
    Then none says trace, span, bucket, p95, p99, percentile, evaluator, LangWatchQL, LWQL, metadata, thread_id, user_id, origin or judge
    And the card says request, conversation, answer, automatic check, "1 in 20" or "over time" instead
    And those terms may still appear in the widget's queries, keys and setup code

  @unit
  Scenario: AC242b Model usage: each model's share is of the requests that call a model
    # Why: "Share of model requests" showed 1% for 14 of about 38 model requests, divided by every
    # request in the period (2026-11-24).
    Given the "Which models does my agent use?" widget
    Then each model's share divides its requests by the requests that call at least one model
    And a request that calls two models counts for both

  @integration
  Scenario: AC242c Widget cards: a narrow card wraps its title to a second line
    Given a board whose cards are narrow, as with Langy's panel open beside it
    When a card's title does not fit on one line
    Then it wraps to a second line and is cut only past that, never to a few letters

  @integration
  Scenario: AC242d Widget cards: the chart fits between the title and the footer
    Given a card whose title wraps to a second line, or whose footer names its sources
    When its chart draws
    Then the chart takes the room the title, actions and footer leave, measured on the card
    And the footer is never covered or cut, and the chart's last row is never under the footer

  # ---------------------------------------------------------------------------
  # Why: one fixed prompt per action read the same on every card, the buttons showed whether or
  # not anything was wrong, a click did not say what was clicked, and the draft showed the
  # widget's raw queries to the person sending it (owner, 2026-11-24).
  # How: each catalogue widget declares its own prompts; the widget's code reports whether its
  # problem shows; a click names its kind and raw value; the queries ride in the context.

  @unit
  Scenario: AC243 Widget actions: each catalogue widget asks Langy its own question for each action and each kind of value
    Given a catalogue widget that declares buttons and click prompts
    When the member clicks one of its buttons, or a value of a kind it declares a prompt for
    Then the draft is that widget's own prompt, naming the card's title and the board's period in words
    And a clicked value fills its place in the prompt, a day in words such as "3 November 2026"
    And a click on a kind the widget declares no prompt for drafts a general question about that value
    And every widget's prompts are free of em dashes and query language

  @unit @integration
  Scenario: AC244 Widget actions: Investigate and Propose a fix show only while the widget reports its problem
    Given a catalogue widget whose Investigate or Propose a fix shows "when the problem is on the card"
    When its code reports the problem, such as the error rate rising or a failure in the period
    Then the card shows those buttons under its chart
    And when the code reports no problem, never reports, or a face such as no data covers the
      chart, the card shows none of them
    And a button the widget declares for always, because the widget exists to name a problem, always shows
    # Decision: the frame posts `lw:signal` with `{ problem }` only when it changes; the host reads it with Zod

  @unit @integration
  Scenario: AC245 Chart asks: a click says what kind of value was clicked, its raw value and the bucket it starts
    Given a widget whose chart, bar list, legend or table offers clicks, with Langy available
    When the member clicks a value
    Then the frame sends the value's kind, such as day, model or topic, its label and its raw value
    And a click on a point in time sends only the series under the pointer and the bucket's start
      as an ISO instant
    And an hour's label names its month, day and hour, such as "Dec 7, 2 AM", and a day's "Dec 7"
    And the host drops a bucket that is no instant and cuts every text to length

  @unit
  Scenario: AC246 Chart asks: a table row is a button that asks Langy about that row
    Given a table widget that declares a click prompt for its rows, such as models, topics or errors
    When Langy is available
    Then each row is a keyboard-reachable button named "Ask Langy about" and its label
    And clicking it, or pressing Enter or Space on it, asks about that row with its kind and value
    And a link inside the row opens its target without asking

  @unit @integration
  Scenario: AC247 Langy drafts: the visible draft is in the reader's words, the queries ride in the context
    Given any draft about a widget: Ask Langy, a button, a chart click or a menu action
    Then the draft the member reads names no query, view or function and no ISO instant
    And the widget is attached as a context the member sees by its name, carrying its
      description, stored prompt, clicked value, the period as instants and its LangWatchQL

  # ---------------------------------------------------------------------------
  # No error is not success (owner, 2026-11-24)
  # ---------------------------------------------------------------------------
  # Why: "Is my agent working right now?" asked Langy for a "success rate" that only counted
  # requests without an error; a request can run without an error and still answer wrong.
  # Success comes from an outcome the app sends, the conversation outcome judge or a test verdict.

  @unit
  Scenario: AC248 Widget words: a card never calls requests without an error a success
    Given every stock widget, from the catalogue and from the gallery templates
    When a widget counts requests or sessions only by whether they hit an error
    Then its title, info tip, card face and Langy prompts call them "without an error" or name the error rate
    And none of them says success, successful or succeed
    And "Is my agent working right now?" asks Langy for the share of requests without an error
    And a widget that reads a sent outcome, the outcome judge or a test verdict keeps its success words

  @unit
  Scenario: AC248b Widget words: a cost card with only errors to go on offers to score how conversations end
    Given the "What does each request without an error cost me?" widget on a board with requests
    Then it shows the cost per request without an error
    And it says it can't tell which answers were right yet
    And it offers to score how conversations end, and, when Langy is available, to ask Langy to set it up
  # Widgets Langy builds: themed, sized to their card, made from a dashboard question
  # ---------------------------------------------------------------------------

  @unit
  Scenario: AC260 Langy widgets: the skill teaches the theme's colours, never fixed ones
    Given Langy builds a widget with the dashboard-widgets skill
    Then the skill names the colour variables the frame sets for the dashboard's theme, such as var(--chakra-colors-fg) and var(--chakra-colors-bg-card)
    And it says never to write a hex colour, white or a light background, so a tile stays readable in dark mode
    And its worked example uses only those variables
    # Evidence: the compiled skill text, quoted

  @integration
  Scenario: AC260b Langy widgets: switching the theme repaints a widget in the new colours
    Given a board with a widget open in the light theme
    When the reader switches to the dark theme
    Then the widget's frame starts again with the dark theme's colour variables
    # The frame reads the colours when it loads, after the new theme has painted, not when it began

  @unit
  Scenario: AC261 Langy widgets: the skill teaches a widget to fill its card
    Given Langy builds a widget with the dashboard-widgets skill
    Then the skill says a new widget lands half the board wide and about 200 px tall inside
    And it says to fill the card with height 100%, a chart in the space left, and never a fixed pixel height
    And its worked example fills the card
    # Evidence: the compiled skill text, quoted

  @unit
  Scenario: AC262 Langy widgets: a prebuilt chart with no height fills its card
    Given a widget draws a @langwatch/charts chart and passes no height
    Then the chart takes the height of the card it sits in, so no bar is cut off at the default size
    And it keeps a minimum height when its parent gives it none
    And a height the widget passes still wins

  @unit
  Scenario: AC263 Langy widgets: the skill reads one view of the schema, not all of it
    Given Langy builds a widget with the dashboard-widgets skill
    Then the skill says to save the schema to a file and read the view names, then the one view it needs
    And it names the common views: trace_metrics for traces, cost and latency, evaluation_metrics for evaluations, judgments for Instant Eval verdicts
    And it says a query reads the dashboard's period through the reserved period names, never a fixed window such as the last 400 days
    # A turn that printed the whole schema (465 KB) took 60 model calls and five minutes for one chart

  @unit
  Scenario: AC264 Langy widgets: a data question asked with a dashboard open becomes a widget on it
    Given a member has a dashboard open and asks Langy a question about their data, such as "Is our AI saving us time?"
    Then Langy's rules send it to the dashboard-widgets skill
    And the answer is a widget added to that dashboard, not a chart drawn only in the chat
    # Langy's rules are the same for every model; nothing here is written for one provider

  @unit
  Scenario: AC264b Langy widgets: a question from a board's ask bar asks for a widget on that board
    Given a member types "Is our AI saving us time?" in the "What do you want to know?" bar of a dashboard they saved
    Then the board context sent with the question says to answer by adding a widget to that dashboard, then say the answer in a sentence
    And on a From LangWatch dashboard, which is read-only, the context asks for no widget

  @unit
  Scenario: AC264c Langy widgets: a broad question still ends in a widget on the board
    Given Langy builds a widget with the dashboard-widgets skill for a broad question such as "Is our AI saving us time?"
    Then the skill says to chart the one or two numbers in the project's traces that speak to it and say what the widget cannot tell
    And to stay in the skill until the widget is on the board, without switching skills or looking outside the LangWatch data

  @unit
  Scenario: AC264d Langy follow-ups: a question from a board's ask bar names that board as where it came from
    Given a member asks Langy from the ask bar, the suggested questions or "Add a widget" of a board
    Then the ask carries that board as where it came from, the stored board's id on a new board

  @unit
  Scenario: AC264e Langy follow-ups: a second question from the same board continues the conversation
    Given a member asked Langy a question from a board, and that started a conversation
    When they ask another question from the same board within 6 hours, with that conversation still open
    Then Langy sends it in that conversation, keeping its messages, instead of starting a new one

  @unit
  Scenario: AC264f Langy follow-ups: another board, a stale conversation or a new chat starts a new conversation
    Given a member asked Langy a question from a board, and that started a conversation
    When they ask from another board, or more than 6 hours later, or after New chat or opening another conversation
    Then Langy starts a new conversation for the question

  @unit
  Scenario: AC265 Langy widgets: the skill bounds every read by the dashboard's period
    Given Langy builds a widget with the dashboard-widgets skill
    Then its trace_metrics subselect is bounded below and above by the dashboard's period
    And it names TIME_RANGE_REQUIRED and UNBOUNDED_TIME_RANGE, says a bound under OR does not count, and says to add a bound the scan can use and run again
    # Evidence: the compiled skill text, quoted

  @unit
  Scenario: AC265b Langy widgets: a refused or too-heavy query is narrowed, never saved as it is
    Given Langy builds a widget with the dashboard-widgets skill
    Then the skill says a refusal or query_memory_exceeded means a narrower query, and never to save it as it is

  @unit
  Scenario: AC265c Langy widgets: the skill's design rules make a widget tell its story
    Given Langy builds a widget with the dashboard-widgets skill
    Then the skill says the title states the takeaway or asks the question
    And it says never to draw a pie or donut for more than 3 parts

  @unit
  Scenario: AC265d Langy widgets: a widget leaves error and empty states to the frame and reads completeness
    Given Langy builds a widget with the dashboard-widgets skill
    Then the skill says to read the result's completeness and points to the widget standard
    And it no longer tells a widget to render its own error, loading and empty branches

  @unit
  Scenario: AC265e Langy widgets: every number opens its traces over the dashboard period, and a ranked list is a Leaderboard whose rows open theirs
    Given Langy builds a widget with the dashboard-widgets skill
    Then the skill says every number opens its traces
    And it says a ranked list is a Leaderboard, never a table
    And each Leaderboard row's link passes the dashboard period as startDate and endDate

  # ---------------------------------------------------------------------------
  # Guard rails
  # ---------------------------------------------------------------------------

  @integration
  Scenario: AC11 Existing boards are unaffected
    Given a board created before this change
    Then its widgets keep their stored code, labels and number format
    # Decision: no migration of stored widget code in this PR; new templates only

  # --- AC Coverage Map ---
  # AC 1: "The empty board has no 'Add a block' box" (replaced by langwatch/tasks#911: every empty board shows one view) → Scenario: Boards: every empty board shows one view
  # AC 2: "Template cards say what the board shows" → Scenario: AC2 Template cards say what the board shows
  # AC 3: "A status tile without an earlier period says so" → Scenario: AC3 A status tile without an earlier period says so
  # AC 4: "Money has cents" → Scenario: AC4 Money has cents
  # AC 5: "The board uses a wide screen" → Scenario: AC5 The board uses a wide screen
  # AC 6: "Template tables are shorter than template charts" → Scenario: AC6 Template tables are shorter than template charts
  # AC 7: "The board shows data age and can refresh" (changed by langwatch/tasks#911: no data age; Refresh now moves into the period menu) → Scenario: AC7 Refresh sits inside the period menu
  # AC 8: "An MCP agent adds a widget to a board" → Scenario: AC8 An MCP agent adds a widget to a board; Scenario: AC8b add_dashboard_widget rejects an unknown dashboard; Scenario: AC8c An agent reads a Dashboards board by its id
  # AC 9: "The docs explain how to build boards from an agent" → Scenario: AC9 The docs explain how to build boards from an agent
  # AC 10: "A non-empty board still offers a way to add a widget" → Scenario: AC10 A non-empty board still offers a way to add a widget
  # AC 19: "One control for range, grain and refresh, with Live" (added by langwatch/tasks#911: the refresh menu moves into the period control) → Scenario: AC19 One control sets the range, the grain and the refresh; Scenario: AC19b A grain that does not fit the range cannot be picked; Scenario: AC19c Live is the last hour, rolling, refreshed every minute; Scenario: AC19d A fixed range moves its end to now on each refresh
  # AC 11: "Existing boards are unaffected" → Scenario: AC11 Existing boards are unaffected
  # AC 12: "A picked question adds its widget and seeds Langy" (added by langwatch/tasks#911: the picker adds widgets and drafts Langy, no longer only asks) → Scenario: AC12 A picked question adds its widget and seeds Langy; Scenario: AC12b Without Langy a picked question still adds its widget; Scenario: AC12c A failed add takes the widget off again and does not seed Langy
  # AC 13: "An empty widget tells a quiet period from a missing source" (added by langwatch/tasks#911: no rows no longer means not connected) → Scenario: AC13 A quiet period does not ask the member to connect a source; Scenario: AC13b A source that was never set up shows its setup step; Scenario: AC13c Every template widget checks its own source
  # AC 14: "Reviewer thumbs are named as reviewer thumbs" (added by langwatch/tasks#911: the annotations table holds reviewer thumbs, not user feedback) → Scenario: AC14 Reviewer thumbs are named as reviewer thumbs
  # AC 15: "One catalogue of widgets and templates, from the dashboards library" (added by langwatch/tasks#911: the library is the guide for what to build) → Scenario: AC15 Every widget answers a question from the question tree; Scenario: AC15b A project's preloaded boards never repeat a widget; Scenario: AC15c The prototype's boards are the starter set, under the My agent at a glance name
  # AC 16: "The picker offers the catalogue" (added by langwatch/tasks#911: the picker moves from answer shapes to the question tree; changed 2026-11-24: one list ranked by what customers ask most) → Scenario: AC16 The picker offers every catalogue widget that has code, most asked-about first
  # AC 17: "Everything is listed, coming soon until built" (changed by langwatch/tasks#911 on 2026-10-07: only what is built is offered) → Scenario: AC17 Only what is built is offered
  # AC 18: "Default Langy prompts" (added by langwatch/tasks#911) → Scenario: AC18 Every widget and template carries a default Langy prompt
  # AC 40: "Answer quality: how conversations ended" → Scenario: AC40 Answer quality: How conversations ended reads the app's outcome first, then the judge
  # AC 41: "Answer quality: unanswered by topic" → Scenario: AC41 Answer quality: Unanswered, by topic is the refused share of closed conversations per topic
  # AC 42: "Answer quality: judges vs reviewers" → Scenario: AC42 Answer quality: Judges vs reviewers scores agreement per week from reviewer thumbs
  # AC 43: "Answer quality: to review" → Scenario: AC43 Answer quality: To review lists failed checks from the last 3 days with one random audit
  # AC 44: "Answer quality: retrieval or generation" → Scenario: AC44 Answer quality: Retrieval or generation splits failed searches by cause
  # AC 45: "Answer quality: empty retrieval rate" → Scenario: AC45 Answer quality: Empty retrieval rate counts questions whose search returned nothing
  # AC 46: "What users ask: requests my agent cannot serve" → Scenario: AC46 What users ask: Requests my agent cannot serve counts capability gaps per topic
  # AC 47: "What users ask: rising and new topics" → Scenario: AC47 What users ask: Rising and new topics compares topic shares with the period before
  # AC 48: "What users ask: topics people ask about" → Scenario: AC48 What users ask: Topics people ask about shows volume, success and cannot-do per topic
  # AC 49: "What users ask: asked again" → Scenario: AC49 What users ask: Asked again shows misread conversations and returning users
  # AC 60-71: "Where my agent breaks" and "Release check" widgets are built from the prototype's cards → Scenario: AC60 to Scenario: AC71
  # AC 80-93: "The boards preloaded for one agent kind are built" (By customer, Call quality, Field accuracy, Outputs users keep, Risk sign-off) → Scenario: AC80 By customer: the board groups by the first key the traces carry; Scenario: AC80b By customer: no grouping key says what to send; Scenario: AC81 By customer: conversations by customer with each one's share; Scenario: AC82 By customer: one row per customer with pass rate, the period before and AI cost; Scenario: AC83 By customer: pass rate on the newest prompt version against the one before; Scenario: AC84 By customer: spend by customer, top six; Scenario: AC85 Call quality: reply time by stage; Scenario: AC86 Call quality: calls not ended and repeated sentences; Scenario: AC87 Field accuracy: accuracy per field and document type; Scenario: AC88 Field accuracy: share sent to human review; Scenario: AC89 Outputs users keep: drop-off after generation; Scenario: AC90 Risk sign-off: sign-off status; Scenario: AC91 Risk sign-off: policy checks with their margin; Scenario: AC92 Risk sign-off: review queue; Scenario: AC93 Risk sign-off: change log
  # AC 100-106: "Templates library" (AC100 retired: the sidebar has no Browse templates item; a new board offers the templates) → Scenario: AC100b Templates library: the library is behind the dashboards gate; Scenario: AC101 Templates library: All lists one template per job, most needed first; Scenario: AC102 Templates library: search matches name, job, widget questions and agent kinds; Scenario: AC103 Templates library: one category chip and one agent-type chip narrow the finder; Scenario: AC104 Templates library: the search and filters are kept in the address; Scenario: AC105 Templates library: no match says so and offers to clear the filters; Scenario: AC106 Templates library: a template creates a board for the whole project
  # AC 110-113: "Widget description: the description moves from the stored code to an info tip on the card" → Scenario: AC110 Widget description: a built widget carries its description, not in its code; Scenario: AC111 Widget description: the card shows the description behind an info icon; Scenario: AC112 Widget description: a widget without a description has no info icon; Scenario: AC113 Widget description: the description is stored and kept when the code is edited
  # AC 114-116: "Widget fit: a short card keeps its empty face usable" → Scenario: AC114 Widget fit: the empty face fits a short card; Scenario: AC115 Widget fit: a widget is never shorter than its title and one-row empty face; Scenario: AC116 Widget fit: every built widget is at least the minimum height
  # AC 107c-107e: "Templates library: cards like the prototype" (changed by langwatch/tasks#911 on 2026-10-07: compact cards with no labels, so AC107e is gone; the finder's own scenarios are in dashboards-finder.feature) → Scenario: AC107c Templates library: each card reads like the prototype's; Scenario: AC107d Templates library: a card previews the template's real board
  # AC 107-109: "Sidebar menu" (changed by langwatch/tasks#911: stars replace sharing and the default board; Share and Set as default are gone, Move up/down added) → Scenario: AC107 Sidebar menu: each board offers its actions in order; Scenario: AC107b Sidebar menu: reorder is bounded by the Pinned list's ends; Scenario: AC109 Sidebar menu: Duplicate copies the board and its widgets
  # AC 150-159: "Dashboards page and favourites" (changed by langwatch/tasks#911: the All dashboards page is gone, nothing but My dashboard is pinned automatically) → Scenario: AC155 Move up and Move down reorder the member's pins; Scenario: AC155b Pins the section does not show keep their place in the pin order; Scenario: AC156 No board is pinned unless the member pins it; Scenario: AC157 Pins are per member (AC159 "No sharing control appears anywhere" is retired by AC170-186)
  # AC 170-186: "Board scope: Only me, Project, Organization" (owner decisions, 2026-10-09) → Scenario: AC170 Scope: a new board starts at Project and My dashboard at Only me; Scenario: AC171 Scope: an Only me board exists for its author alone; Scenario: AC172 Scope: an Organization board is listed in every project of its organization; Scenario: AC173 Scope: an Organization board is read-only outside the project that owns it; Scenario: AC174 Scope: only the author changes a board's scope; Scenario: AC175 Scope: any board can be set to Only me, My dashboard like any other; Scenario: AC176 Scope: a narrower scope keeps other members' pins; Scenario: AC177 Scope control: the board header shows the scope beside the title; Scenario: AC178 Scope control: the sidebar menu offers the same three choices; Scenario: AC179 Scope change: it asks first only when someone loses the board; Scenario: AC180 Scope change: any other change is made at once and offers Undo; Scenario: AC181 Sidebar: scope marks and the organization's group; Scenario: AC182 Organization board: the Project chip says whose data it shows; Scenario: AC183 A board the reader may not open is not available; Scenario: AC184 View-only: a board the reader cannot edit offers no edit control; Scenario: AC185 View-only: Duplicate to edit makes the reader's own copy; Scenario: AC186 Scope: the migration keeps today's audience
  # AC 187-189: "Board scope: what the access-control review closed" (2026-10-09: automation reads, archived projects, projects with Dashboards off) → Scenario: AC187 Scope: an alert or a scheduled report reads nothing from an Only me board; Scenario: AC188 Scope: an Organization board of an archived project is listed nowhere; Scenario: AC189 Scope: board scope reaches only a project where Dashboards is switched on
  # AC 190-195: "Dashboards show your agent, not Langy's work for you" (owner, 2026-10-09; sources, owner, 2026-10-28) → Scenario: AC190 Sources: a run whose sources leave langy out counts none of Langy's traces or their rows; Scenario: AC191 Langy: a widget's own origin filter keeps its meaning; Scenario: AC192 Langy: data that is Langy's own is not filtered; Scenario: AC193 Sources: a run whose sources hold every origin reads every trace, Langy's included; Scenario: AC194 Langy: a query run outside a board is not scoped; Scenario: AC195 Langy: per-minute rollups cannot leave Langy out yet
  # AC 200: "A widget query's sources" (owner, 2026-10-28; replaces the board's Langy traces setting) → Scenario: AC200 Sources: each query shows its sources as pills, and the card names them; Scenario: AC200b Sources: a query saved with picked sources counts only traces of those origins; Scenario: AC200d Sources: only a member who can edit the board changes them; Scenario: AC200f Sources: a query that stores none counts application traces; Scenario: AC200g Sources: changing them runs the preview again; Scenario: AC200h Sources: a From LangWatch board's widgets count the sources their definitions declare; Scenario: AC200i Sources: the dashboard-widgets skill tells Langy about a query's sources; Scenario: AC200j Sources: the API and the CLI read and write a query's sources; Scenario: AC200k Sources: Undo puts a query's sources back, including back to none; Scenario: AC200l Sources: other counts every origin outside the known ones; Scenario: AC200m Sources: a query with no source picked counts nothing and says so; Scenario: AC200n Sources: an unknown source is refused at every door; Scenario: AC200o Sources: a new widget's query counts application traces
  # AC 201: "A custom widget reads what its query asks for" (owner, 2026-10-28) → Scenario: AC201 Widget data: a query whose sources hold langy reads Langy's turns, the gateway-stored ones included; Scenario: AC201b Widget data: a query left at the default leaves Langy's turns out; Scenario: AC201c Widget data: every run is bound to the period and grain the board shows; Scenario: AC201d Widget data: a changed query never shows an earlier answer
  # AC 202-213: "A widget query's parameters: sources and projects" (owner, 2026-10-29; langwatch/tasks#1025, #1028) → Scenario: AC202 Stock widgets: every stock query that names an origin-bearing view reads the sources parameter; Scenario: AC202b Stock widgets: each stock widget declares its own list of sources; Scenario: AC202c Stock widgets: each widget family declares the list tasks#1025 names, and a change-table row carries any other; Scenario: AC202d Stock widgets: a widget whose list did not change returns the same rows; Scenario: AC202e Stock widgets: the Source column counts missing origins as application and unlisted ones as other; Scenario: AC202f Stock widgets: a widget that reads a view with no origin stores no sources and its editor says they do not apply; Scenario: AC203 Sources: a query reading the parameter is kept to the list it stores; Scenario: AC204 Sources: SQL that does not read the parameter counts every origin and says so; Scenario: AC204b Sources: the editor's sources row is disabled, with a reason, while the SQL ignores the parameter; Scenario: AC204c Sources: a placeholder only in a comment or a literal does not count as reading the parameter; Scenario: AC205 Sources: a query declaring the parameter with another type is refused; Scenario: AC205b Params: a query cannot assign or alias a reserved name; Scenario: AC206 Project: a card reads the board's project unless its query names others; Scenario: AC206b Project: a group project reads the members its grants share, each from its own date; Scenario: AC206c Project: an organization board reads the project its Project chip names; Scenario: AC207 Project: the editor offers only the projects the member can read; Scenario: AC207b Project: a query saved with picked projects reads only those projects, in the order picked; Scenario: AC207c Project: a query stores at most as many projects as a member's list may hold; Scenario: AC207d Project: a project that gets read access later is read without a new save; Scenario: AC208 Project: a widget naming a project the viewer cannot read draws the no-access state, on that card only; Scenario: AC208b Project: an editor sees the hidden project as a count and removes it by position; Scenario: AC208c Project: an alert or a scheduled report never reads a project its owner cannot; Scenario: AC208d Project: a crafted card run naming another organization's project is refused; Scenario: AC209 Params: changing a parameter runs the preview again, and Undo puts the old value back; Scenario: AC210 Compatibility: a widget saved before projects existed reads the board's project; Scenario: AC210b Compatibility: the dashboard API, the CLI and the MCP tools read and write projects beside sources; Scenario: AC210c Compatibility: a write naming a project that does not exist, lies in another organization or cannot be read is refused alike; Scenario: AC210e Compatibility: a project key cannot change the SQL of a widget whose stored query names other projects; Scenario: AC210f Compatibility: a member who is no admin cannot name an aggregate project in a widget; Scenario: AC210d Rollback: a rollback is not supported for this feature; Scenario: AC211 Insight: the daily insight gate validates a statement with the card's binder; Scenario: AC213 Diagnostics: a card shows what the server limited as one (i) line; Scenario: AC213d Diagnostics: the (i) line speaks plain words, never a parameter name; Scenario: AC212 Skill: the dashboard-widgets skill teaches projects, the reserved names and params
  # AC 196-197: "Board scope over REST: a key stands where its person does" (owner, 2026-10-10) → Scenario: AC196 Scope: a key that names a person reads and writes as that person over REST; Scenario: AC197 Scope: a key that names no person stands where a project credential does
  # AC 199: "Dashboards and Analytics Reports keep their boards apart" (changed on 2026-10-15: Dashboards v2 moves onto DashboardsV2 and DashboardWidget) → Scenario: AC199 Split: Dashboards and Analytics Reports each list and open only their own boards; Scenario: AC199b Split: a Dashboards delete removes the board and its stale copy, and keeps every Reports chart; Scenario: AC199c Legacy board: Langy saves a chart only onto a board made in Analytics Reports; Scenario: AC199d Split: a Reports delete leaves the Dashboards area unchanged; Scenario: AC199e Split: each existing board lands in Dashboards, Reports or both by what it holds; Scenario: AC199f Split: a copied board and widget keep their ids; Scenario: AC199h Split: the LangWatchQL views leave out the stale copies; Scenario: AC199i Split: a board made in Analytics Reports is not pinned and not Only me; Scenario: AC199j Split: a Reports write refuses the id of a board only Dashboards holds; Scenario: AC199k Split: a saved workbench chart is placed only on a Reports board; Scenario: AC199l Split: the public API reads Dashboards boards apart from the Reports boards; Scenario: AC199m Split: Analytics Reports keeps another member's Only me board hidden; Scenario: AC199n Split: the public API creates, renames and deletes Dashboards boards; Scenario: AC199o Split: a member's REST create follows the board scope rules; Scenario: AC199p Split: a board's widgets are a sub-resource of the board; Scenario: AC199q Split: /api/v1/dashboards is not there while Dashboards is off; Scenario: Split: /api/v1/dashboards stays shut when the Dashboards flag cannot be read; Scenario: AC199r Split: the Reports boards answer at /api/v1/analytics/reports; Scenario: AC199s Split: the CLI and MCP manage Dashboards boards at /api/v1/dashboards; Scenario: AC199t The MCP widget tools use only the board routes; Scenario: AC199u Split: /api/v1/dashboards answers by the API version the caller names; Scenario: AC199v Split: /api/dashboards answers as /api/v1/dashboards, deprecated; Scenario: AC199w Names: the SDKs call the Dashboards API dashboards and the Reports API analytics reports; Scenario: AC199x Names: the CLI has one dashboard tree and no old command names; Scenario: AC199y Names: the project-path dashboards read answers at /analytics/dashboards; Scenario: AC199z Names: Langy opens a Dashboards board in Dashboards and a report in Analytics Reports
  # AC 160-165: "Sidebar, My dashboard and From LangWatch" (langwatch/tasks#911; changed on 2026-10-08: My dashboard starts pinned) → Scenario: AC160 The dashboards area lands on My dashboard; Scenario: AC160b A member with no My dashboard gets one made, pinned for them; Scenario: AC160c A member who unpins My dashboard keeps it unpinned; Scenario: AC161 The sidebar lists Your dashboards, Pinned and From LangWatch in order; Scenario: AC161b Your dashboards: My dashboard first, then the team's unpinned boards by name; Scenario: AC161c Pinned shows only when the member has pins, in their own order; Scenario: AC162 The '+' on Your dashboards makes a blank board at once; Scenario: AC163 My dashboard cannot be deleted; Scenario: AC164 From LangWatch folds only when the member clicks it; Scenario: AC165 A pin can point at a From LangWatch board
  # Boards, From LangWatch and Langy drafts (langwatch/tasks#911) → the "Boards:", "From LangWatch:" and "Langy drafts:" scenarios
  # AC 120-126: "Ask Langy: hand any widget to Langy with a ready draft" → Scenario: AC120 Ask Langy: each widget card offers Ask Langy only when Langy is available; Scenario: AC120b Ask Langy: every widget on every board has Ask Langy, From LangWatch boards included; Scenario: AC121 Ask Langy: clicking drafts the widget's prompt with its name, queries and the period; Scenario: AC121b Ask Langy: clicking opens the widget in a centred dialog shaped like its card; Scenario: AC121c Ask Langy: in a room smaller than the smallest readable chart, the dialog scrolls; Scenario: AC121d Ask Langy: Langy stays usable above the widget dialog; Scenario: AC121e Ask Langy: clicking a value in the dialog drafts Langy about it, as on the card; Scenario: AC121f Ask Langy: the widget stays in Langy's context after the dialog closes; Scenario: AC121g Ask Langy: each chart asked about is one entry the member can remove; Scenario: AC121h Ask Langy: the widget rides as a widget chip, its queries never in the text; Scenario: AC122 Ask Langy: a widget without a stored prompt gets a fallback; Scenario: AC123 Ask Langy: the prompt is stored on built widgets and kept on edit and duplicate; Scenario: AC124 Chart asks: clicking a bar or a point drafts Langy about that category and the period; Scenario: AC124b Chart asks: a clickable bar is a keyboard-reachable button with a name; Scenario: AC124c Chart asks: a chart with nothing to investigate offers no click; Scenario: AC125 Widget actions: a problem widget offers its declared actions under the chart; Scenario: AC125b Widget actions: each action drafts its own prompt about the widget; Scenario: AC125c Widget actions: a widget that declares no actions shows no action row; Scenario: AC126 Widget asks on a new board store the board first; Scenario: AC126b Langy context: the open board is listed once, and a widget says what Langy reads; Scenario: AC126c Langy context: a board and a widget asked about again are still listed once
  # AC 130-139: "Picker filters: 'Add a widget' narrows like the templates finder" → Scenario: AC130 Picker filters: the picker offers the finder's search and chips; Scenario: AC131 Picker filters: chips narrow the widgets by category and agent type; Scenario: AC132 Picker filters: each chip counts the widgets it would show; Scenario: AC133 Picker filters: search matches the question, line, prompt, branch and agent kinds; Scenario: AC134 Picker filters: a category lists its branches as sections, the best-ranked first; Scenario: AC135 Picker filters: a widget picked from a filtered list is added and drafts its Langy prompt; Scenario: AC136 Picker filters: the filters reset when the picker closes; Scenario: AC137 Picker filters: no match says so and offers to clear the search and filters; Scenario: AC138 Picker filters: a row names the agent types its widget is made for; Scenario: AC139 Picker copy: a widget is named by its question in plain words; Scenario: AC139b Picker copy: a retired widget is not offered, and saved boards still draw it
  # AC 240-241: "What a card says: names, not internal ids, and a sources line only when it informs" (owner, 2026-11-24) → Scenario: AC240 Card sources line: a widget counting only the default application source shows no sources line; Scenario: AC240b Card sources line: a widget whose views keep no origin shows no sources line; Scenario: AC240c Card sources line: a widget counting more or other sources than the default names them; Scenario: AC241 Widget labels: the test pass rate widget names each suite by its own name; Scenario: AC241b Widget labels: a managed prompt version reads as its prompt handle and number; Scenario: AC241c Widget labels: a scenario or a topic with no name reads as unnamed, never as its id; Scenario: AC242 Widget cards speak the reader's words: no request-internal terms on any card face; Scenario: AC242b Model usage: each model's share is of the requests that call a model; Scenario: AC242c Widget cards: a narrow card wraps its title to a second line; Scenario: AC242d Widget cards: the chart fits between the title and the footer
  # AC 166b-166e: "The data completeness card counts each field against the requests it applies to" (owner, 2026-11-24) → Scenario: AC166b Data health: model name and cost count only the requests that call a model; Scenario: AC166c Data health: conversation id and user id rows show only for chat agents; Scenario: AC166d Data health: the headline names what is missing; Scenario: AC166e Data health: each gap asks Langy its own question and links to the fix
  # AC 243-247: "Per-widget Langy actions, problem-only Investigate, clicks that say what was clicked" (owner, 2026-11-24) → Scenario: AC243 Widget actions: each catalogue widget asks Langy its own question for each action and each kind of value; Scenario: AC244 Widget actions: Investigate and Propose a fix show only while the widget reports its problem; Scenario: AC245 Chart asks: a click says what kind of value was clicked, its raw value and the bucket it starts; Scenario: AC246 Chart asks: a table row is a button that asks Langy about that row; Scenario: AC247 Langy drafts: the visible draft is in the reader's words, the queries ride in the context
  # AC 248: "No error is not success" (owner, 2026-11-24) → Scenario: AC248 Widget words: a card never calls requests without an error a success; Scenario: AC248b Widget words: a cost card with only errors to go on offers to score how conversations end
  # AC 140-145: "Product direction: templates and widgets hand off to Langy; alerts and reports are widget actions" → Scenario: AC140 Template pick: the new board opens with the template's report drafted in Langy; Scenario: AC140b Template pick: without Langy the board is made and nothing is drafted; Scenario: AC141 Picker add: a picked widget drafts its own prompt with the widget, as Ask Langy does; Scenario: AC142 Widget menu: Set an alert drafts Langy to alert on that widget; Scenario: AC143 Widget menu: Send as a report drafts Langy to schedule that widget; Scenario: AC143b Widget menu: without Langy the menu offers no alert or report; Scenario: AC144 Template card: the primary button reads Add to this project; Scenario: AC145 Template card: a template already added shows Added, linking to its board; Scenario: AC145b Template card: a board made under a template's former name still counts as added
  # AC 214-217: "Widget UI fixes: whole-number count axes, partial cost words, change markers on hover, the Needs model line" (langwatch/tasks#1187, 2026-11-21) → Scenario: AC214 Count axis whole numbers; Scenario: AC215 Partial cost: no span priced; Scenario: AC215b Partial cost: some spans priced at zero; Scenario: AC215c Partial cost: the loops card cannot count priced spans; Scenario: AC215d Partial cost: a sum above 0 with some requests not priced; Scenario: AC215e Partial cost: the evaluations source row keeps the dash for a null cost; Scenario: AC216 Change markers; Scenario: AC217 Needs model
