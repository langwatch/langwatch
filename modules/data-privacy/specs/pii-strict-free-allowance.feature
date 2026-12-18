Feature: A free organisation on LangWatch Cloud gets its first $1.00 of Strict free

  As LangWatch
  I want a free organisation that accepted Strict to run the PII Redaction Model only until its
  priced spend reaches $1.00
  So that nobody runs the paid model for nothing, and a free organisation can still try Strict

  Design: modules/data-privacy/adrs/002-strict-free-allowance.md. data-privacy folds billing's
  usage-billed fact and its own priced spend per organisation. Counted spend is every priced call
  of the organisation's whole life, before this shipped too; an unpriced (free-listed) call never
  counts. An organisation with no usage-billed fact reads as free. Enforcement sits behind the
  per-organisation flag release_pii_strict_free_allowance; off, everything is as before.

  Rule: The allowance is one rule over usage billing and lifetime priced spend

    @unit
    Scenario: A free organisation with spend under $1.00 has the rest of its allowance left
      Given an organisation that is not usage billed
      And its priced PII spend is $0.38
      When its Strict allowance is read
      Then it has $0.62 of $1.00 left

    @unit
    Scenario: A free organisation whose spend reached $1.00 has used its allowance
      Given an organisation that is not usage billed
      And its priced PII spend is $1.00
      When its Strict allowance is read
      Then its allowance is used

    @unit
    Scenario: A usage-billed organisation has no allowance, whatever its spend
      Given an organisation that is usage billed
      And its priced PII spend is $40.00
      When its Strict allowance is read
      Then it pays on the monthly bill and no allowance applies

    @unit
    Scenario: A paying organisation the meter does not bill is not capped
      Given an organisation on a paying plan that is not usage billed, such as the old tiered plan
      And its priced PII spend is $40.00
      When its Strict allowance is read
      Then no allowance applies, it is not capped and it sees no allowance, as today

    @unit
    Scenario: A self-hosted organisation is never capped and sees no allowance
      Given a self-hosted install with the free allowance flag on
      And a free organisation, or one billing never told us about, whose priced spend is $2.50
      When its Strict allowance is read
      Then it is not capped and it sees no allowance, as today

    @unit
    Scenario: Billing's usage-billed fact says whether the organisation is on a paying plan
      Given an organisation with an active paying subscription the meter does not bill
      When billing records its usage-billed fact
      Then the fact says it is not usage billed and is on a paying plan

    @unit
    Scenario: An organisation billing never told us about is read as free
      Given an organisation with no usage-billed fact folded
      When its Strict allowance is read
      Then it reads as free with its allowance counted

  Rule: data-privacy keeps its own folds of the facts the allowance needs

    @unit
    Scenario: The spend total adds every priced call and counts a repeated call once
      Given an organisation's spend total folds two priced calls of $0.20 and $0.30
      When the second call is recorded again
      Then the organisation's spend total is $0.50

    @unit
    Scenario: An unpriced call adds nothing to the spend total
      Given an organisation on the free list whose call is recorded at $0
      When the call's event is folded
      Then the organisation's spend total stays $0.00

    @unit
    Scenario: The newest usage-billed fact wins, and a real fact wins a tie over a catch-up
      Given data-privacy holds a usage-billed fact for an organisation
      When an older fact arrives, or a catch-up stamped at the same instant
      Then the held fact is kept

    @unit
    Scenario: Billing's usage-billed fact reaches data-privacy's own fold
      Given billing records that an organisation is usage billed
      When data-privacy's subscriber handles the fact
      Then data-privacy reads the organisation as usage billed

    @integration
    Scenario: A second usage-billing catch-up step is declared beside the first
      Given billing's first usage-billing catch-up already ran before data-privacy folded the fact
      When the worker lists its upgrade steps
      Then a second background catch-up step, waiting for old writers, re-sends each organisation's fact

    @integration
    Scenario: The spend total has a background replay step, so spend before this shipped counts
      Given priced calls recorded on the spend pipeline before the spend total existed
      When the worker lists its upgrade steps
      Then a background step replays the spend total lane from the start of the log

  Rule: Traces of a free organisation run the model until the allowance is used

    @unit
    Scenario: A free organisation that accepted, with allowance left, runs the model priced
      Given the free allowance flag is on for a free organisation that accepted the price
      And its priced spend is $0.40
      When a Strict batch is routed
      Then it goes to the model, priced

    @unit
    Scenario: A free organisation that used its allowance goes back to the rule-based check
      Given the free allowance flag is on for a free organisation that accepted the price
      And its priced spend is $1.00
      When a Strict batch is routed
      Then it goes to Presidio with the fallback reason free_allowance_used

    @unit
    Scenario: The batch that crosses $1.00 runs the model and the next one in the same minute does not
      Given the free allowance flag is on for a free organisation that accepted the price
      And its priced spend is just under $1.00
      When a Strict batch takes its spend past $1.00
      Then that batch ran on the model, priced, as Instant Evals lets its crossing call through
      And the next Strict batch, within the same minute, goes to Presidio with free_allowance_used

    @unit
    Scenario: A usage-billed organisation runs the model past $1.00
      Given the free allowance flag is on for a usage-billed organisation that accepted the price
      And its priced spend is $25.00
      When a Strict batch is routed
      Then it goes to the model, priced

    @unit
    Scenario: A free-listed organisation is never capped
      Given the free allowance flag is on for an organisation on the free list
      And it has no usage-billed fact
      When a Strict batch is routed
      Then it goes to the model, unpriced

    @unit
    Scenario: With the flag off a free organisation past $1.00 still runs the model
      Given the free allowance flag is off for a free organisation that accepted the price
      And its priced spend is $3.00
      When a Strict batch is routed
      Then it goes to the model, priced, as today

    @unit
    Scenario: A free organisation that upgrades runs the model again
      Given the free allowance flag is on for a free organisation that used its allowance
      When billing records that it is now usage billed
      Then its next Strict batch, once the routing cache is past, goes to the model, priced

    @unit
    Scenario: A paying organisation is never capped when the spend total cannot be read
      Given the free allowance flag is on
      And the spend total cannot be read
      When the Strict allowance of a usage-billed or a tiered organisation is read
      Then it is not capped, and the read never asks for its spend
      And the same read for a free organisation fails

    @unit
    Scenario: A failed allowance read keeps the batch off the model
      Given the free allowance flag is on for a free organisation that accepted the price
      And its spend total cannot be read
      When a Strict batch is routed
      Then it goes to Presidio with the fallback reason routing_error

  Rule: The gateway's PII door refuses a free organisation whose allowance is used

    @unit
    Scenario: A detect call from a free organisation past its allowance is refused before the model runs
      Given the free allowance flag is on for a free organisation that accepted the price
      And its priced spend is $1.00
      When it calls /v1/pii/detect
      Then the call is refused with pii_free_allowance_used, HTTP 402
      And the model is not called and nothing is priced

    @unit
    Scenario: A gateway call that would take a free organisation past $1.00 is refused before the model runs
      Given the free allowance flag is on for a free organisation that accepted the price
      And its priced spend is $0.999, so $0.001 is left
      When it calls /v1/pii/redact with 8,000 characters, priced at $0.004
      Then the call is refused with pii_free_allowance_used, HTTP 402, and the model is not called
      And a call priced within what is left is answered

    @unit
    Scenario: Gateway calls in flight together each pass, and the next call is refused
      Given the free allowance flag is on for a free organisation that accepted the price
      And its priced spend is $0.995, so $0.005 is left
      When two redact calls of 8,000 characters, each priced at $0.004, arrive together
      Then both are answered and priced, so its spend is $1.003, as Instant Evals allows
      And its next call is refused with pii_free_allowance_used, HTTP 402

    @unit
    Scenario Outline: A gateway call past $1.00 is answered when the allowance does not apply
      Given <who>
      And its priced spend is $25.00
      When it calls /v1/pii/detect
      Then the model answers and the call is <priced> as before

      Examples:
        | who                                                                          | priced   |
        | the free allowance flag is on for a usage-billed organisation that accepted | priced   |
        | the free allowance flag is on for an organisation on the free list          | unpriced |
        | the free allowance flag is off for a free organisation that accepted        | priced   |

    @unit
    Scenario: A gateway call whose allowance cannot be read is refused before the model runs
      Given the free allowance flag is on for a free organisation that accepted the price
      And its spend total cannot be read
      When it calls /v1/pii/redact
      Then the call fails, the model is not called and nothing is priced

    @unit
    Scenario: A redact call from a free organisation with allowance left is answered and priced
      Given the free allowance flag is on for a free organisation that accepted the price
      And its priced spend is $0.10
      When it calls /v1/pii/redact
      Then the model answers and the call is priced

  Rule: The settings page shows the allowance to a free organisation

    @unit
    Scenario: The settings snapshot carries the allowance only where it applies
      Given the free allowance flag is on
      When the settings snapshot is read for a free organisation, a usage-billed one and a free-listed one
      Then only the free organisation's snapshot carries its allowance

    @integration
    Scenario: A free organisation sees its first $1.00 free on the Strict card
      Given a free organisation on Essential with its whole allowance left
      When an admin opens Data privacy
      Then the Strict card says "First $1.00 free (about 2M characters)"

    @integration
    Scenario: Turning on Strict tells a free organisation what happens after its free $1.00
      Given a free organisation on Essential with its whole allowance left
      When an admin picks Strict
      Then the "Turn on Strict?" dialog says "Your first $1.00 is free. After that, Strict goes back to the basic check unless you upgrade."

    @integration
    Scenario: Turning on Strict tells a free organisation whose allowance is used that it stays on the basic check
      Given a free organisation on Essential whose allowance is used
      When an admin picks Strict
      Then the Strict card offers no free $1.00
      And the "Turn on Strict?" dialog says "Your free $1.00 of Strict is used, so Strict stays on the basic check unless you upgrade."

    @integration
    Scenario: A free organisation on Strict sees how much of its allowance is left
      Given a free organisation on Strict with $0.62 of its allowance left
      When an admin opens Data privacy
      Then the Strict card shows "Free allowance: $0.62 of $1.00 left" with a meter
      And the footnote says "Strict uses your free $1.00 from the next trace."

    @integration
    Scenario: A free organisation that used its allowance is told and offered Growth
      Given a free organisation on Strict that used its allowance
      When an admin opens Data privacy
      Then a banner says "Your free $1.00 of Strict is used. Strict is back on the basic check. Upgrade to Growth to keep Strict."
      And its Upgrade to Growth link goes to the Growth dialog address
      And the Strict card shows "Currently on rule-based (Presidio), no charge"
      And the footnote does not say Strict is billed from the next trace

    @integration
    Scenario: A paying organisation sees no allowance
      Given a usage-billed organisation on Essential
      When an admin opens Data privacy
      Then the Strict card and the dialog say nothing about a free $1.00

  Rule: With prepaid credits released, credits are asked first and the allowance after them

    # Credits are spent first (ADR-250): billing's payer is read before the allowance. Only a
    # payer of none reaches the allowance; an unknown payer is never free (ADR-250 decision 8).

    @unit
    Scenario: A free organisation nobody pays for runs the model while its allowance is left
      Given release_strict_credits and the free allowance flag are on for a free organisation
      And billing says nobody pays and it has allowance left
      When a Strict check runs on its traces
      Then it goes to the model, priced

    @unit
    Scenario: A free organisation nobody pays for, past its allowance, is counted as no_credits
      Given release_strict_credits and the free allowance flag are on for a free organisation
      And billing says nobody pays and its allowance is used
      When a Strict check runs on its traces
      Then it goes to the basic check, counted as no_credits

    @unit
    Scenario: Credits pay before the allowance is asked
      Given release_strict_credits and the free allowance flag are on for a free organisation
      And billing says credits pay
      When a Strict check runs on its traces
      Then it goes to the model, priced, and the allowance is not read

    @unit
    Scenario: An unknown payer does not reach the allowance
      Given release_strict_credits and the free allowance flag are on for a free organisation
      And billing could not say who pays and it has allowance left
      When a Strict check runs on its traces
      Then it goes to the basic check, counted as no_credits
