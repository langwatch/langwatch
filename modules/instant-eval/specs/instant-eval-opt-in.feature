Feature: Instant Evals run where they are released and someone pays for them

  As a member of an organization
  I want Instant Evals to judge my traces once LangWatch releases them, and to be told plainly
  what is missing when they can't
  So that nobody has to find a switch, and nobody is billed for what their organization can't pay

  The judged text goes to a decision model hosted in the EU under LangWatch's data processors, so
  no organization is asked to agree to that flow on its own (the opt-in switch of main #8348 is
  gone; its columns stay unread until a later change drops them). Instead:
  - on the hosted service the release flag is the launch gate for every plan. Runs and judged
    queries keep main's free-plan rule (ADR-174 decision 12): a free plan judges until its free
    dollar is spent, and a paid plan judges on. A metered paid plan is billed monthly; a paid plan on
    tiered pricing is not charged per call yet, as on main, until the tiered work lands. Prepaid
    credits pay for API calls to LangWatch models (ADR-252), not for Instant Evals in the app. A free
    plan past its dollar is refused up front as payment required, and told to pick a paid plan. Its
    past runs stay readable: reading judges and charges nothing. Online evaluations keep the judge's
    own cap, unchanged;
  - a self-hosted install that judges through LangWatch is released by its license alone, and an
    organization admin can still switch hosted judging off in Settings, Connect; the operator's
    release flag never releases it. It is never asked to pay: its license is the agreement;
  - a self-hosted install that is not released is told why in its own terms: its license does
    not include Instant Evals, an admin switched them off, it is not connected to LangWatch, or it
    has judging turned off, since judging runs on LangWatch Cloud only, and its operator decides;
  - an install that does not judge through LangWatch, which has judging turned off or is a
    development checkout with its own key, is released by the operator's release flag, which is
    on by default off LangWatch Cloud, so only an operator who switched it off holds it back.

  Rule: On the hosted service the release flag releases a project; a free plan runs within its free dollar, a paid plan runs on

    @unit @integration
    Scenario: A released organization on a paid plan keeps judging past its free allowance
      Given an organization on the hosted service on a paid plan, metered or on tiered pricing
      And it has spent more than its free dollar
      And the release flag is on for the project
      When the project asks whether it may judge
      Then it may, and its spend is never read for the answer
      And a metered plan's usage is billed monthly, while a tiered plan is not charged per call, as on main

    @unit @integration
    Scenario: A released organization within its free allowance may judge, with nothing to charge
      Given an organization on the hosted service on a free plan
      And some of its free dollar is left
      When the project asks whether it may judge
      Then it may

    @unit @integration
    Scenario: A released organization past its free allowance with nothing to charge may not judge, and is told to pay
      Given an organization on the hosted service on a free plan, even one holding credits
      And its free dollar is spent
      And the release flag is on for the project
      When the project asks whether it may judge
      Then it may not, and it is still released
      And the access read offers a paid plan, the same for every member

    @unit
    Scenario: The answer is kept ten seconds, so a new plan is honoured within seconds
      Given the answer for an organization was read
      When the project asks again
      Then the answer is kept ten seconds, then read again

    @unit @integration
    Scenario: The release flag holds back every organization, whatever it pays
      Given an organization on the hosted service on a paid plan
      And the release flag is off for the project
      When the project asks whether it may judge
      Then it may not, the free budget is never read, and the popover offers a word with us

    @integration
    Scenario: The search bar takes release from the server, never from its own read of the flag
      Given the release flag reads on in the browser but the server says the project is not released
      When the search bar asks whether Instant Evals are available
      Then they are not, and the offer is the server's

    @unit @integration
    Scenario: A self-hosted install is never asked to pay
      Given a self-hosted install with the release flag on, no plan and no credits
      When the project asks whether it may judge
      Then it may, and the free budget is never read

  Rule: A project past its free allowance with nothing to charge is told to add a paid plan, wherever it asks

    @unit @integration
    Scenario: A run in an organization that can't pay is refused as payment required
      Given a released organization past its free allowance with nothing to charge
      When it estimates or starts a run
      Then it is refused "instant_eval_payment_required", and nothing is read or judged
      And the words name a paid plan, and Settings, Plan & billing

    @unit
    Scenario: Past runs stay readable in an organization that can't pay
      Given a released organization past its free allowance with nothing to charge
      When it lists its past runs, or reads one and its judgements
      Then they are answered as before, since reading judges nothing and charges nothing

    @unit
    Scenario: A judged query in an organization that can't pay is refused as payment required
      Given a released organization past its free allowance with nothing to charge
      When a judged query's read is refused for its eval function
      Then it is refused "instant_eval_payment_required", not "instant_eval_not_enabled"

    @integration
    Scenario: Instant Evals that need payment open the payment popover
      Given a project whose access offers a paid plan
      And a reader who may change the plan
      When the reader submits an eval chip
      Then a closable popover anchored under the search bar says the free allowance is used and Instant Evals need a paid plan
      And it links "Plan & billing" to the organization's billing settings
      And it offers no "Enable" and no switch, and never names a backend model
      And no estimate is requested and the typed query stays in the bar

    @integration
    Scenario: A member past the free allowance is told to ask an admin, never sent to Plan & billing
      Given a project whose access offers a paid plan
      And a reader who may not change the plan
      When the reader submits an eval chip, or a sentence is searched instead of judged
      Then the words ask them to ask an organization admin for a paid plan
      And no "Plan & billing" link is offered, since that page lets them do nothing

  Rule: A self-hosted install is released by its license alone, and told why when it is not

    @unit
    Scenario: A license that names Instant Evals releases them without the flag
      Given a self-hosted install that judges through LangWatch, with the release flag off
      And the organization's license names Instant Evals and no admin switched them off
      When the project asks whether it may judge
      Then it may, from the license

    @unit
    Scenario: An admin who switched hosted judging off keeps it off
      Given a self-hosted install that judges through LangWatch, with the release flag off
      And the organization's license names Instant Evals but an admin switched them off
      When the project asks whether it may judge
      Then it may not

    @unit
    Scenario: The release flag does not release a self-hosted install without a license
      Given a self-hosted install that judges through LangWatch, with the release flag on
      And the organization's license does not name Instant Evals
      When the project asks whether it may judge
      Then it may not, and the flag is not read

    @unit
    Scenario: A development checkout waits for the release flag
      Given a development checkout that does not judge through LangWatch
      When the project asks whether it may judge
      Then it may when the release flag is on and may not when it is off
      And the license is not read

    @unit
    Scenario: A self-hosted install is told why from its judge and its license, and is never asked to pay
      Given a self-hosted install
      When the popover asks what to offer
      Then an install whose license does not include Instant Evals, or that holds no license, is told Instant Evals are part of LangWatch Enterprise
      And an install whose admin switched hosted judging off is told where to switch it back on
      And an install with Connect switched off, or that holds no credential to present, is told it is not connected to LangWatch
      And an install that has judging turned off is told to ask whoever runs it

    @integration
    Scenario: Each self-hosted refusal says what to do about it
      Given an eval chip refused on a self-hosted install
      When the popover opens
      Then an install without Instant Evals in its license, or with no license, says "Instant Evals is part of LangWatch Enterprise"
      And an organization admin is offered "Activate a license" and "Get a license", both leading to Settings > License
      And a member is told "Ask an organization admin to activate a license." with no button
      And it never says the license doesn't include them when no license is installed
      And a switched-off organization names Settings, Connect, and offers no "Contact us"
      And an install that is not connected to LangWatch names connect.langwatch.ai and gateway.langwatch.ai and links "Read more"
      And an install that has judging turned off offers no "Contact us"

    @integration
    Scenario: A judgement that fails on an install judging through LangWatch names the addresses it needs
      Given a project on an install that judges through LangWatch
      When the judge can't be reached for an eval chip
      Then the "can't run right now" popover names connect.langwatch.ai and gateway.langwatch.ai
      And it still offers to contact us

  Rule: A project on its own decision model is released by that model, whatever the release says

    # ADR-182. Its key, its bill: `release_instant_evals` and the license govern LangWatch's model
    # only. The resolver answers "own" only under the own-model flag with a usable key.

    @unit
    Scenario: An own decision model releases Instant Evals without the flag or a license
      Given a self-hosted install with no license, no classifier and the release flag off
      And a project whose Instant Evals column is its own decision model, ready to run
      When the project asks whether it may judge
      Then it may, and neither the flag, the license nor the classifier is read
      And LangWatch's own model is still not released

    @unit
    Scenario: An own decision model that cannot run releases nothing
      Given a self-hosted install with no license and the release flag off
      And a project whose own decision model has no usable key
      When the project asks whether it may judge
      Then it may not

    @unit
    Scenario: An own decision model is never asked to pay
      Given a project on the hosted service whose Instant Evals column is its own decision model
      When the project asks whether it may judge
      Then it may, and the free budget is never read, since its key pays

    @unit
    Scenario: The popover reports LangWatch's model apart from an own one
      Given a project released by its own decision model alone
      When the explorer asks for its Instant Evals access
      Then it is released, and LangWatch's own model is not


    @integration
    Scenario: Every refusal of LangWatch's own model offers the project's own decision model
      Given an eval chip refused for payment, the release, a license or an install
      When the refusal popover opens
      Then it links to Default models, in a new tab, to run Instant Evals on the project's own decision model
      And a judge that can't run right now offers no such link
      And with the own decision model switched off for the organization it offers no such link and never mentions the own decision model
  Rule: A project the release holds back is offered its own decision model or a word with us

    @integration
    Scenario: Instant Evals held back ask for a decision model of its own
      Given a project that is offered a word with us
      And the own decision model is switched on for the organization
      And the reader may manage the project
      When the reader submits an eval chip
      Then a closable popover anchored under the search bar asks the reader to pick a decision model
      And it says in one line that Instant Evals run on a decision model of their own
      And it shows the decision model picker in place
      And it neither says Instant Evals aren't enabled nor offers to contact us nor names LangWatch Instant (preview)
      And no estimate is requested and the typed query stays in the bar
      And closing it, by Escape or a click outside, keeps the typed query and searches nothing

    @integration
    Scenario: The eval popover picks the project's own decision model in place
      Given a project that is offered a word with us
      And the own decision model is switched on for the organization
      And the project holds an Azure OpenAI key
      And the reader may manage the project
      When the reader submits an eval chip
      Then the picker is the one Default models shows for Instant Evals
      And the decision models the project's keys would run can be picked
      And it never lists LangWatch Instant (preview)
      And the rest of the catalogue is greyed out, each saying which key to add
      And "Configure available models" at the foot of the picker's list opens Model Providers in a new tab
      When the reader picks Azure Microsoft Decision 1
      Then it is saved as the project's Instant Evals default model
      And the popover closes and the held eval chip is estimated
      When the save is refused
      Then a warning says why and the popover stays

    @integration
    Scenario: A reader who can't set the project's default models is sent to an admin
      Given a project that is offered a word with us
      And the own decision model is switched on for the organization
      And the reader may not manage the project
      When the reader submits an eval chip
      Then the popover says Instant Evals need a decision model and asks a project admin to pick one
      And it links to Default models in a new tab and shows no picker
      And it neither offers to contact us nor names LangWatch Instant (preview)

    @integration
    Scenario: Instant Evals held back open the contact-us popover
      Given a project that is offered a word with us
      And the own decision model is switched off for the organization
      When the reader submits an eval chip
      Then a closable popover anchored under the search bar says Instant Evals aren't enabled for this project and offers to contact us
      And it never mentions the project's own decision model
      And no estimate is requested and the typed query stays in the bar
      And closing it, by Escape or a click outside, keeps the typed query and searches nothing

  Rule: What the retired switch recorded stays as it was, for the audit history

    # The organization module still stores the first member and moment a switch was thrown
    # (main #8348). Instant Evals no longer read or write it; a later change drops the columns.

    @unit
    Scenario: Enable records the moment and the member, once
      Given an organization whose switch was never thrown
      When the organization store records a switch
      Then the moment and the member are recorded
      And a later record leaves the first in place

    @integration
    Scenario: A second click against the database keeps the first record
      Given an organization a member has switched Instant Evals on, stored in Postgres
      When another member's switch is recorded later
      Then the stored moment and member are still the first member's

  Rule: Instant Evals decide whether a run's statement may call an eval function, and Analytics takes that answer

    @unit
    Scenario: Every read a run makes carries Instant Evals' own answer to whether eval functions may run
      Given a project whose statement calls an eval function
      When a run reads its rows through Analytics
      Then each read states whether the project may judge: released by the flag or the license, and on the hosted service paid for
      And a connected install whose license names Instant Evals is allowed without the flag
      And a released organization on the hosted service that pays is allowed, and one that can't pay is refused
      And an install whose license does not name them, with the flag off, is refused "lwql_not_permitted"
      And Analytics never reads the release flag for that read itself

  Rule: LangWatch can switch its hosted model off for one organization, whatever it pays, and its own decision models keep running

    # Customer report: an organization that may only ever use its own models. The
    # instant_evals_hosted_disabled flag, off by default and set per organization at
    # /ops/feature-flags, wins over payment, the release flag and the license. It never touches
    # an own decision model: its key, its bill (ADR-182).

    @unit
    Scenario: The hosted switch is off unless set for an organization
      When the flag registry is read
      Then instant_evals_hosted_disabled is a product flag, off by default

    @unit
    Scenario: An organization with hosted switched off is not released, whatever it pays
      Given a released organization on the hosted service on a paid plan
      And LangWatch's hosted model is switched off for it
      When the project asks whether it may judge
      Then it may not, it is not asked to pay, and LangWatch's own model is not released

    @unit
    Scenario: An install judging through LangWatch with hosted switched off is not released by its license
      Given a self-hosted install whose license names Instant Evals, left on by its admin
      And LangWatch's hosted model is switched off for its organization
      When the project asks whether it may judge
      Then it may not

    @unit
    Scenario: An own decision model still runs for an organization with hosted switched off
      Given an organization with LangWatch's hosted model switched off
      And a project whose Instant Evals column is its own decision model, ready to run
      When the project asks whether it may judge
      Then it may, and the hosted switch is not read
      And LangWatch's own model is still not released

    @unit
    Scenario: With the hosted switch off for nobody, the flag and payment still decide
      Given a released organization on the hosted service that pays
      And LangWatch's hosted model is not switched off for it
      When the project asks whether it may judge
      Then it may

    @unit
    Scenario: An organization with hosted switched off is offered an own decision model, never payment
      Given an organization on the hosted service with LangWatch's hosted model switched off
      When the popover asks what to offer
      Then it offers a word with us, never payment, and LangWatch's own model is not released
      And so Default models lists no LangWatch Instant (preview) and the popover asks for an own decision model

    @unit
    Scenario: LangWatch's hosted judge never classifies for an organization with hosted switched off
      Given an organization with LangWatch's hosted model switched off
      When a run, a judged query, a classify call or the search bar's route reaches LangWatch's hosted judge
      Then it skips as not configured and the hosted classifier is never called

    @unit
    Scenario: LangWatch's hosted judge classifies as before for every other organization
      Given an organization with LangWatch's hosted model not switched off
      When a text reaches LangWatch's hosted judge
      Then the hosted classifier answers it

    @unit
    Scenario: An LLM judge on LangWatch Instant (preview) is an error for an organization with hosted switched off
      Given an organization with LangWatch's hosted model switched off
      And an LLM judge on Instant Evals in a project whose column is LangWatch Instant (preview)
      When the evaluation runs
      Then it is an error saying LangWatch's hosted models are switched off, and the judge is never called
      And the shown text says to contact LangWatch or use an own model, never to look in Model Providers
      And the judge router flag is never read

  Rule: The checkup reads a self-hosted organization's judge access from the same decision the popover uses

    @unit
    Scenario: A self-hosted organization's judge access is available, or the one reason the popover names
      Given a self-hosted install
      When the checkup asks whether an organization can judge with LangWatch's model
      Then it answers available when the install judges through Connect and the license lets the organization judge
      And otherwise it answers the reason the popover names: not_in_license, switched_off, not_connected or ask_operator
      And no project or member is read
