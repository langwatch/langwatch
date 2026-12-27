Feature: Names and places are hidden only for an accepted price, or under a rule that already did

  Essential is what everyone has, and it never looks for names. Strict, and a Custom rule that
  ticks names or locations, does. On LangWatch Cloud a rule that starts hiding names needs an
  organization admin's acceptance of the price of the LangWatch PII Redaction Model. A rule that
  already hid names without it keeps the check inside LangWatch, free, and can still be edited.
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
    Scenario: A PII evaluator without a payer is refused, not checked for free
      Given an organization on a free plan with a PII evaluator that looks for names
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
      Given a self-hosted install without a licence, an organization the model is not offered to, and an organization LangWatch pays for with staff keeping it free
      When each saves a new Strict rule
      Then each is stored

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
