Feature: Strict PII redaction LangWatch pays for, until an admin changes it or the month's cap is passed

  LangWatch Cloud pays for the PII redaction model for some organizations: the
  ones on the free list (release_pii_redaction_model_free). Staff set their PII
  rules through ops functions. Such an organization is financed until one of
  its admins changes its PII settings and accepts the published price, which
  ends the financing for good.

  Financing has a monthly cap of 30 USD, compared with what the organization's
  unpriced model calls cost LangWatch that calendar month (UTC), not with their
  published price: short calls cost more than their characters are worth. Past
  it the Strict check stops for the rest of the month: neither the model nor the
  rule-based check reads the text, so names and places are stored as they came,
  after the Essential redaction. Each such span is marked, so it can be found and
  redacted later. A rule that reads around patterns masks likely names itself, as
  past its daily limit. Operators hear at 20 USD and at the cap, once each a month,
  and release_pii_financing_cap_lifted starts one organization's check again.

  PII evaluators, guardrails and API calls of a financed organization run free
  too, and count towards the cap, until release_pii_checks_need_payer asks for
  an accepted price (pii-checks-need-a-payer.feature). The cap never stops them.

  Staff can keep an organization free for good (PiiModelFinancing.keptFree), by
  ops function only: its admins are never asked, and the cap still applies.

  Rule: A PII change ends the financing, once an admin accepts the price

    @integration
    Scenario: A financed organization's PII change is refused until an admin accepts the price
      Given a financed organization
      When an admin saves a rule whose PII settings differ from the stored rule's
      Then the save is refused with pii_financing_acceptance_required
      And the stored rule is unchanged
      And the organization is still financed

    @integration
    Scenario: Accepting the price saves the change and ends the financing
      Given a financed organization
      When an admin saves a PII change and accepts the price
      Then the rule is stored
      And the organization's acceptance of the model's price is recorded
      And its next Strict trace is priced
      And its next PII change is not asked about

    @integration
    Scenario: A change that leaves PII as it was is saved without the acceptance
      Given a financed organization
      When an admin saves a rule whose PII settings equal the stored rule's
      Then the rule is stored
      And the organization is still financed

    # One place decides this: pii-acceptance-charge.service.ts.
    @integration
    Scenario: An acceptance that cannot be charged is refused and changes nothing
      Given a financed organization whose bill carries no PII price
      When an admin saves a PII change and accepts the price
      Then the save is refused with pii_financing_not_chargeable
      And the rule, the financing and its monthly cap stay as they were
      And operators are told to contact the organization

    @integration
    Scenario: An acceptance whose bill could not be read asks to try again
      Given a financed organization whose bill could not be read
      When an admin saves a PII change and accepts the price
      Then the save is refused as one to try again
      And nothing is changed and operators are not told

    @integration
    Scenario: Accepting the price alone ends the financing
      Given a financed organization
      When an admin accepts the price without changing a setting
      Then the financing has ended and the rules stay as they were
      And a price no bill can charge is refused here too

    @integration
    Scenario: Removing a rule with PII settings needs the acceptance too
      Given a financed organization with a rule that sets PII
      When an admin removes that rule without accepting the price
      Then the removal is refused with pii_financing_acceptance_required
      And the rule is still stored

    @integration
    Scenario: Only an organization admin can end the financing
      Given a financed organization
      When a project admin who does not manage the organization saves a PII change with the acceptance
      Then the save is refused with pii_financing_acceptance_required

    @integration
    Scenario: A save refused for another reason leaves the organization financed
      Given a financed organization
      When an admin accepts the price with a rule that is not valid
      Then the save is refused as an invalid rule
      And the organization is still financed

    @unit
    Scenario: An acceptance whose record failed is finished by saving again
      Given an admin's accepted PII change that was stored while recording the acceptance failed
      When the admin saves the same rule with the acceptance again
      Then the financing has ended

    # Essential costs nothing, and the evaluator editor has no way to ask.
    @integration
    Scenario: Turning redaction on from off in the evaluator editor is not asked
      Given a financed organization's project whose PII redaction is off
      When a project admin turns it on at Essential
      Then the level is Essential
      And the organization is still financed

    @integration
    Scenario: An API key cannot change a financed organization's PII settings
      Given a financed organization
      When an organization key writes a PII change, or sets a project's PII level
      Then each is refused with pii_financing_acceptance_required
      And asking whether the level can be set is refused the same, writing nothing

    @integration
    Scenario: Staff change a financed organization's PII settings without the acceptance
      Given a financed organization
      When staff set its PII model fields through an ops function
      Then the fields are stored
      And the organization is still financed

    @integration
    Scenario: An organization LangWatch does not pay for is never asked
      Given an organization that is not on the free list, and a self-hosted install that is
      When an admin of each saves a PII change
      Then each rule is stored

  Rule: Staff can keep an organization free whatever its admins change

    @integration
    Scenario: An organization kept free changes PII without being asked
      Given a financed organization that staff keep free
      When an admin saves a PII change without the acceptance
      Then the rule is stored
      And its next Strict trace goes to the model, unpriced
      And the Data privacy page is told its traces are free

    @integration
    Scenario: The monthly cap still applies to an organization kept free
      Given an organization kept free whose model calls cost over 30 USD this month
      When a Strict trace is redacted
      Then neither the model nor Presidio is called and the span is marked
      And operators are told once

    @integration
    Scenario: Keeping an organization free undoes an acceptance, and stopping brings it back
      Given an organization whose admin accepted the price
      When staff keep it free, then stop
      Then its traces are unpriced while kept free
      And they are priced again after

  Rule: The settings page asks with a monthly estimate

    @integration
    Scenario: The page is told the estimated monthly price of the organization's recent use
      Given a financed organization whose model answered 60,000,000 characters over the last 30 days
      When an admin opens the Data privacy page
      Then the page is told LangWatch pays, and an estimate of 30 USD a month

    @unit
    Scenario: A history shorter than 30 days is scaled up to a month
      Given 1,000,000 characters answered over the last 3 days and none before
      When the monthly price is estimated
      Then it is 5 USD
      And with nothing answered there is no estimate

    @unit
    Scenario: What the cap kept from the model is part of the estimate
      Given an organization that passed the monthly cap part of the way through the last 30 days
      When the monthly price is estimated
      Then the traces redacted without the model since then are counted at the published price
      And a batch too long for the model, which acceptance would not bill, is left out

    @integration
    Scenario: The page asks with the estimated monthly cost and saves once accepted
      Given a financed organization's admin on the Data privacy page
      When the admin changes PII in the rule drawer, by the level picker or by deleting a rule
      Then a dialog shows the estimated monthly cost of its traces and the published price
      And it says evaluators, guardrails and the API are billed at the same price when used
      And accepting it writes the change with the acceptance

    @integration
    Scenario: The page says an acceptance cannot be charged on this plan yet
      Given a financed organization on a plan with no PII price
      When its admin accepts the price, with a change or alone
      Then a dialog says we cannot charge for it on their plan yet and that we will contact them
      And it links to contact us, and the settings stay as they were

    @integration
    Scenario: An admin can accept the price without changing a setting
      Given a financed organization's admin on the Data privacy page
      When the admin accepts the price from the note that LangWatch pays for traces only
      Then the acceptance is recorded and no setting changes

    @integration
    Scenario: On the free plan the page promises no evaluator or guardrail for the price
      Given a financed organization on the free plan
      When its admin reads the note and the question to accept the price
      Then both say the price turns on the PII API, and that evaluators and guardrails also need a paid plan

    @integration
    Scenario: The page is told whether the checks need a payer
      Given a financed organization, or one staff keep free
      When an admin opens the Data privacy page
      Then its checks are said to need a payer only with release_pii_checks_need_payer on
      And never with release_pii_checks_unpaid on

    @integration
    Scenario: The page has no note while the checks run without a payer
      Given a financed organization, or one staff keep free, whose checks need no payer
      When an admin opens the Data privacy page
      Then no note says that PII evaluators, guardrails and the PII API are paid

    @integration
    Scenario: The page is told when the checks also need a paid plan
      Given a financed organization on the free plan, on a paid one, or on one that cannot be read
      When an admin opens the Data privacy page
      Then only the free plan is said to need a paid plan for its checks

    @integration
    Scenario: The page says who can turn on the paid PII checks
      Given the Data privacy page of an organization whose traces LangWatch pays for
      Then a reader who cannot accept the price is told an organization admin can
      And an organization staff keep free is given a link to contact us

    @unit
    Scenario: The page is told until when the Strict check is stopped
      Given a financed organization past the monthly cap, or one staff keep free
      When an admin opens the Data privacy page
      Then the page is told the check runs again on the first of the next month
      And it is told of no stop once an operator lifted the cap or an admin accepted the price

    @integration
    Scenario: The page says Strict is stopped until the 1st and what is stored meanwhile
      Given a financed organization past the monthly cap
      When a reader opens the Data privacy page or a Strict rule
      Then they are told Strict is stopped until the 1st, and that names and places are stored as sent
      And that emails, phone numbers, cards, IPs and national IDs are still masked
      And nothing says that Strict is included or that Presidio takes over

    @integration
    Scenario: The page says likely names stay masked where a rule reads around patterns
      Given an organization past the monthly cap with a rule that reads around patterns
      When an admin opens the Data privacy page
      Then the note excepts likely names under that rule from what is stored as sent

    @integration
    Scenario: The page says who can start a stopped Strict check again
      Given the Data privacy page of an organization past the monthly cap
      Then an admin can accept the price there to start the check again, with no setting changed
      And a reader who cannot accept it is told an organization admin can
      And an organization staff keep free is given a link to contact us

    @integration
    Scenario: The page says nothing is stopped where the Strict check runs
      Given a financed organization under the cap, or one whose Strict does not run the model
      When an admin opens the Data privacy page
      Then nothing says that Strict is stopped

    @integration
    Scenario: The page asks in the currency the organization pays in
      Given a financed organization on a euro Growth subscription
      When its admin changes PII on the Data privacy page
      Then the estimated monthly cost and the published price are in euros

    @integration
    Scenario: No price is shown before the subscription's currency is known
      Given a financed organization whose plan could not be read
      When its admin changes PII on the Data privacy page
      Then the dialog shows no price and offers to read it again
      And once the plan is read as a euro one it asks in euros

    @integration
    Scenario: The question closes when the financing ends meanwhile
      Given a question about paying that is open
      When the page reads that the financing has ended
      Then the question closes and nothing is written
      And the next change is saved unasked

    @integration
    Scenario: Cancelling the question leaves the settings as they were
      Given a financed organization's admin on the Data privacy page
      When the admin changes PII and cancels the dialog
      Then nothing is written
      And no failure is shown

    @integration
    Scenario: With no recent use the page asks with the published price alone
      Given a financed organization with no recorded model use
      When its admin changes PII on the Data privacy page
      Then the dialog shows the published price and says there is no use to estimate from

    @integration
    Scenario: A reader who cannot accept is told an organization admin has to
      Given a financed organization's project admin on the Data privacy page
      When they change PII in the rule drawer
      Then the dialog says an organization admin has to make the change
      And nothing is written

    @integration
    Scenario: The page asks nothing when LangWatch does not pay or PII stays the same
      Given the Data privacy page
      When an admin changes PII where LangWatch does not pay, or only content settings where it does
      Then the rule is saved with no dialog about paying

    @integration
    Scenario: Once the financing ended the page shows the price instead of Included
      Given an organization on the free list whose admin accepted the price
      When the admin opens the Data privacy page
      Then Strict shows its published price

  Rule: LangWatch pays up to 30 USD a month

    @integration
    Scenario: A financed organization under the cap stays on the model at no price
      Given a financed organization whose model calls cost 29 USD this month
      When a Strict trace is redacted
      Then the model redacts it, unpriced

    @integration
    Scenario: Past the cap the Strict check stops and marks the span
      Given a financed organization whose model calls cost over 30 USD this month
      When a Strict trace is redacted
      Then neither the model nor Presidio is called
      And its names and places are stored as they came, after the Essential redaction
      And the span carries langwatch.privacy.pii_incomplete
      And the batch is counted with the reason financing_capped
      And one too long for the model is counted as too_long, as it is under the cap

    @integration
    Scenario: Past the cap logs and metrics are stored with the Essential redaction
      Given a financed organization past the cap
      When a log and a metric are redacted under a Strict rule
      Then neither the model nor Presidio is called and neither write fails

    @integration
    Scenario: An operator starts a stopped check again
      Given a financed organization past the cap
      When an operator turns on release_pii_financing_cap_lifted for it
      Then within a minute its Strict traces go to the model again, unpriced and unmarked

    @unit
    Scenario: Operators hear at 20 USD that an organization nears the cap
      Given a financed organization whose model calls cost 20 USD this month
      When its traces are redacted
      Then billing is asked for one early notice and the check still runs
      And passing the cap later asks for the cap's own notice

    @unit
    Scenario: With the cap lifted operators still hear at 20 USD each month
      Given a financed organization past the cap with release_pii_financing_cap_lifted on
      When its traces are redacted
      Then billing is asked for the early notice, never for one that says the check stopped

    @integration
    Scenario: Operators hear once a month that an organization passed the cap
      Given a financed organization past the cap
      When its traces are redacted for the rest of the month
      Then billing is asked for one notice, naming the organization, when the check stopped, the month, the cost and the cap

    @unit
    Scenario: A notice that was not sent is tried again and never fails a trace
      Given a financed organization past the cap and a notice that hangs or fails to send
      When its traces keep being routed
      Then each is answered without waiting for the notice
      And the notice is asked for again until it is sent

    @unit
    Scenario: A notice that could not be given back is given back later
      Given a notice that failed to send while the database could not be written
      When the organization's state is read again
      Then the notice is given back and sent

    @unit
    Scenario: A model answer that could not be used still counts towards the cap
      Given a financed organization's text whose model answer cannot be placed back
      When it is redacted by the rule-based check instead
      Then the model call's cost counts towards the month's cap
      And nothing is priced

    @unit
    Scenario: A model call answered after its text failed still counts towards the cap
      Given a financed organization's text read in parts, and one part the model refuses
      When another part is answered after the text went to the rule-based check
      Then that call's cost counts towards the month's cap too
      And the text did not wait for it

    @unit
    Scenario: The same PII settings in another order, or listed twice, are no change
      Given a stored rule that lists a field twice
      When a save lists each field once, in another order
      Then the PII settings count as unchanged and no price is asked

    @unit
    Scenario: The cap starts again each month
      Given a financed organization that passed the cap last month
      When a Strict trace is routed on the first of the next month
      Then it goes to the model, unpriced

    @integration
    Scenario: What free calls cost is summed per organization and month
      Given free and priced model calls of two organizations
      When one organization's days are read
      Then they hold its free calls' cost alone
      And the characters are those of its traces, without evaluators, guardrails or API calls
      And staff usage reports show the same batches as before

    @integration
    Scenario: Many processes send one cap notice
      Given several processes that see one organization pass the cap
      When each takes the month's notice
      Then exactly one gets it
      And the next month's notice can be taken again

    @unit
    Scenario: The cap notice tells operators who to contact
      When billing posts the PII financing cap notice
      Then the plan-limit channel gets the organization id, when the check stopped, the month, the cost and the cap
      And how to start the check again and find the spans stored meanwhile
      And without that channel billing answers that nothing was sent

    @unit
    Scenario: The early notice says the check still runs and how to keep it running
      When billing posts the PII financing notice before the cap
      Then the plan-limit channel gets the cost, and the flag that keeps the check running
