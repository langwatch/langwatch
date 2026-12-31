Feature: Langy asks before it switches on something that spends
  When Langy creates an online evaluation, turns templates on or enables one that is off, the
  organization starts paying for what it judges. When Langy changes one that is on so that it can
  cost more, the organization pays more. The platform runs such a request only after the person
  clicked Yes on a card for exactly that request, in the same conversation. It is the card that
  specs/langy/langy-delete-confirmation.feature shows before a delete, with the same rules: a typed
  "yes" never counts, one click covers one request, and other keys are not asked.

  Background:
    Given a conversation whose Langy key is bound to it

  @unit
  Scenario: Creating an online evaluation waits for a click
    When Langy creates an online evaluation "Angry customers" with a daily limit of 5 USD
    Then the request is refused with langy_confirmation_required
    And a card asks "Create online evaluation "Angry customers"? It stops at $5 a day." with the options Yes and No
    And nothing is created

  @unit
  Scenario: The card says when there is no daily limit
    When Langy creates an online evaluation with no daily limit
    Then the card says it has no daily limit

  @unit
  Scenario: A click on Yes lets the same create run once
    Given the person clicked Yes on the card for the online evaluation
    When Langy sends the same create twice
    Then the first create runs
    And the second is refused with langy_confirmation_required

  @unit
  Scenario: A click does not cover a create that says something else
    Given the person clicked Yes on the card for a daily limit of 5 USD
    When Langy sends the create with a daily limit of 500 USD
    Then the request is refused with langy_confirmation_required
    And a second card asks about 500 USD

  @unit
  Scenario: Turning templates on waits for one click for all of them
    When Langy turns on three templates that each save a daily limit of 1 USD
    Then the request is refused with langy_confirmation_required
    And one card names the three templates and says they stop at USD 3 a day together
    And no evaluator and no online evaluation is created

  @unit
  Scenario: Templates that cannot be turned on show no card
    When Langy turns on a template that needs a span without naming one
    Then the request is refused for the missing span
    And a template with an LLM judge is refused when the project has no model provider
    And no card is shown

  @unit
  Scenario: One template is named in the singular
    When Langy turns on one template
    Then the card asks to enable that template, and says what it stops at by itself

  @unit
  Scenario: The card counts the templates it has no room to name
    When Langy turns on more templates than the card has room to name
    Then the card names the first ones whole and says how many more there are

  @unit
  Scenario: Enabling an online evaluation waits for a click
    Given an online evaluation that is off
    When Langy enables it, by the toggle or by an update
    Then the request is refused with langy_confirmation_required
    And the card names the online evaluation and its daily limit
    And it stays off

  @unit
  Scenario: A click to enable does not cover other changes sent with it
    Given the person clicked Yes on the card to enable an online evaluation
    When Langy enables it and removes its daily limit in the same update
    Then the request is refused with langy_confirmation_required
    And a second card says it has no daily limit

  @unit
  Scenario: A click to enable does not cover a daily limit changed since
    Given the person clicked Yes on the card to enable an online evaluation that stops at 5 USD a day
    And its saved daily limit is raised to 500 USD
    When Langy enables it
    Then the request is refused with langy_confirmation_required
    And a second card says it stops at 500 USD a day

  @unit
  Scenario Outline: A click to enable does not cover what was changed since
    Given the person clicked Yes on the card to enable an online evaluation
    And its saved <part> is changed
    When Langy enables it
    Then the request is refused with langy_confirmation_required
    And a second card asks again

    Examples:
      | part                                   |
      | share of traces checked                |
      | query                                  |
      | evaluator                              |
      | judge model                            |
      | evaluator settings, on the same evaluator |

  @unit
  Scenario: A handler can refuse a start its key was not asked about
    Given a route that tells the platform what it is about to start, before it spends
    When what it reads changed after the card step: a free start is now paid, or a paid one differs
    Then the request is refused with langy_confirmation_required and nothing is started
    And what was asked about runs, and so does a request that now starts nothing
    And a person's own API key is never refused for it

  @unit
  Scenario: A limit that cannot be read refuses the change
    Given it cannot be read whether the daily limit of an online evaluation stops its runs
    When Langy raises that daily limit
    Then the request fails and nothing is changed
    And no card is shown

  @unit
  Scenario: A change that cannot cost more runs while the limit cannot be read
    Given it cannot be read whether the daily limit of an online evaluation that is on stops its runs
    When Langy renames that online evaluation
    Then the request runs
    And no card is shown

  @unit
  Scenario: The settings recovery switch decides whose judge model a change is compared on
    Given an online evaluation that is on names its own judge model
    And its evaluator saved its model outside of its settings
    When Langy changes the model of the online evaluation
    Then a card is shown when operators switched the settings recovery off, since its own model runs
    And while the recovery is on the change is refused with no card, since its own model never runs

  @unit
  Scenario: The card promises no daily limit where the editor is off
    Given a project without the new online evaluation editor, where no daily limit stops a run
    And an online evaluation that is off with a saved daily limit of 5 USD
    When Langy enables it
    Then the card says it has no daily limit

  @unit
  Scenario: The card promises no daily limit on a guardrail
    Given a guardrail is charged for its calls and never stopped
    When Langy creates or enables one with a daily limit of 5 USD
    Then the card says it has no daily limit

  @unit
  Scenario: A save that would be refused shows no card
    When Langy creates an online evaluation whose evaluator does not exist
    Or enables one with a schedule its level does not take
    Then the request is refused for that reason
    And no card is shown

  @unit
  Scenario: A create that fails half way needs a new click
    Given the person clicked Yes on the card for the online evaluation
    When the create fails after it wrote something
    And Langy sends the same create again
    Then the request is refused with langy_confirmation_required

  @unit
  Scenario: A change that starts nothing asks for no click
    When Langy renames an online evaluation that is off
    And Langy raises the daily limit of one that is off
    And Langy enables one that is already on
    Then all three requests run
    And no card is shown

  @unit
  Scenario: Switching one off still asks its own question
    When Langy disables an online evaluation by an update
    Then the card asks whether to disable it, and says nothing about a daily limit

  @unit
  Scenario: Langy asks before spending in a team conversation too
    Given a team conversation, whose key no person owns
    When Langy creates an online evaluation
    Then the request is refused with langy_confirmation_required
    And a card is shown in that conversation
    And once a person clicks Yes, the same create runs

  @unit
  Scenario: Other keys switch things on without a click
    When a person's own API key creates an online evaluation, turns templates on and enables one
    Then all three requests run
    And no card is shown

  @unit
  Scenario: A key that belongs to no conversation cannot switch anything on
    Given a Langy key with no conversation bound to it
    When Langy creates an online evaluation
    Then the request is refused with langy_confirmation_required
    And no card is shown

  @unit
  Scenario: Only a route that spends can ask this question
    When a route asks for the click before spending and does not say that it spends
    Then the build stops

  @unit
  Scenario: Staff access is not refused for switching something on
    Given a staff key on a route that asks Langy before spending
    When the staff gate is told about the request
    Then it is told that the route spends
    And it is not told that the request removes or disables a record

  @unit
  Scenario: The card shows what it costs a day when that was just estimated
    Given Langy estimated the cost of this query, evaluator and share in the last 5 minutes
    When Langy creates the online evaluation, or enables one saved with the same content
    Then the card says "About $2.40 a day. It stops at $5 a day."
    And a count that stopped at its limit reads "At least $2.40 a day."
    And the conditions it keeps were estimated with it

  @unit
  Scenario: The card shows no price that was estimated for something else
    Given Langy estimated the cost of an online evaluation
    When Langy creates one with another query, another judge model, another share or kept conditions
    Or Langy enables one and sends the judge more of the trace in the same update
    Then the card shows the daily limit and no price

  @unit
  Scenario: The card shows no price when none is known
    Given nothing estimated this online evaluation, or its cost could not be read
    When Langy creates it
    Then the card shows the daily limit and no price
    And no query runs to work the price out

  @unit
  Scenario: A click still counts when the price it showed is no longer known
    Given the person clicked Yes on a card that showed a price
    And that price is no longer cached
    When Langy sends the same request
    Then the request runs

  @unit
  Scenario Outline: Raising the cost of an online evaluation that is on waits for a click
    Given an online evaluation that is on, with a daily limit of 1 USD and 10% of traces checked
    When Langy <change>
    Then the request is refused with langy_confirmation_required
    And a card asks "<question> for online evaluation "Angry customers"?" with the options Yes and No
    And nothing is changed

    Examples:
      | change                             | question                                                |
      | sets the daily limit to 5 USD      | Raise the daily limit from $1 to $5                     |
      | removes the daily limit            | Remove the daily limit of $1                            |
      | checks 50% of traces               | Raise the share of traces checked from 10% to 50%       |
      | picks another evaluator            | Change the evaluator                                    |
      | sets another judge model           | Change the judge model from openai/gpt-5-mini to openai/gpt-5.5 |
      | raises the text limit of its judge | Raise the text limit of the judge from 1,024 to 200,000 tokens |
      | sets another embeddings model      | Change the embeddings model from a/small to a/large     |
      | saves another query                | Change the query                                        |
      | removes one of its conditions      | Change the conditions                                   |
      | removes all of its conditions      | Remove the conditions                                   |
      | sets it to run as a guardrail      | Change the run mode to guardrail                        |

  @unit
  Scenario: A schedule that runs more often waits for a click
    Given an online evaluation that is on and runs on a daily schedule
    When Langy sets an hourly schedule
    Then a card asks "Change the schedule to run more often for online evaluation "Angry customers"?"
    And a schedule that reads more days each time is asked about too
    And the card shows no price, since no estimate reads the schedule

  @unit
  Scenario: An end rule that ends conversations sooner or more often waits for a click
    Given an online evaluation that is on and judges conversations after 30 quiet minutes
    When Langy lowers the quiet minutes, or adds another way for a conversation to end
    Then a card asks "Judge conversations sooner or more often for online evaluation "Angry customers"?"
    And the card shows no price, since no estimate reads the end rule

  @unit
  Scenario: Sending the judge more of the trace waits for a click
    Given an online evaluation that is on and sends the judge the input and the output
    When Langy adds the spans, or swaps the output for the whole trace
    Then a card asks "Send more of the trace to the judge for online evaluation "Angry customers"?"
    And going back to the evaluator's own fields is asked about too, since they can be more
    And the card shows no price, since no estimate reads the fields

  @unit
  Scenario: One card names every change one update makes
    When Langy raises the daily limit and changes the query of one that is on, in one update
    Then one card names both changes

  @unit
  Scenario: Lowering the cost of an online evaluation that is on asks for no click
    When Langy lowers its daily limit, sets a first one, checks fewer traces or renames it
    Or Langy adds a condition, sets a rarer schedule or waits longer for a conversation to end
    Or Langy removes a field the judge reads, or fields its query already decides
    Or Langy sets it to run only by hand
    Or Langy saves the settings it already has
    Then the requests run
    And no card is shown

  @unit
  Scenario: Moving an online evaluation from manual runs to live traffic waits for a click
    Given an online evaluation that is on and only runs by hand
    When Langy sets it to run on live traffic
    Then a card asks whether to enable it

  @unit
  Scenario: Changing the model of an evaluator that runs waits for a click
    Given an online evaluation that is on runs the newest version of the evaluator "Angry judge"
    When Langy saves the evaluator with another model
    Then the request is refused with langy_confirmation_required
    And a card asks "Change the judge model from openai/gpt-5-mini to openai/gpt-5.5 for evaluator "Angry judge"?"
    And the card says how many online evaluations that are on use it
    And the evaluator keeps its model

  @unit
  Scenario: Pointing a deploy label at a version on another model waits for a click
    Given an online evaluation that is on runs the version labelled production
    When Langy points production at a version on another model
    Then the request is refused with langy_confirmation_required
    And a card names both models

  @unit
  Scenario: Restoring a version on another model waits for a click
    Given an online evaluation that is on runs the newest version of the evaluator "Angry judge"
    When Langy restores an older version on another model
    Then the request is refused with langy_confirmation_required
    And a card names both models
    And a version the evaluator does not have is refused with no card

  @unit
  Scenario: Raising the text limit of an evaluator that runs waits for a click
    Given an online evaluation that is on runs the evaluator "Angry judge", whose judge reads up to 2,048 tokens
    When Langy raises that limit to 200,000 tokens, or removes it, which allows the 128,000 of an LLM judge
    Then the request is refused with langy_confirmation_required
    And a card asks "Raise the text limit of the judge from 2,048 to 200,000 tokens for evaluator "Angry judge"?"
    And a deploy label moved to a version with a higher limit, or such a version restored, is asked about too
    And a lower limit is saved with no card

  @unit
  Scenario: Raising the text limit of a check whose own default is lower waits for a click
    Given a check that is on reads up to 2,048 tokens when no text limit is saved, as its catalogue entry says
    When Langy saves a limit of 2,048 tokens, or removes that limit again
    Then the requests run and no card is shown
    When Langy raises the limit to 100,000 tokens
    Then a card asks to raise the text limit of the judge from 2,048 to 100,000 tokens

  @unit
  Scenario: Another workflow version of an evaluator that runs waits for a click
    Given an online evaluation that is on runs an evaluator pinned to a version of its workflow
    When Langy restores or labels a version pinned to another version of the workflow
    Then a card asks "Run another version of the workflow for evaluator "Order check"?"

  @unit
  Scenario: A click does not cover a workflow version published since
    Given an evaluator on a workflow that follows its published version
    And the person clicked Yes on a card about the evaluator, or about an online evaluation it judges
    When another version of the workflow is published and Langy sends the same request
    Then what the click covered is no longer what runs, so a card asks again

  @unit
  Scenario: A click does not cover online evaluations that came to use the evaluator since
    Given the person clicked Yes on a card that says 1 online evaluation uses the evaluator
    And another online evaluation uses it now instead
    When Langy sends the same request
    Then the request is refused with langy_confirmation_required

  @unit
  Scenario: Adding a question to an evaluator that runs waits for a click
    Given an online evaluation that is on runs the newest version of the evaluator "Angry judge"
    When Langy adds the question "tone" to the evaluator, or asks it for a reason
    Then the request is refused with langy_confirmation_required
    And a card asks "Add the question tone for evaluator "Angry judge"?"
    And for the reason a card asks "Add a question for the reason for evaluator "Angry judge"?"
    And an older version that asked for more, when it is restored, is asked about too
    And a deploy label moved to a version with one more question is asked about too

  @unit
  Scenario: Removing a question from an evaluator that runs asks for no click
    When Langy removes a question, or rewords one that is there
    Then the requests run
    And no card is shown

  @unit
  Scenario: Changing an evaluator that nothing runs asks for no click
    When Langy changes the model of an evaluator that no online evaluation that is on uses
    Or Langy changes only the name or the prompt of one that is used
    Then the requests run
    And no card is shown
