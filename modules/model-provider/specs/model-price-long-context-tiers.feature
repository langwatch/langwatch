Feature: A long prompt is priced at the model's long-context rates
  Some models charge more per token once a request's prompt passes a size, such
  as Claude Haiku 5.5 at five times its base rates beyond 100K prompt tokens.
  The prompt is everything the model reads: fresh input, cache reads and cache
  writes. Past the threshold every token of the request, output included, is
  priced at the higher rates. One rule prices this for every cost reader: trace
  spans, coding agent sessions, gateway spend and optimisation steps.

  Rule: A request's prompt size picks the rates it is priced at

    @unit
    Scenario: A prompt at or under the threshold is priced at the base rates
      Given Claude Haiku 5.5 from the committed catalogue
      When a call with a prompt of exactly 100,000 tokens is priced
      Then every token is priced at the base rates

    @unit
    Scenario: A prompt over the threshold prices every token at the long-context rates
      Given Claude Haiku 5.5 from the committed catalogue
      When a call whose fresh input, cache reads and cache writes add up to 150,000 tokens is priced
      Then input, output, cache reads and both cache write lifetimes are priced at the long-context rates
      And the cost is five times the base-rate cost

    @unit
    Scenario: Cache reads and writes count towards the prompt size
      Given a rate with a long-context tier above 100,000 prompt tokens
      When a call with 1,000 fresh input tokens and 120,000 cache read tokens is priced
      Then the call is priced at the long-context rates

    @unit
    Scenario: The highest tier the prompt passes applies
      Given a rate with tiers above 32,000 and above 256,000 prompt tokens
      When calls of 10,000, 100,000 and 300,000 prompt tokens are priced
      Then they are priced at the base, first and second tier rates

    @unit
    Scenario: A tier that names no rate for a bucket keeps the base rate for it
      Given a tier that states input and output rates only
      When a call over its threshold with cache reads is priced
      Then the cache reads are priced at the base cache read rate

    @unit
    Scenario: A project's own cost rule prices flat
      Given a span carrying a custom input and output rate for a tiered model
      When the span is priced
      Then the custom rates apply to every token, whatever the prompt size

  Rule: The catalogue carries the tiers upstream publishes

    @unit
    Scenario: The registry sync keeps OpenRouter's prompt-size price overrides as tiers
      Given OpenRouter lists a model with a price override from 100,000 prompt tokens
      When the OpenRouter models are mapped to catalogue entries
      Then the entry carries a tier above 100,000 prompt tokens with the override's rates

    @unit
    Scenario: The registry sync drops time-of-day price overrides
      Given OpenRouter lists a model whose overrides depend on the hour of the day
      When the OpenRouter models are mapped to catalogue entries
      Then the entry carries no tier

    @unit
    Scenario: The committed catalogue prices Claude Haiku 5.5's long context
      Given the committed catalogue
      Then Claude Haiku 5.5's cost rule carries the long-context tier of its entry, above its base rates

  Rule: A sum of calls is priced by each call's prompt, never by the sum

    @unit
    Scenario: Braided spans each under the threshold are priced at the base rates, whatever their sum
      Given a trace braids in three Claude Haiku 5.5 spans of 40,000 prompt tokens each
      When the trace header prices the braided spans
      Then their cost is three times one call's base-rate cost

    @unit
    Scenario: Braided spans either side of the threshold are each priced at their own tier
      Given a trace braids in a Claude Haiku 5.5 span of 40,000 prompt tokens and one of 150,000
      When the trace header prices the braided spans
      Then the smaller span is priced at the base rates and the larger at the long-context rates

    @unit
    Scenario: A pulled usage bucket is priced at the base rates
      Given a provider usage report bucket of 150,000 Claude Haiku 5.5 input tokens
      When the bucket is rated
      Then it is priced at the base input rate, because a bucket cannot say its calls' sizes

    @unit
    Scenario: A provider usage entry summing several calls is priced at the base rates
      Given an evaluator run whose Claude Haiku 5.5 calls sum to 150,000 input tokens in one entry
      When the entry is rated for the spend ledger
      Then it is priced at the base input rate, because the entry cannot say one call's prompt

    @unit
    Scenario: A single gateway request is priced by its own prompt
      Given one gateway request of 150,000 Claude Haiku 5.5 input tokens
      When its spend is rated
      Then it is priced at the long-context input rate
