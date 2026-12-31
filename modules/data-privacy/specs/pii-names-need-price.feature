Feature: Names and places are hidden only for an accepted price, or under a rule that already did

  Essential is what everyone has, and it never looks for names. Strict, and a Custom rule that
  ticks names or locations, does. On LangWatch Cloud a rule that starts hiding names needs an
  organization admin's acceptance of the price of the LangWatch PII Redaction Model, and, where
  prepaid credits are released, credits or a plan with a monthly bill. A rule that already hid names
  without it keeps the check inside LangWatch, free, and can still be edited.
  Self-hosted no price exists. An organization where no privacy rule hides names needs an Enterprise
  license to start; one where any rule does, on the organization, a department, a team or a project,
  keeps it and may add more rules without a license. An expired license still counts, as for
  every other Enterprise feature of a self-hosted install. An organization LangWatch pays for is
  asked as in pii-model-financing.feature.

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
      Given a paying organization the model is not offered to, and an organization LangWatch pays for with staff keeping it free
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

  Rule: Self-hosted an organization that hides no names needs an Enterprise license to start

    @integration
    Scenario: Without a license a self-hosted install cannot start hiding names
      Given a self-hosted install without an Enterprise license, on Essential
      When a member saves a Strict rule for the organization, a team or a project, or a Custom rule that ticks names or locations
      Then each save is refused with pii_names_license_required
      And the stored rules are unchanged, and a Custom rule with neither ticked is saved

    @integration
    Scenario: An API key cannot start hiding names self-hosted without a license
      Given a self-hosted install without an Enterprise license, on Essential
      When an organization key writes a Strict rule, or sets a project's PII level to Strict
      Then each is refused with pii_names_license_required
      And asking whether the level can be set is refused the same, writing nothing

    @integration
    Scenario: A self-hosted rule from before the upgrade keeps hiding names without a license
      Given a self-hosted install without an Enterprise license
      And a rule that hides names from before, on the organization, a team or a project
      When the next trace arrives
      Then names are hidden in it by the check inside LangWatch
      And the rule still takes an exception, another setting beside PII, and its own level again
      And names are hidden in the trace after that

    @integration
    Scenario: One rule that hides names lets the whole self-hosted organization add more
      Given a self-hosted install without an Enterprise license
      And one rule that hides names, on the organization, a department, a team, a project or personal projects only
      When a member, or an organization key, saves a Strict rule on another scope, also a project added after the upgrade
      Then it is stored

    @integration
    Scenario: A project added to a self-hosted organization at Strict hides names
      Given a self-hosted install without an Enterprise license, its organization at Strict from before
      When a project is added after the upgrade
      Then names in its first trace are hidden

    @integration
    Scenario: Settings that hide no names need no license
      Given a self-hosted install without an Enterprise license, on Essential
      When a member saves a rule that drops trace input, or sets PII redaction to Essential or Off
      Then it is stored

    @integration
    Scenario: Leaving Strict self-hosted is not final while another rule hides names
      Given a self-hosted install without an Enterprise license, with two projects at Strict from before
      When a member sets one to Essential, then saves Strict on it again
      Then it is stored

    @integration
    Scenario: Once the last self-hosted rule stops hiding names, the way back needs the license
      Given a self-hosted install without an Enterprise license, with one project at Strict from before
      When a member sets it to Essential, or deletes the rule, then saves Strict on any scope
      Then the last save is refused with pii_names_license_required

    @integration
    Scenario: A rule left on something archived does not count as hiding names
      Given a self-hosted install without an Enterprise license
      And its only rule that hides names is on an archived project, or on an archived team or department no live project sits in
      When a member saves a Strict rule on another scope
      Then the save is refused with pii_names_license_required
      And the settings page counts no rule that hides names

    @integration
    Scenario: A rule on an archived team or department counts while a live project sits in it
      Given a self-hosted install without an Enterprise license
      And its only rule that hides names is on an archived team or department a live project still sits in
      When a member saves a Strict rule on another scope
      Then it is stored

    @integration
    Scenario: A rule for personal projects on an archived department needs a live personal project
      Given a self-hosted install without an Enterprise license
      And its only rule that hides names is for personal projects only, on an archived department
      When a member saves a Strict rule on another scope
      Then it is stored while a live personal project sits in the department, and refused otherwise

    @integration
    Scenario: With an Enterprise license any new self-hosted rule may hide names
      Given a self-hosted install with an Enterprise license
      When a member, and an organization key, save a Strict rule
      Then each is stored

    @integration
    Scenario: Losing the license stops no rule that hides names
      Given a self-hosted install that saved a Strict rule with an Enterprise license
      When the license is removed
      Then the rule still takes changes, and names in the next trace are hidden

    @integration
    Scenario: A license that cannot be read refuses no rule
      Given a self-hosted install whose plan cannot be read
      When a member saves a new Strict rule
      Then it is stored

    @integration
    Scenario: The self-hosted rule drawer says that hiding names needs the license
      Given a self-hosted install without an Enterprise license, where no rule hides names
      When an admin picks Strict, or ticks names under Custom, in the rule drawer
      Then the drawer says hiding names and places needs an Enterprise license
      And it links to activating a license, or tells a reader who cannot manage it to ask an admin
      And a refused save shows the reason and keeps the drawer open

    @integration
    Scenario: The self-hosted rule drawer asks for no license once a rule hides names
      Given a self-hosted install without an Enterprise license, where a rule hides names
      When an admin picks Strict, or ticks names under Custom, for another scope
      Then the drawer does not say that hiding names needs a license
      And the same holds where the reader may not see the rule that hides names

    @integration
    Scenario: Self-hosted without a license the page warns before the last rule stops hiding names
      Given a self-hosted install without an Enterprise license, with one rule that hides names, on a project
      When an admin sets the rule to Essential in the drawer, or deletes it
      Then a warning says names will no longer be hidden and that hiding them again needs an Enterprise license
      And it says so too while the license is not read yet, or cannot be
      And with an Enterprise license, or while another rule hides names, there is no warning

    @unit
    Scenario: A rule left on something archived changes no warning
      Given a self-hosted install without an Enterprise license, with one rule in use that hides names and one left on something archived
      When an admin makes both stop hiding names in one save
      Then the warning is shown
      And there is none when only the one left on something archived is deleted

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
