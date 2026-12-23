Feature: The model catalogue keeps the prices traces depend on
  The weekly sync rebuilds the catalogue from OpenRouter, litellm and Doubleword.
  Traces are priced from that catalogue, so a model a source stops listing, or one
  no source lists at all, still needs a price for as long as people call it.

  Rule: A model no source lists any more keeps its last entry

    @unit
    Scenario: The sync keeps a model OpenRouter stopped listing
      Given the previous catalogue has a model no source lists any more
      When the sync works out which previous models to keep
      Then that model is kept with its last price

    @unit
    Scenario: The sync leaves Doubleword models to the Doubleword rule
      Given the previous catalogue has a Doubleword model Doubleword no longer serves
      When the sync works out which previous models to keep
      Then that model is not kept by the carry-forward

    @unit
    Scenario: The sync never carries forward a model the overlay already defines
      Given the previous catalogue has a model the overlay also defines
      When the sync works out which previous models to keep
      Then the overlay entry is the one that stays

  Rule: A model only verified organisations can call is priced from the overlay

    @unit
    Scenario: A bare Claude Mythos id from a coding agent trace is priced
      Given a span whose model is the bare id claude-mythos-5-2
      When its cost is looked up in the catalogue
      Then it resolves to anthropic/claude-mythos-5-2 at Anthropic's list price, cache reads and writes included

  Rule: A new Claude version is priced as itself, not as the older model its name starts with

    @unit
    Scenario: Every way a Claude 5.6 id is written gets the 5.6 price
      Given calls to Claude Opus 5.6 and Claude Sonnet 5.6 written bare, dotted, dated, provider-prefixed, as a Bedrock or Vertex id, and as a batch id
      When their cost is looked up in the catalogue
      Then each resolves to its own 5.6 entry, never to Claude Opus 5 or Claude Sonnet 5

    @unit
    Scenario: A Claude 5.6 call with cached tokens costs what Anthropic charges
      Given a call with fresh input, output, cache reads, 5 minute cache writes and 1 hour cache writes
      When it is priced for Claude Opus 5.6 and for Claude Sonnet 5.6
      Then the cost is the sum of each token kind at Anthropic's list price

    @unit
    Scenario: The Claude 5.6 batch entries carry half the standard price
      Given the batch entries of Claude Opus 5.6 and Claude Sonnet 5.6
      When their prices are read from the catalogue
      Then every token rate is half of the standard rate
