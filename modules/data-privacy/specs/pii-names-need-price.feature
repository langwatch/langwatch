Feature: Names and places are hidden only for an accepted price, or under a rule that already did

  Essential is what everyone has, and it never looks for names. Strict, and a Custom rule that
  ticks names or locations, does. On LangWatch Cloud a rule that starts hiding names needs an
  organization admin's acceptance of the price of the LangWatch PII Redaction Model, and, where
  prepaid credits are released, credits or a plan with a monthly bill. A rule that already hid names
  without it keeps the check inside LangWatch, free, and can still be edited.
  Self-hosted no price exists, so nothing is asked. An organization LangWatch pays for is asked as
  in pii-model-financing.feature.

  Rule: Essential never looks for names, places or numbers found by their name

    @integration
    Scenario: Essential leaves names, places and named numbers in spans, logs and metrics
      Given an organization whose PII level is Essential
      When a span, a log record and a metric point hold a name, a city, a passport number and an email address
      Then the email address is hidden in each
      And the name, the city and the passport number are stored as sent
      And no span is marked as not fully checked

    @integration
    Scenario: A new PII evaluator without a payer is refused, not checked for free
      Given an organization on a free plan with a PII evaluator made after checks needed a payer, that looks for names
      When the evaluator checks a text with a name
      Then the answer is that a paid plan is needed, with no finding
      And the model is not called

  Rule: On LangWatch Cloud a new rule that hides names needs the accepted price

    @integration
    Scenario: A new Strict rule without the accepted price is refused
      Given an organization on LangWatch Cloud whose admins never accepted the price
      When a member sets a project's rule to Strict
      Then the save is refused with pii_names_price_not_accepted
      And the stored rule is unchanged

    @integration
    Scenario: A new Custom rule that ticks names or locations is refused the same way
      Given an organization on LangWatch Cloud whose admins never accepted the price
      When a member saves a Custom rule that ticks names, or one that ticks locations
      Then each save is refused with pii_names_price_not_accepted
      And a Custom rule with neither ticked is saved

    @integration
    Scenario: An API key cannot start hiding names without the accepted price
      Given an organization on LangWatch Cloud whose admins never accepted the price
      When an organization key writes a Strict rule, or sets a project's PII level to Strict
      Then each is refused with pii_names_price_not_accepted
      And asking whether the level can be set is refused the same, writing nothing

    @integration
    Scenario: Once an admin accepted the price any new rule may hide names
      Given an organization whose admin accepted the price
      When a member, and an organization key, save a Strict rule
      Then each is stored

    @integration
    Scenario: A rule that already hides names keeps saving and working without the price
      Given a project with a Strict rule from before, and no accepted price
      When a member adds an exception to that rule, or an organization key sets its level to Strict again
      Then each is stored
      And names in its next trace are hidden by the check inside LangWatch

    @integration
    Scenario: A project under a Strict organization may have a Strict rule of its own
      Given an organization rule at Strict from before, and no accepted price
      When a member saves a Strict rule on one of its projects, also where the project was on Essential
      Then it is stored

    @integration
    Scenario: Leaving Strict without the price does not lead back to it
      Given a project with a Strict rule from before, and no accepted price
      When a member sets it to Essential, then to Strict again
      Then the second save is refused with pii_names_price_not_accepted

    @integration
    Scenario: No one is asked for a price that cannot be accepted or does not exist
      Given a self-hosted install without a licence, a paying organization the model is not offered to, and an organization LangWatch pays for with staff keeping it free
      When each saves a new Strict rule
      Then each is stored

  Rule: On LangWatch Cloud a new rule that hides names needs a way to pay

    @integration
    Scenario: The accepted price is not enough without credits or a monthly bill
      Given prepaid credits are released to an organization whose admin accepted the price
      And it has no credits and no plan with a monthly bill
      When a member saves a new Strict rule, or a Custom rule that ticks names
      Then each save is refused with pii_names_payment_required, naming no_credits
      And the refusal says to add credits or move to a paid plan in Plan & billing

    @integration
    Scenario: Credits or a monthly bill let the accepted price hide names
      Given prepaid credits are released to an organization whose admin accepted the price
      When it has credits, or a plan with a monthly bill, and a member saves a new Strict rule
      Then the rule is stored

    @integration
    Scenario: A way to pay does not replace the accepted price
      Given prepaid credits are released to an organization with credits whose admins never accepted the price
      When a member saves a new Strict rule
      Then the save is refused with pii_names_price_not_accepted

    @integration
    Scenario: A balance that cannot be read asks for another try
      Given prepaid credits are released to an organization whose admin accepted the price
      And billing cannot say who pays
      When a member saves a new Strict rule
      Then the save is refused as temporarily unavailable, and nothing is changed

    @integration
    Scenario: A rule that already hides names keeps saving and working without a way to pay
      Given prepaid credits are released to an organization with no credits and no monthly bill
      And a project with a Strict rule from before
      When a member adds an exception to that rule
      Then it is stored
      And names in its next trace are hidden by the check inside LangWatch

    @integration
    Scenario: A free organization the model is not offered to cannot start hiding names
      Given an organization on a free plan that the model is not offered to
      When a member saves a new Strict rule
      Then the save is refused with pii_names_payment_required, naming free_plan
      And a paying organization, or one whose plan cannot be read, stores the same rule

  Rule: The page says so before the save

    @integration
    Scenario: A member who cannot accept the price reads who can
      Given an organization on LangWatch Cloud whose admins never accepted the price
      When a member who is not an organization admin picks Strict, or ticks names under Custom, in the rule drawer
      Then the drawer says a new rule can hide names once an organization admin accepts the price
      And a refused save shows the same reason and keeps the drawer open

    @integration
    Scenario: An admin ticking names under Custom is asked for the price first
      Given an organization on LangWatch Cloud whose admins never accepted the price
      When an organization admin saves a Custom rule that ticks names
      Then a dialog names the price and says a Custom rule itself is not charged
      And confirming records the acceptance, then saves the rule

    @integration
    Scenario: Under a rule that hides names already no price is asked
      Given an organization on Strict from before, and no accepted price
      When an organization admin adds a Strict rule, or a Custom rule that ticks names, to a project with no rule of its own
      Then it is saved without the price, and no acceptance is recorded

    @integration
    Scenario: An admin without credits is not asked to accept a price that would not be enough
      Given prepaid credits are released to an organization with no credits and no monthly bill
      When an organization admin saves a new Strict rule, or ticks names under Custom, in the rule drawer
      Then no price is asked and no acceptance is recorded
      And the refused save says to add credits or move to a paid plan

  Rule: The page warns before names stop being hidden and the way back needs the price

    @integration
    Scenario: Moving the organization from Strict to Essential warns first
      Given an organization on Strict from before, and no accepted price
      When an organization admin picks Essential
      Then a dialog says names will no longer be hidden and that hiding them again needs the accepted price
      And cancelling keeps Strict, and confirming saves Essential without accepting anything

    @integration
    Scenario: A rule edited so that it stops hiding names warns first
      Given a project with a Strict rule from before, and no accepted price
      When a member sets it to Essential, or unticks names under Custom, in the rule drawer, or adds a rule that replaces it
      Then the same warning is shown before the save

    @integration
    Scenario: Deleting a rule that hides names warns when no wider rule hides them
      Given a project with a Strict rule from before, and no accepted price
      When a member deletes the rule
      Then the delete dialog carries the same warning
      And under an organization or team that hides names it does not

    @integration
    Scenario: A free organization without the model is told the way back needs a paid plan
      Given an organization on a free plan that the model is not offered to, with prepaid credits released or not
      When a member makes a rule stop hiding names, or deletes it
      Then the warning says hiding names again needs a paid plan first

    @unit
    Scenario: A new rule for personal projects over a rule that hides no names does not warn
      Given a department whose rule hides no names
      When a member adds a rule for its personal projects that hides none either
      Then there is no warning, and over a rule that hides names there is one

    @integration
    Scenario: No warning where the way back is open
      Given an organization whose admin accepted the price and that can pay, one on a paid plan without the model, or one that is not charged
      When a rule stops hiding names
      Then it is saved without the warning
