Feature: PII evaluators, guardrails and API calls run for organizations that pay for them

  Three checks use the PII redaction model besides trace redaction: the PII
  evaluator, the PII guardrail and POST /v1/pii. LangWatch pays for the traces
  of a financed organization (pii-model-financing.feature) and for none of
  these three, from the first check and not only past the monthly cap.

  A refused evaluator or guardrail is a skipped evaluation, never an error or
  a pass. A skipped guardrail lets the text through unchecked: a design choice,
  so a missing payer does not stop the traffic. Calls to the guardrails API of
  a project with release_online_evaluations_editor on follow ADR-282 instead:
  a skipped guardrail judged nothing and does not pass. A refused API call answers
  402 pii_checks_not_paid. Both say that an organization admin can accept the
  price in Settings, Data privacy.

  release_pii_checks_need_payer asks every other Cloud organization for an
  accepted price its bill or credits can carry. It is off by default.
  release_pii_checks_unpaid lets a named organization run the checks without
  one, for LangWatch's own: a financed one runs free, any other is priced as if
  the payer rule did not exist. Both are read once a minute per organization.
  Self-hosted reads neither: the model comes with the Enterprise licence.

  Rule: LangWatch pays for a financed organization's traces only

    @integration
    Scenario: A financed organization's evaluator and guardrail do not run
      Given a financed organization, on a paid plan or on the free one
      When it runs a PII evaluator and a PII guardrail
      Then each is answered as not paid, with the reason price_not_accepted
      And on the free plan the reason is plan_required, since accepting would not run it
      And the model is not called and nothing is priced
      And the evaluator picker is told the same

    @integration
    Scenario: A financed organization's API call answers 402 with the same text
      Given a financed organization that accepted the price before LangWatch paid for it
      When it calls POST /v1/pii
      Then the call answers 402 pii_checks_not_paid with the evaluator's text
      And the model is not called and nothing is priced

    @integration
    Scenario: After an admin accepts the price every PII check runs and is billed
      Given a financed organization whose admin accepted the price
      When it runs a PII evaluator, a PII guardrail and a /v1/pii call
      Then each is answered by the model at the published price per character

    @integration
    Scenario: Accepting the price on a free plan leaves its checks skipped
      Given a financed organization on the free plan whose admin accepted the price
      When it runs a PII guardrail
      Then it is skipped with the reason plan_required, never a refusal that blocks the text
      And a /v1/pii call is answered by the model at the published price per character

    @integration
    Scenario: A financed organization's check is skipped when its plan cannot be read
      Given a financed organization whose plan read fails
      When it runs a PII guardrail
      Then it is skipped with the reason price_not_accepted, never an error that blocks the text

    @integration
    Scenario: An organization kept free is paid for its traces only
      Given an organization staff keep free
      When it runs a PII evaluator or calls /v1/pii
      Then neither runs

  Rule: A release flag asks every other Cloud organization for a payer

    @integration
    Scenario: Without the release flag nothing changes for other organizations
      Given an organization on a paid plan with no accepted price
      When it runs a PII evaluator
      Then the model answers it, priced

    @integration
    Scenario: With the release flag a check needs an accepted price that can be charged
      Given an organization with release_pii_checks_need_payer on
      When it runs a PII check with no accepted price, or with one no bill can charge
      Then the check does not run and says which of the two is missing
      And a /v1/pii call answers 402 pii_checks_not_paid, counted under the same reason
      And with an accepted price that can be charged it runs

    @unit
    Scenario: A call whose credits ran out is told to buy more
      Given an organization asked for a payer, with credits released and spent
      When it calls POST /v1/pii
      Then the call answers 402 pii_credits_required

    @integration
    Scenario: A check runs when its bill could not be read
      Given an organization with release_pii_checks_need_payer on and an accepted price
      When billing cannot say whether it can be charged
      Then its PII evaluator runs

    @integration
    Scenario: A free plan is still told to upgrade
      Given an organization on the free plan with release_pii_checks_need_payer on
      When it runs a PII evaluator
      Then the check is refused with pii_model_plan_required

    @integration
    Scenario: Self-hosted checks never look for a payer
      Given a self-hosted install with an Enterprise licence and the flags on
      When it runs a PII evaluator
      Then the model answers it at price zero

    @integration
    Scenario: An operator can let an organization run its checks unpaid
      Given an organization with release_pii_checks_unpaid on
      When it runs a PII evaluator, financed or asked for a payer
      Then the model answers it

    @integration
    Scenario: An operator's exemption covers the API call too
      Given a financed organization with release_pii_checks_unpaid on and no accepted price
      When it calls POST /v1/pii
      Then the model answers it at price zero

  Rule: Staff see which check an organization uses

    @integration
    Scenario: Evaluators, guardrails and API calls are counted apart
      Given an organization that runs each of the three
      When staff read its PII usage
      Then each has its own count of checks and characters
      And a check with no payer is counted under its reason
