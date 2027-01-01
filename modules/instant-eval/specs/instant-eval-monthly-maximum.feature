Feature: Staff give one organization a fixed monthly maximum for Instant Evals

  As a LangWatch operator
  I want to give one organization a fixed amount of Instant Evals per month
  So that it can keep judging without usage billing, and never past that amount

  ADR-174 decision 12. The maximum replaces the 1 USD an organization has in total. It counts the
  judge's spend from the 1st of the month (UTC). Without one, nothing changes.

  Rule: The maximum bounds single checks, runs and judged queries alike

    @unit
    Scenario: A judge call under the monthly maximum is admitted past one dollar
      Given an organization without usage billing that has spent $30.00 this month
      And a monthly maximum of $50.00
      When a judge call arrives
      Then it is admitted with $20.00 left to hold

    @unit
    Scenario: A judge call at the monthly maximum is refused with the amount and the reset
      Given an organization that has spent its monthly maximum of $50.00 this month
      When a judge call arrives
      Then it is refused with the free budget exhausted code
      And the message names $50 and that it resets on the 1st of next month (UTC)

    @unit
    Scenario: A judge call is held against what is left of the monthly maximum
      Given an organization with a monthly maximum of $50.00 and $30.00 spent this month
      When a judge call arrives
      Then its worst case is held and it is judged
      And a call whose worst case is more than what is left sends nothing and is refused

    @unit
    Scenario: The monthly maximum starts again on the 1st
      Given an organization that spent its monthly maximum last month
      When a judge call arrives on the 1st (UTC)
      Then it is admitted with the whole maximum left

    @unit
    Scenario: Runs and judged queries are held to the judge's monthly maximum
      Given an organization with a monthly maximum of $50.00 and $49.00 spent this month
      When a run priced $2.00 asks to start
      Then it is refused naming $50 and the reset
      And a run priced $0.50 starts

    @unit
    Scenario: The monthly maximum binds a paid plan that is not billed by usage
      Given an organization on a paid plan without usage billing, at its monthly maximum
      When a run asks to start
      Then it is refused naming the maximum

    @unit
    Scenario: An organization billed by usage stays without a maximum
      Given an organization billed by usage for which staff set a monthly maximum
      When a judge call or a run arrives past that amount
      Then it is admitted

    @unit
    Scenario: Without a monthly maximum the one dollar in total stays
      Given an organization without usage billing and without a monthly maximum
      And it spent $1.00 last month
      When a judge call arrives
      Then it is refused naming the $1 of free Instant Evals

  Rule: Only staff set it, on the organization that approved the session

    @integration
    Scenario: The monthly maximum is kept apart from the usage-billing fact
      Given an organization the judge holds no usage-billing fact for
      When staff set a monthly maximum and billing's fact lands after it
      Then the judge holds both
      And clearing the maximum leaves the fact as it is

    @integration
    Scenario: instant_eval.set_monthly_maximum sets and clears the approved organization's maximum
      Given a redeemed "org:support" session on ACME naming "instant_eval.set_monthly_maximum"
      When the agent sets 50 USD, then leaves the amount out
      Then the judge is asked for each on ACME, after a "staffAccess.write" row
      And each answers the maximum, whether it applies and the use it counts

    @integration
    Scenario: instant_eval.set_monthly_maximum refuses zero and another organization
      Given a redeemed "org:support" session on ACME naming "instant_eval.set_monthly_maximum"
      When the agent gives zero, or names an organization
      Then each call is refused with "staff_function_bad_input"
      And the judge is asked nothing

  Rule: An online evaluation refused at the maximum starts again by itself

    @unit
    Scenario: A monthly maximum's refusals never pause an online evaluation
      Given an online evaluation whose runs are all refused at the monthly maximum
      When far more runs are refused in an hour than pause any other evaluation
      Then the evaluation stays on
      And the first run after the 1st is judged, with nothing to turn on

  Rule: Every surface says it is a monthly maximum

    @unit
    Scenario: What is left is labelled as this month's, not as free
      Given an allowance that is a monthly maximum
      When a page labels it
      Then the label says this month, and a one-off free allowance keeps its own label

    @integration
    Scenario: The Usage page shows a monthly maximum as one that starts again
      Given an organization with $20.00 left of a monthly maximum of $50.00
      When the Usage page opens
      Then the row is "Monthly maximum", says it starts again on the 1st and names no free allowance

    @unit
    Scenario: estimate prints what is left of the monthly maximum
      Given an estimate for an organization with a monthly maximum
      When the CLI prints it
      Then it says what is left of the monthly maximum and that it starts again on the 1st

    @unit
    Scenario: A scenario run refused at the monthly maximum is not told to upgrade
      Given LangWatch Judge (preview) refused at a monthly maximum
      When the error is shown
      Then it names the month's maximum and the reset, and offers no upgrade

    @unit
    Scenario: A judge refused at its monthly maximum is not told to upgrade
      Given an online evaluation refused at a monthly maximum
      When its result is stored
      Then it carries the limit reached code and the message naming the amount and the reset

    @unit
    Scenario: The LangWatch models door names the monthly maximum
      Given a LangWatch models call refused at a monthly maximum
      When the door answers
      Then it is a 402 budget_exceeded naming the amount and the reset

    @integration
    Scenario: The search refusal names the monthly maximum
      Given an Instant Eval in the trace search refused at a monthly maximum
      When the refusal opens
      Then it names the amount and the reset, and offers no plan
