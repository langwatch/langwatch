Feature: A model priced by prompt length is charged at the tier its prompt reaches
  Some vendors charge more per token once a request's prompt passes a size. Claude Haiku 5.5
  costs five times its base rates for every token of a request whose prompt is over 100,000
  tokens, and the prompt counts every input token, cache reads and cache writes included.
  OpenRouter publishes these tiers as pricing overrides. A catalogue holding only the base rates
  prices a long prompt at a fifth of what the vendor bills.

  Rule: The sync keeps a vendor's prompt-length tiers on the catalogue entry

    @unit
    Scenario: The sync maps OpenRouter's prompt-length override onto the catalogue pricing
      Given OpenRouter prices Claude Haiku 5.5 with an override from 100,000 prompt tokens
      When the OpenRouter pricing is mapped to catalogue pricing
      Then the pricing carries a tier above 100,000 prompt tokens at the override's rates

    @unit
    Scenario: An override that is not priced by prompt length is not kept as a tier
      Given OpenRouter prices a model with time-of-day overrides only
      When the OpenRouter pricing is mapped to catalogue pricing
      Then the pricing carries no prompt-length tier

  Rule: A call whose prompt is over the threshold is priced at the tier's rates

    @unit
    Scenario: A Haiku 5.5 call whose prompt is over 100,000 tokens is priced at the long-prompt tier
      Given the committed catalogue
      When a Claude Haiku 5.5 call with 150,000 input tokens and 2,000 output tokens is priced
      Then every token is charged at the long-prompt rates

    @unit
    Scenario: Cache reads and writes count toward the prompt length
      Given the committed catalogue
      When a Claude Haiku 5.5 call with 20,000 input, 70,000 cache-read and 15,000 cache-write tokens is priced
      Then every token, cached ones included, is charged at the long-prompt rates

    @unit
    Scenario: A Haiku 5.5 call whose prompt is exactly 100,000 tokens stays on the base rates
      Given the committed catalogue
      When a Claude Haiku 5.5 call with 100,000 input tokens and 1,000 output tokens is priced
      Then every token is charged at the base rates
