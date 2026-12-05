Feature: A model priced by prompt length is charged at the tier its prompt reaches
  Some vendors charge more per token once a request's prompt passes a size. Claude Haiku 5.5
  costs five times its base rates for every token of a request whose prompt is over 100,000
  tokens, and the prompt counts every input token, cache reads and cache writes included.
  OpenRouter publishes these tiers as pricing overrides. A catalogue holding only the base rates
  prices a long prompt at a fifth of what the vendor bills.

  OpenRouter's override rules (https://openrouter.ai/docs/llms-full.txt, "Pricing Overrides"): an
  entry applies when every condition it names matches, a price key it leaves out inherits the base
  price, a later applicable entry wins per key, and "0" means free.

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

    @unit
    Scenario: An override with a condition besides prompt length is not kept as a tier
      Given OpenRouter prices a model with an override conditioned on prompt length and a weekday
      When the OpenRouter pricing is mapped to catalogue pricing
      Then the pricing carries no prompt-length tier

    @unit
    Scenario: An override that states only some prices is kept with only those prices
      Given OpenRouter prices a model with an override that states only an input price
      When the OpenRouter pricing is mapped to catalogue pricing
      Then the pricing carries a tier with that input price and no other price

    @unit
    Scenario: A tier's explicit zero cache price is kept as free
      Given OpenRouter prices a model with an override whose cache write price is "0"
      When the OpenRouter pricing is mapped to catalogue pricing
      Then the tier carries a cache write price of zero

    @unit
    Scenario: The sync refuses to write the catalogue when OpenRouter's raw pricing is unavailable
      Given OpenRouter's raw model pricing cannot be fetched
      When the model registry sync runs
      Then the sync fails before writing a catalogue without its tiers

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

    @unit
    Scenario: A price the tier leaves out is charged at the base price
      Given a rate whose tier states an input price only
      When a call over the tier's threshold is priced
      Then input tokens are charged at the tier price and output tokens at the base price

    @unit
    Scenario: Overlapping tiers apply in their listed order, the later one winning each price it states
      Given a rate with a tier above 200 tokens listed before a tier above 100 tokens
      When a call of 300 prompt tokens is priced
      Then the input price is the later tier's

    @unit
    Scenario: Audio tokens with no audio rate stay on the base text rate under a tier
      Given a rate with a prompt-length tier and no audio rates
      When a call over the tier's threshold reports audio tokens
      Then the audio tokens are charged at the base text rates
