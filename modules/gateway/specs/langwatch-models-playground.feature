Feature: LangWatch Models Playground
  As someone deciding whether LangWatch's own models fit my product
  I want to run a model on my own text from the app, without code
  So that I see its answer, how long it took and exactly what it cost

  A run is one model call through the models door under the project's managed key, paid
  like an API call: from prepaid credits, then the monthly bill, never the free allowance.
  Why: dev/docs/adr/276-the-models-playground-runs-through-the-models-door.md

  Background:
    Given LangWatch cloud
    And the organisation has LangWatch models and prepaid credits switched on
    And a member who may run models has a project open

  Rule: A model offers only the modes it runs

    @unit
    Scenario: Each model offers its own modes
      Then PII Redaction 1 offers PII
      And LangWatch Instant offers Decision
      And LangWatch Evals offers Judge and Decision
      And LangWatch Judge offers Judge

    @integration
    Scenario: A Judge run needs what to check, and a Decision run a question
      When a Judge run has no "What to check", or a Decision run no question
      Then the run is refused before any model is called

    @integration
    Scenario: A run asking a mode its model lacks is refused
      When a run asks LangWatch Judge for PII
      Then the run is refused before any model is called

  Rule: The page shows the price before the run and the exact cost after it

    @integration
    Scenario: The page opens on PII Redaction 1 with its price per character
      When the member opens the Playground
      Then PII Redaction 1 is picked in PII mode
      And the price reads "0.50 USD per 1M characters"
      And Run is off until there is text

    @integration
    Scenario: Pasted text is priced before the run
      When the member pastes 70 characters for PII Redaction 1
      Then the page still reads "0.50 USD per 1M characters"
      And beside it "0.000035 USD for 70 characters"

    @integration
    Scenario: A PII run answers with the masked text, the latency and the cost
      When the member runs PII Redaction 1 on text holding a name, an email and a phone number
      Then the answer shows the text with each one masked by its kind
      And the answer shows the latency and the exact cost the credits paid

    @unit
    Scenario: A Judge run answers with a verdict, a score and the reasoning
      When the member runs LangWatch Evals in Judge mode with what to check
      Then the judge is asked to check the text against exactly that
      And the answer shows passed or failed, a score out of 1 and the reasoning
      And the answer shows the latency and the exact cost

    @integration
    Scenario: A Decision run answers yes or no to the member's question
      When the member runs LangWatch Instant with the question "Does the reply share a phone number?"
      Then the answer shows Yes or No
      And the answer shows the latency and the exact cost

    @integration
    Scenario: A run on its way locks its inputs until it answers
      When the member starts a run
      Then the model, the mode, the text and the question or what to check cannot be changed
      And once the run answers, the answer and its cost show

    @integration
    Scenario: Changing any input clears the answer
      Given a run has answered
      When the member changes the model, the mode, the text, the question or what to check
      Then the answer is cleared, so it never sits beside input it was not run on

    @unit
    Scenario: The cost shown is the cost the credits paid
      When a run is answered
      Then the cost shown is the cost the models door charged for that call
      And the door was called once

  Rule: Each input has a limit, shown and never cut silently

    Text keeps cost and size safe: 8,000 characters is the PII model's batch, one limit for every
    mode; a question takes 1,000 and what to check 2,000. Why: the ADR's Constants.

    @integration
    Scenario: Text over 8,000 characters is refused before the run
      When the member pastes 8,001 characters
      Then the whole paste stays in the box and a counter reads "8,001 / 8,000 characters"
      And Run is off with "Shorten the text to 8,000 characters to run it."

    @integration
    Scenario: A question over 1,000 characters is refused before the run
      When the member writes a Decision question of 1,001 characters
      Then Run is off with "Shorten the question to 1,000 characters to run it."

    @integration
    Scenario: What to check over 2,000 characters is refused before the run
      When the member writes 2,001 characters of what to check
      Then Run is off with "Shorten what to check to 2,000 characters to run it."

    @unit
    Scenario: The server refuses input over its limit even when the page is bypassed
      When a run reaches the route with text, a question or what to check over its limit
      Then it is refused before any model is called

  Rule: A refused run is charged nothing and says what to do

    @integration
    Scenario: No credits bought yet offers Add credits
      Given the organisation has never bought credits
      When the member runs a model, PII Redaction 1 included
      Then the answer says nothing was charged and runs are paid from prepaid credits
      And it never says the credits are used up
      And it offers Add credits, which opens Plan & billing

    @integration
    Scenario: Credits used up offers Add credits
      Given the organisation bought credits and they are used up
      When the member runs a model, PII Redaction 1 included
      Then the answer says nothing was charged and the credits are used up
      And it offers Add credits

    @integration
    Scenario: A zero balance offers Add credits before any run
      Given the organisation's balance is 0.00 USD
      When the member opens the Playground
      Then Add credits shows beside the balance
      And Run stays on, because the monthly bill may still pay

    @integration
    Scenario: PII price not accepted sends an admin to Data privacy
      Given no admin has accepted the PII Redaction 1 price
      When the member runs PII Redaction 1
      Then the answer says nothing was charged and an admin must accept the price
      And it offers Open Data privacy

    @integration
    Scenario: An unfinished run that was charged shows what it cost
      When a run is charged but the model could not finish it
      Then the answer shows why, and the cost it was charged

    @unit @integration
    Scenario: A run the model refused asks for another model and says what it was charged
      When the model refuses a run's text
      Then the answer says the model refused the text and asks for another model
      And it says whether this run was charged or nothing was, never both

    @integration
    Scenario: Any other refusal shows its own words
      When a run is refused for too many requests
      Then the answer shows that refusal's title and what to do

  Rule: A run answers to the same budgets and request limit as an API call

    A run spends the organisation's money as an API call does, so it is refused before the model
    runs where an API call would be: a spent blocking budget on the project, its team or its
    organisation, and the organisation's LangWatch models request limit. Why: ADR-276 decision 8.

    @unit
    Scenario: A spent blocking budget on the project, team or organisation refuses the run
      Given a blocking budget on the project, its team or its organisation is spent
      When the member runs a model
      Then the run is refused "budget_exceeded" with 402 before the models door is called
      And nothing is charged
      And the refusal names the budget's id, scope and window, as the API's does

    @integration
    Scenario: The page names the spent budget
      Given the project's monthly blocking budget is spent
      When the member runs a model
      Then the answer reads "This project's monthly AI spending limit is reached"
      And it says an admin can raise it in AI Gateway budgets

    @unit
    Scenario: A budget that does not bind the run never refuses it
      Given a spent budget that only warns, a spent per-end-user budget, or a spent budget on one provider
      When the member runs a model
      Then the run reaches the models door, as an API call would

    @unit
    Scenario: A budget check that cannot run does not stop the run
      Given the budget check fails
      When the member runs a model
      Then the run reaches the models door, as an API call would

    @unit
    Scenario: An organisation over its LangWatch models request limit is refused like an API call
      Given the organisation's LangWatch models limit is 2 requests per minute
      And the organisation made 2 runs this minute
      When the member runs a model
      Then the run is refused "rate_limited" with 429 before the models door is called
      And the message names the organisation's limit
      And another organisation's run in the same minute goes through

    @unit
    Scenario: A request limit of 0 turns the limit off for runs too
      Given the organisation's LangWatch models limit is 0
      When the member makes 5 runs in a minute
      Then all 5 reach the models door

  Rule: Only who may spend can run, and only where it is switched on

    @integration
    Scenario: A viewer sees the page but cannot run
      Given a viewer has a project open
      When the viewer opens the Playground
      Then Run is off and the page says, under the price, that they have view-only access

    @integration
    Scenario: A viewer's run is refused before anything runs
      Given a viewer calls the run route directly
      Then the call is refused for permission and the door is never called

    @unit
    Scenario: A paid run is refused to an unconfirmed or held account
      Given a member whose address is unconfirmed, or whose account waits on review
      When they run a model
      Then the route refuses before the door, because a run spends the organisation's money

    @unit
    Scenario: A run's text never reaches the audit trail
      When a run is recorded in the audit trail
      Then the project, model and mode are kept
      And the text, the question and what to check are not

    @integration
    Scenario: With models or credits switched off the page says so
      Given the organisation has prepaid credits switched off
      When the member opens the Playground
      Then the page says it opens once LangWatch models and prepaid credits are on
      And no balance is read

    @unit
    Scenario: With credits switched off a run is refused, never paid from the free allowance
      Given the organisation has prepaid credits switched off
      When a run reaches the server
      Then it is refused "models_playground_not_enabled" before any model is called

    @unit
    Scenario: No PII run draws the free allowance
      When a PII run reaches the models door
      Then the PII call is made paid-only, so an organisation on the free list is still charged
      And with nobody paying it is refused before the model runs

    @integration
    Scenario: Self-hosted shows how to reach the models instead
      Given a self-hosted install
      When the member opens the Playground
      Then the page shows how to reach LangWatch models and no Run
