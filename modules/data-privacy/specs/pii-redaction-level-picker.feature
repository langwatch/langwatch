Feature: The organization picks its PII redaction level on the Data Privacy page
  As an organization admin
  I want to choose between Essential and Strict PII redaction for the whole organization
  So that I can see what each level stores, and what Strict costs, before I pick it

  # Strict is the LangWatch PII Redaction Model; Essential is the included standard
  # detection, which finds emails, phones, cards, IPs and national IDs but no names
  # or street addresses. The picker reads and writes the organization's own privacy
  # rule through the same setForScope call the rule drawer saves with, changing only
  # its PII level. Everything here is behind release_pii_redaction_model_enabled on
  # LangWatch Cloud: with the flag off for the organization the page is as it was, and the
  # drawer says Strict is rule-based. The browser cannot see whether the deployment names a model
  # endpoint. On a self-hosted deployment the model comes with the Enterprise license,
  # never priced: licensed with the flag (the chart forces it with the endpoint), the
  # page offers the model; licensed without it, the drawer says to ask for it to be turned
  # on; unlicensed, the drawer advertises the license. A self-hosted page never names Cloud.
  # The price shown is derived from the rate billing charges (ADR-201); organizations
  # on release_pii_redaction_model_free see Strict as included instead.

  Background:
    Given an organization "acme" with a team "platform" and a project "web-app"

  @integration
  Scenario: Without the flag the page offers no level picker and no price
    Given release_pii_redaction_model_enabled is off for "acme"
    When an admin opens the Data Privacy page for project "web-app"
    Then the page shows no organization PII level picker
    And the page names no price and no LangWatch PII Redaction Model
    And the effective summary names the PII level as before

  @integration
  Scenario: Without the flag a Strict rule says which names the rule-based detector leaves
    Given release_pii_redaction_model_enabled is off for "acme"
    When an admin opens a Strict rule in the drawer
    Then the drawer says Strict uses the rule-based detector and which scripts it covers
    And it names no price and no LangWatch PII Redaction Model

  @integration
  Scenario: With the flag the page offers Essential and Strict for the organization
    Given release_pii_redaction_model_enabled is on for "acme"
    And the organization's PII level resolves to Essential
    When an admin opens the Data Privacy page for project "web-app"
    Then the organization PII level picker shows Essential selected
    And Essential reads "Included" and "Standard detection"
    And Strict reads "LangWatch PII Redaction Model" with "$0.50 per 1M characters, pay as you go"

  @integration
  Scenario: The example follows the selected level
    Given release_pii_redaction_model_enabled is on for "acme"
    And the organization's PII level resolves to Essential
    When an admin opens the Data Privacy page for project "web-app"
    Then the synthetic example shows what Essential stores, with the name and the address left as sent
    And the example does not show what Strict stores

  @integration
  Scenario: Picking Strict writes the organization rule and shows Strict's example
    Given release_pii_redaction_model_enabled is on for "acme"
    And an organization admin already accepted the model's price
    And an organization rule on "acme" that drops trace input and leaves PII inheriting
    When an admin picks Strict in the organization PII level picker and confirms
    Then the organization rule is saved with PII level strict
    And the rule still drops trace input
    And the synthetic example shows the name and the address masked
    And the page says projects or teams with their own Strict rule keep it when the organization moves to Essential

  @integration
  Scenario: Picking Essential on a Strict organization writes Essential back
    Given release_pii_redaction_model_enabled is on for "acme"
    And an organization rule on "acme" with PII level strict
    When an admin picks Essential in the organization PII level picker
    Then the organization rule is saved with PII level essential

  @integration
  Scenario: A failed save tells the admin and keeps the level that was stored
    Given release_pii_redaction_model_enabled is on for "acme"
    And the organization's PII level resolves to Essential
    And saving the organization rule fails
    When an admin picks Strict in the organization PII level picker and confirms
    Then the host is told the save failed
    And the picker still shows Essential selected

  @integration
  Scenario: A rule refused at one of its scopes says how many it was saved for
    Given an admin adds one rule for a project and for all personal projects
    And saving it at one of the two is refused
    When the admin presses Save
    Then the page reads the rules again and says the rule was saved for 1 of 2 scopes
    And the host is told why the other was refused, with the drawer still open

  @integration
  Scenario: A member who cannot write the organization rule sees the picker read-only
    Given release_pii_redaction_model_enabled is on for "acme"
    And the caller cannot write a rule at the organization scope
    When the caller opens the Data Privacy page for project "web-app"
    Then both levels in the organization PII level picker are disabled

  @integration
  Scenario: The billing and fallback small print sits behind the price
    Given release_pii_redaction_model_enabled is on for "acme"
    When an admin opens the information beside Strict's price
    Then it says every span the model answers is billed by the characters sent, even when it finds nothing, with no quota or plan, and fallbacks are free
    And it says a span goes to the rule-based detector when the model is unavailable or the span's text is over 8,000 characters in total

  @integration
  Scenario: With long-span splitting on, the small print names no length limit and says how a split span is billed
    Given release_pii_redaction_model_enabled and release_pii_redaction_model_split_enabled are on for "acme" on LangWatch Cloud
    When an admin opens the information beside Strict's price
    Then it says a span goes to the rule-based detector when the model cannot answer it, naming no length
    And it says a span over 8,000 characters is sent to the model in several parts and billed once on its own characters, the overlap between parts free
    And where Strict is included it says only that such a span is sent in several parts, naming no billing

  @unit
  Scenario: The price is derived from the rate billing charges
    Given billing charges 500 nano-dollars per character for the PII redaction model
    Then the page shows "$0.50 per 1M characters"

  # The euro price sits on the same dollar meter at 0.85 euros per dollar (ADR-201 decision 11).
  @unit
  Scenario: The euro price is 0.85 of the dollar rate
    Given billing charges 500 nano-dollars per character for the PII redaction model
    When the organization's subscription is in euros
    Then the page shows "€0.425 per 1M characters excl. VAT"
    And only the euro price says "excl. VAT"

  @integration
  Scenario: Strict shows the euro price to an organization on a euro Growth subscription
    Given release_pii_redaction_model_enabled is on for "acme"
    And "acme" is on a Growth subscription in euros
    When an admin opens the Data Privacy page for project "web-app"
    Then Strict reads "€0.425 per 1M characters excl. VAT, pay as you go"
    And turning Strict on asks at "€0.425 per 1M characters"

  @unit
  Scenario: The price currency is the subscription's, else the one detected for the reader
    Given the organization's active plan as billing answers it
    When the plan is a Growth seat plan
    Then the price is quoted in that plan's currency
    And a free plan, or one the reader may not read, quotes the currency the plans page detects
    And until that is answered, while it loads or when its read fails or answers nothing, no price is quoted at all
    And a refresh that fails keeps the last answer's currency

  @unit @integration
  Scenario: The price currency of a legacy or Enterprise plan is the one it is billed in
    Given the organization's plan is a legacy tiered or an Enterprise one, whose name says no currency
    When the page asks billing what the organization is billed in
    Then the Strict card and the question before saving quote euros or dollars, as billing answers
    And the currency the plans page detects is quoted when billing knows none
    And no price is quoted while billing has not answered or its read failed

  @unit
  Scenario: The page reads the subscription's plan only on Cloud, for a reader allowed to
    Then the plan is read on LangWatch Cloud for a reader who may view the organization
    And not self-hosted, without an organization in scope, or for a reader without organization:view

  @unit
  Scenario: Changing the organization level keeps the rest of the organization rule
    Given an organization rule with PII level custom, its entities and one exception pattern
    When the organization level is set to strict
    Then the rule's PII level is strict with no entities and the same exception pattern
    And every other field of the rule is unchanged

  @integration
  Scenario: The rule drawer shows the rule's own level and its example
    Given release_pii_redaction_model_enabled is on for "acme"
    When an admin sets a rule's PII redaction to Strict in the drawer
    Then the drawer says the rule runs the LangWatch PII Redaction Model, with its price
    And the drawer shows what Strict stores on the synthetic example
    When the admin sets it to Essential
    Then the drawer shows what Essential stores on the synthetic example

  @integration
  Scenario: Without the flag the rule drawer shows no model, price or example
    Given release_pii_redaction_model_enabled is off for "acme"
    When an admin sets a rule's PII redaction to Strict in the drawer
    Then the drawer names no LangWatch PII Redaction Model, no price and no example

  @integration
  Scenario: With the flag the effective summary names what runs the level
    Given release_pii_redaction_model_enabled is on for "acme"
    And the organization's PII level resolves to Strict
    And an organization admin accepted the model's price
    When an admin opens the Data Privacy page for project "web-app"
    Then the effective summary reads "Strict · LangWatch PII Redaction Model" for PII redaction

  @integration
  Scenario: Turning on Strict asks to confirm with the price
    Given release_pii_redaction_model_enabled is on for "acme"
    And the organization's PII level resolves to Essential
    When an admin picks Strict in the organization PII level picker
    Then a confirmation names the LangWatch PII Redaction Model and its price
    And nothing is saved until the admin confirms
    When the admin cancels
    Then nothing is saved and Essential stays picked

  @integration
  Scenario: A free organization sees Strict as included and turns it on without a price
    Given release_pii_redaction_model_enabled is on for "acme"
    And release_pii_redaction_model_free is on for "acme"
    When an admin opens the Data Privacy page for project "web-app"
    Then Strict reads "Included for your organization" and names no price
    When the admin picks Strict
    Then the organization rule is saved with PII level strict without a confirmation
    And the page does not say Strict is billed

  @integration
  Scenario: An organization on Custom sees its level and confirms replacing it
    Given release_pii_redaction_model_enabled is on for "acme"
    And an organization rule on "acme" with PII level custom and two entities
    When an admin opens the Data Privacy page for project "web-app"
    Then the picker shows the organization on "Custom (2 types)" with neither level picked
    When the admin picks Essential
    Then a confirmation says it replaces the custom PII settings
    And the organization rule is saved with PII level essential once the admin confirms

  @integration
  Scenario: An organization with PII redaction off sees its level
    Given release_pii_redaction_model_enabled is on for "acme"
    And the organization's PII level resolves to Off
    When an admin opens the Data Privacy page for project "web-app"
    Then the picker shows the organization on "Off" with neither level picked

  @integration
  Scenario: A self-hosted deployment without an Enterprise license advertises the license
    Given a self-hosted deployment whose organization has no Enterprise license
    When an admin opens the Data Privacy page for project "web-app"
    Then the page shows no organization PII level picker and no price
    When the admin sets a rule's PII redaction to Strict in the drawer
    Then the drawer says Strict here uses the rule-based detector
    And it shows the Enterprise lock line: the LangWatch PII Redaction Model is part of LangWatch Enterprise
    And it links to activating a license, or tells a reader who cannot manage it to ask an admin
    And it does not mention LangWatch Cloud

  @integration
  Scenario: A licensed self-hosted deployment that runs the model offers Strict on it, included
    Given a self-hosted deployment with an Enterprise license and release_pii_redaction_model_enabled forced on
    When an admin opens the Data Privacy page for project "web-app"
    Then the picker shows Strict as included with the Enterprise license, with no price
    And the drawer does not say Strict is rule-based

  @integration
  Scenario: A licensed self-hosted deployment without the model says how to turn it on
    Given a self-hosted deployment with an Enterprise license and no model configured
    When an admin opens the Data Privacy page for project "web-app"
    And the admin sets a rule's PII redaction to Strict in the drawer
    Then the drawer says Strict here uses the rule-based detector and the license includes the model, and to ask whoever runs the deployment to turn it on

  @unit
  Scenario: The page reads the license only self-hosted, and only for a reader allowed to
    Then the plan is read on a self-hosted deployment for a reader who may view the organization
    And it is never read on LangWatch Cloud
    And an Enterprise plan reads as the license, any other plan as none
    And a read in flight is loading, and a refused or failed read is unknown
    And a failed refresh is unknown, even while an earlier answer is still cached

  @unit
  Scenario: The Strict offer on a self-hosted deployment follows the license and the model flag
    Then a self-hosted deployment offers the model, never priced, only with an Enterprise license and the flag on
    And with the license and no flag it says to ask for the model to be turned on
    And without the license it advertises the license, whatever the flag says
    And while the plan is not answered yet, or cannot be read, it offers nothing
    And no self-hosted note names LangWatch Cloud

  @integration
  Scenario: A level changed elsewhere after a pick shows the stored level
    Given release_pii_redaction_model_enabled is on for "acme"
    And the organization's PII level resolves to Essential
    When an admin picks Strict in the organization PII level picker and confirms
    And the stored level becomes Strict
    And a rule change later sets the organization back to Essential
    Then the picker shows Essential

  @integration
  Scenario: Saving a rule at Strict asks to confirm with the price
    Given release_pii_redaction_model_enabled is on for "acme"
    And a project rule on "web-app" with PII level essential
    When an admin sets that rule's PII redaction to Strict in the drawer and saves
    Then a confirmation names the LangWatch PII Redaction Model and its price
    And the rule is saved only once the admin confirms

  @unit
  Scenario: Saving a rule at Strict asks with the euro price on a euro Growth subscription
    Given "acme" is on a Growth subscription in euros
    When a rule is saved from the drawer at Strict
    Then the confirmation asks at "€0.425 per 1M characters"

  @unit @integration
  Scenario: Before the price is read the page still offers the level picker, quoting no price
    Given release_pii_redaction_model_enabled is on for "acme"
    And the subscription's plan has not answered, or its read failed
    When an admin opens the Data Privacy page for project "web-app"
    Then the picker offers Essential and Strict, and Strict reads "Price not loaded" with Try again
    And while the plan's first read is in flight Strict reads "Loading price", with no Try again
    And the rule drawer at Strict shows the LangWatch PII Redaction Model with no price
    And Try again reads the plan again
    And picking Strict waits for the price, then asks at it once the plan answers
    And changing to Essential asks only what it asked before
    And a Strict pick waiting for the price applies at once if the organization turns free meanwhile

  @unit @integration
  Scenario: A Strict rule save waits for the subscription's currency
    Given release_pii_redaction_model_enabled is on for "acme"
    And the subscription's plan has not answered, or its read failed
    When an admin saves a rule at Strict from the drawer
    Then the rule is not saved and no price is quoted
    And the page reads the plan again, and again each time the admin asks to try again
    And once the plan answers in euros the confirmation asks at "€0.425 per 1M characters"
    And the rule is saved only once the admin confirms
    And if the model's flag turns off meanwhile, the rule saves without asking
    And closing the drawer drops the waiting save, so it never saves later

  @unit
  Scenario: Saving a rule asks for the price only when it turns Strict on at a price
    Then a rule already on Strict, a free organization, a self-hosted deployment and a level other than Strict save without asking
    And so does a member who cannot accept the price, whose save the server refuses until an admin accepts it
    And a Custom rule asks only an admin who ticks names or locations before the price is accepted

  # No Custom rule reaches the model, so its names are always looked for by the rule-based detector.
  @integration
  Scenario: Custom with names ticked says which names the rule-based detector leaves
    Given an admin adds a privacy rule at the Custom level
    When the admin ticks person names or locations
    Then the drawer says which scripts the rule-based detector covers and that names in any other are not hidden
    And with neither ticked it does not say so

  # On LangWatch Cloud a priced organization reaches the model only once an organization admin
  # accepted its price on this page (ADR-201 decision 15). An organization on Strict without a
  # recorded acceptance, including one that confirmed the price before this change, keeps
  # rule-based detection at no charge until an organization admin accepts again. A
  # free organization and a self-hosted deployment need no acceptance and see the page as before.

  @integration
  Scenario: An organization on Strict that never accepted the price sees it is rule-based, at no charge
    Given release_pii_redaction_model_enabled is on for "acme"
    And the organization's PII level resolves to Strict
    And no organization admin accepted the model's price
    When an admin opens the Data Privacy page for project "web-app"
    Then the picker says "Organization on Strict (rule-based)"
    And Strict reads "Currently on rule-based, no charge" beside its title
    And Strict offers "Switch to the PII Redaction Model" under its price
    And the page says rule-based detection does not hide names in scripts it does not cover, such as Hebrew, Japanese, Korean or Thai, and that the model finds more
    And the page says "Switching to the model asks an organization admin to accept its price first."
    And the page does not say Strict is billed
    And the effective summary does not say Strict runs the LangWatch PII Redaction Model

  @integration
  Scenario: Accepting the price from the picker switches the organization to the model
    Given release_pii_redaction_model_enabled is on for "acme"
    And the organization's PII level resolves to Strict and no organization admin accepted the price
    When an admin presses "Switch to the PII Redaction Model"
    Then a confirmation titled "Switch to the PII Redaction Model?" names the model's price as the Strict card shows it
    And it says the acceptance covers every Strict rule in the organization and the organization's level does not change
    And nothing is accepted until the admin presses "Accept and switch"
    When the admin presses "Accept and switch"
    Then the organization's acceptance of the price is recorded
    And the page says Strict is billed from the next trace

  @integration
  Scenario: An admin accepts the price for a project's Strict rule while the organization is on Essential
    Given release_pii_redaction_model_enabled is on for "acme"
    And the organization's PII level resolves to Essential and a project rule sets Strict
    And no organization admin accepted the model's price
    When an admin opens the Data Privacy page for project "web-app"
    Then Strict reads "Currently on rule-based, no charge" and offers "Switch to the PII Redaction Model"
    When the admin presses it and then "Accept and switch" in the "Switch to the PII Redaction Model?" prompt
    Then the organization's acceptance of the price is recorded and the organization stays on Essential
    And an organization on custom PII settings is asked the same, with no word on its settings, and keeps them

  @integration
  Scenario: Picking Strict through the price prompt records the acceptance first
    Given release_pii_redaction_model_enabled is on for "acme"
    And the organization's PII level resolves to Essential and no organization admin accepted the price
    When an admin picks Strict in the organization PII level picker and confirms
    Then the acceptance is recorded, then the organization rule is saved with PII level strict
    And an acceptance that fails saves nothing and tells the admin

  @integration
  Scenario: A member who cannot accept the price is not asked it in the rule drawer
    Given release_pii_redaction_model_enabled is on for "acme"
    And no organization admin accepted the model's price
    And the caller cannot write a rule at the organization scope
    When the caller sets a project rule's PII redaction to Strict in the drawer
    Then the drawer says a new rule can hide names once an organization admin accepts the price
    And the save goes out without a price confirmation and nothing is accepted
    And the server refuses it (pii-names-need-price.feature)

  @integration
  Scenario: An admin saving a rule at Strict accepts the price with the confirmation
    Given release_pii_redaction_model_enabled is on for "acme"
    And no organization admin accepted the model's price
    When an admin sets a project rule's PII redaction to Strict in the drawer, saves and confirms the price
    Then the acceptance is recorded and the rule is saved

  @integration
  Scenario: The picker waits while an acceptance is on its way
    Given release_pii_redaction_model_enabled is on for "acme"
    And no organization admin accepted the model's price
    When an admin confirms the price, by picking Strict or by the switch, and the acceptance has not come back
    Then the level radios and the switch cannot be used
    And they can again once the acceptance and the save it leads to are done

  @integration
  Scenario: The rule drawer waits while an acceptance is on its way
    Given release_pii_redaction_model_enabled is on for "acme"
    And no organization admin accepted the model's price
    When an admin saves a rule at Strict, confirms the price, and the acceptance has not come back
    Then the drawer saves nothing else and cannot be closed until the acceptance and the Strict save are done
    And the organization picker's levels cannot be used meanwhile
    And a failed acceptance frees the drawer again

  @integration
  Scenario: An acceptance given on the page holds only for its own organization
    Given an organization admin accepted the model's price on the page for "acme"
    When the page shows a project of another organization whose price no admin accepted
    Then Strict there is still rule-based, with the switch to the model
    And a price prompt opened for one organization is dismissed when the page shows another, accepting nothing
    And an acceptance finishing after the move saves its own organization's pick and leaves the shown level alone

  @unit
  Scenario: Only an organization admin can accept the price
    Then accepting the PII redaction model's price is declared at organization:manage on the organization it names
    And the acceptance records the organization and the admin who accepted it

  @unit
  Scenario: The page's snapshot says whether the organization accepted the price
    Then the snapshot reads the organization's acceptance of the model's price
    And a personal project, with no organization, reads as not accepted without asking

  @unit
  Scenario: The settings page names the model's own length limit
    Given the process routes a span over PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS to Presidio
    Then the fallback note names that same limit, read from the contract
    And on LangWatch Cloud, whose model is a Lambda function, with long-span splitting on for the organization it names no limit, as no length sends a span to Presidio
    And self-hosted it always names the limit, whatever the splitting flag says, as an HTTP model takes no split calls
