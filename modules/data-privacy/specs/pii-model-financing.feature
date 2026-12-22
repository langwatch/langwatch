Feature: Strict PII redaction LangWatch pays for, until an admin changes it or the month's cap is passed

  LangWatch Cloud pays for the PII redaction model for some organizations: the
  ones on the free list (release_pii_redaction_model_free). Staff set their PII
  rules through ops functions. Such an organization is financed until one of
  its admins changes its PII settings and accepts the published price, which
  ends the financing for good.

  Financing has a monthly cap of 30 USD, compared with what the organization's
  unpriced model calls cost LangWatch that calendar month (UTC), not with their
  published price: short calls cost more than their characters are worth. Past
  it, Strict traces go to the rule-based check for the rest of the month, as an
  organization that accepted no price does, so nothing is stored unredacted.
  Evaluator checks and API calls stay on the model at no price: they have no
  rule-based check to fall back on. Operators hear of it once that month.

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

    @integration
    Scenario: An API key cannot change a financed organization's PII settings
      Given a financed organization
      When an organization key writes a PII change, or sets a project's PII level
      Then each is refused with pii_financing_acceptance_required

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

    @integration
    Scenario: The page asks with the estimated monthly cost and saves once accepted
      Given a financed organization's admin on the Data privacy page
      When the admin changes PII in the rule drawer, by the level picker or by deleting a rule
      Then a dialog shows the estimated monthly cost and the published price
      And accepting it writes the change with the acceptance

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
    Scenario: Past the cap Strict traces go to the rule-based check
      Given a financed organization whose model calls cost over 30 USD this month
      When a Strict trace is redacted
      Then Presidio redacts it and the model is not called
      And the batch is counted with the reason financing_capped

    @integration
    Scenario: Past the cap evaluator checks stay on the model at no price
      Given a financed organization whose model calls cost over 30 USD this month
      When a PII evaluator checks a text
      Then the model answers it, unpriced

    @integration
    Scenario: Operators hear once a month that an organization passed the cap
      Given a financed organization past the cap
      When its traces are redacted for the rest of the month
      Then billing is asked for one notice, naming the organization, the month, the cost and the cap

    @unit
    Scenario: A notice that was not sent is tried again and never fails a trace
      Given a financed organization past the cap and a notice that fails to send
      When its traces keep being routed
      Then each goes to the rule-based check
      And the notice is asked for again until it is sent

    @unit
    Scenario: The cap starts again each month
      Given a financed organization that passed the cap last month
      When a Strict trace is routed on the first of the next month
      Then it goes to the model, unpriced

    @integration
    Scenario: What free calls cost is summed per organization and month
      Given free and priced model calls of two organizations
      When one organization's days are read
      Then they hold its free calls' cost and characters alone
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
      Then the plan-limit channel gets the organization id, the month, the cost and the cap
      And without that channel billing answers that nothing was sent
