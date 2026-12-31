Feature: Strict PII checks are routed by who pays for them

  With prepaid credits (ADR-250), a Strict check goes to the PII Redaction Model only when
  someone pays for it: credits first, then the monthly bill for usage-billed organisations.
  Nobody paying means the basic check, which runs in the process. Billing answers who pays
  (BillingApi.getCreditPayer); data privacy only routes on the answer.

  The free list and the price acceptance come first, as today. Everything here is behind the
  release flag release_strict_credits; with it off, routing is exactly as before.

  Rule: The payer decides where a Strict check goes

    @unit
    Scenario Outline: A Strict check is routed by its payer
      Given release_strict_credits is on for an organisation that accepted Strict's price
      And billing says the payer is <payer>
      When a Strict check runs on its traces
      Then it goes to <route>

      Examples:
        | payer        | route                                           |
        | credits      | the model, priced                               |
        | monthly_bill | the model, priced                               |
        | none         | the basic check, counted as no_credits          |
        | unknown      | the basic check, counted as no_credits          |

    @unit
    Scenario: A payer read that fails is never free
      Given release_strict_credits is on for an organisation that accepted Strict's price
      And billing's payer read throws
      When a Strict check runs
      Then it goes to the basic check and never to the model

    @unit
    Scenario: The payer is read once a minute per organisation
      Given release_strict_credits is on for an organisation that accepted Strict's price
      When two Strict checks run within 60 seconds
      Then billing is asked who pays once

    @unit
    Scenario: Routing tells billing once a minute when nobody pays
      Given release_strict_credits is on for an organisation that accepted Strict's price
      And billing answers that nobody pays
      When two Strict checks run within 60 seconds
      Then billing is told once that the organisation's credits ran out
      And an unknown payer tells billing nothing

    @unit
    Scenario: With the flag off routing is unchanged
      Given release_strict_credits is off for an organisation that accepted Strict's price
      And it has credits left
      When a Strict check runs
      Then billing is not asked who pays, so routing draws no credits
      And the check is routed exactly as before

    @unit
    Scenario: The free list still wins
      Given an organisation on the free list for the PII Redaction Model
      When a trace with Strict is redacted
      Then it goes to the model at a price of zero
      And billing is not asked who pays
      And so does a call to /v1/pii, unless release_pii_checks_need_payer is on

    @unit
    Scenario: A paid-only PII call always has a payer, never the free list
      Given a /v1/pii call marked paid-only, as the Models Playground makes
      When the organisation is on the free list, or credits are not released for Strict
      Then billing is asked who pays, and the call is charged at its price
      And with nobody paying it is refused with pii_credits_required before the model runs

    @unit
    Scenario: Evaluator and guardrail checks are not routed by the payer
      Given release_strict_credits is on and billing says the payer is none
      When a PII evaluator or guardrail check runs
      Then it is routed exactly as before

  Rule: The /v1/pii door follows the same rule

    # The public door has no basic check: as with an unaccepted price, it refuses instead.

    @unit
    Scenario Outline: A /v1/pii Strict call is routed by its payer
      Given release_strict_credits is on for an organisation that accepted Strict's price
      And billing says the payer is <payer>
      When a Strict call arrives on /v1/pii
      Then it goes to <route>

      Examples:
        | payer        | route                                                 |
        | credits      | the model, priced                                     |
        | monthly_bill | the model, priced                                     |
        | none         | a pii_credits_required refusal (402), nothing charged |
        | unknown      | a refusal to retry (503), nothing charged             |

    @unit
    Scenario: A /v1/pii call is refused when billing could not read the balance
      Given release_strict_credits is on for a usage-billed organisation that accepted Strict's price
      And billing could not read its credit balance, so it names the monthly bill
      When a Strict call arrives on /v1/pii
      Then it is refused with a retry (503) before the model runs, nothing charged
      But a Strict check on its traces still goes to the model, priced on the monthly bill

  Rule: A free organisation may turn Strict on before it has credits

    @unit
    Scenario: A free organisation accepts Strict with no credits
      Given a free organisation with no credits
      When an admin accepts Strict's price
      Then the acceptance is recorded
      And Strict checks go to the basic check until credits land

    @unit
    Scenario: Strict checks go to the model once credits land
      Given a free organisation that accepted Strict's price and has no credits
      When it buys credits
      Then its next Strict check after the routing cache goes to the model

  Rule: A lost spend write is retried before the gateway answers

    @unit
    Scenario: A failed priced spend write is retried under the same request id
      Given the model answered a priced Strict batch
      And the first spend write fails
      When the write is retried
      Then it is retried a few times with a short wait, keyed by the same request id
      And a replay of the same request records one fact

    @unit
    Scenario: A spend write that stalls is given up within a bound
      Given the model answered a priced Strict batch
      And every spend write stalls without answering
      When the call is recorded
      Then each write is abandoned after 500 ms and retried under the same request id
      And after three writes the fact is kept in the outbox, which is given five seconds to answer
      And when the outbox does not answer either, the call is logged as not billed and the redaction is returned
      And the call is reported as one whose fact may still land, so its price is not answered as zero

    @unit @regression
    Scenario: A call holding many spans waits for their spend writes together
      Given one model call that answered 64 spans, each priced as its own fact
      And neither the queue nor the outbox answers a spend write
      When the call's spend is recorded
      Then each span's fact is written three times, beside the other spans' facts
      And the redaction is returned within the bound of one fact, about 7 s, not once per span

    @unit
    Scenario: A free call's spend write keeps today's handling
      Given the model answered a Strict batch at a price of zero
      And its spend write fails
      Then it is not retried
