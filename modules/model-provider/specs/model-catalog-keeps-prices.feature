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

  Rule: A price OpenRouter rounds up is corrected from the overlay

    @unit
    Scenario: A small OpenAI model's cache reads cost what OpenAI lists
      Given calls to GPT-5 Nano, GPT-5 Mini and GPT-4.1 Nano that read tokens from the cache
      When their cost is looked up in the catalogue
      Then each cache read is priced at the rate on OpenAI's own model page

  Rule: The end of Google's introductory Flash prices is priced from the overlay

    @unit
    Scenario: A Gemini Flash call costs what Google lists from January 2027
      Given calls to Gemini 3.8, 3.7 and 3.6 Flash, written with the Gemini or the Vertex prefix
      When their cost is looked up in the catalogue
      Then input, output, cache reads and cache writes are priced at Google's list price from 1 January 2027

    @unit
    Scenario: The Gemini Flash batch entries cost less than the standard ones
      Given the batch entries of Gemini 3.8, 3.7 and 3.6 Flash
      When their prices are read from the catalogue
      Then the input, output and cache read rates are below the standard ones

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
    Scenario: A Claude 5.6 call with cached tokens is priced at its own catalogue rates
      Given a call with fresh input, output, cache reads, 5 minute cache writes and 1 hour cache writes
      When it is priced for Claude Opus 5.6 and for Claude Sonnet 5.6
      Then the cost is the sum of each token kind at that model's catalogue rate

    @unit
    Scenario: The Claude 5.6 batch entries cost less than the standard ones
      Given the batch entries of Claude Opus 5.6 and Claude Sonnet 5.6
      When their prices are read from the catalogue
      Then every token rate is below the standard rate

  Rule: A new model with no usable price stays out of the catalogue

    @unit
    Scenario: A new model that comes without a price is left out and reported
      Given a source lists a new model at a price of zero
      When the sync settles the catalogue
      Then the model is not in the catalogue
      And the report names it as left out

    @unit
    Scenario: A new model with only a web search or long prompt rate is left out
      Given a source lists a new model whose tokens cost zero, with a price per web search or above a prompt size
      When the sync settles the catalogue
      Then the model is not in the catalogue, because its ordinary tokens would cost nothing
      And the report names it as left out, with the priced sibling its calls match

    @unit
    Scenario: The report names the shorter sibling a left out model is priced as
      Given a new model without a price whose id starts with the id of a priced model
      When the sync settles the catalogue
      Then the report says calls to the new model are priced as that sibling

    @unit
    Scenario: A model already in the catalogue without a price stays there
      Given the previous catalogue has a model priced at zero
      When a source lists it at zero again
      Then the model is still in the catalogue

    @unit
    Scenario: A model that gains a price is reported as good news
      Given a catalogue model without a price
      When a source starts sending one
      Then the price is written and the report says the model now has a price

    @unit
    Scenario: A known unpriced model that gains a price does not fail the price check
      Given a model on the list of known unpriced models
      When the committed catalogue has a price for it
      Then the price check still passes

    @unit
    Scenario: A model without a price that nobody listed still fails the price check
      Given a committed model that lost its price, or a new model without one
      When the catalogue is checked for missing prices
      Then the check names that model

  Rule: A model that stays in the catalogue never loses a price through the sync

    @unit
    Scenario: A price a source stops sending keeps its old value
      Given a catalogue model whose price field is missing or zero in this run
      When the sync settles the catalogue
      Then the field keeps its old value and the report names it as kept

    @unit
    Scenario: A kept cache read price above the new input price is kept and named as odd
      Given a catalogue model whose cache read price the source stopped sending
      When its input price drops below that cache read price
      Then the cache read price is kept and the report names it as odd

    @unit
    Scenario: A model past its shutdown date keeps its prices
      Given a model its provider has shut down
      When the source stops sending one of its prices
      Then the model keeps that price for the traces that still carry it

    @unit
    Scenario: A long prompt rate a source stops sending is kept
      Given a catalogue model with a higher rate above a prompt size
      When the source stops sending that rate
      Then the rate is kept and the report names it as kept

    @unit
    Scenario: A long prompt tier litellm removed does not come back
      Given a catalogue model whose rates litellm decides, with a higher rate above a prompt size
      When litellm prices the model in this run without that rate
      Then the rate is taken away and the report names it

    @unit
    Scenario: A long prompt tier stays when litellm could not be read
      Given a catalogue model whose rates litellm decides, with a higher rate above a prompt size
      When litellm cannot be read in this run and no other source sends that rate
      Then the rate is kept and the report names it as kept

    @unit
    Scenario: Keeping an old price never prices a model in two units
      Given a catalogue model priced per second
      When the source starts pricing it per token instead
      Then the model keeps its old per second price only
      And the report has one section for it, with the old and the new price and their units

  Rule: A big price move at OpenAI, Anthropic or Gemini waits for a person

    @unit
    Scenario: A price that more than doubles or halves at a held provider is held
      Given an OpenAI, Anthropic or Gemini model
      When one of its prices more than doubles or more than halves
      Then the old price stays and the report names the move as held

    @unit
    Scenario: A price that exactly doubles or halves goes through
      Given an OpenAI model
      When its prices exactly double and exactly halve
      Then the new prices are written and no big move is reported

    @unit
    Scenario: A big move on an open weight model goes through
      Given a gpt-oss or Gemma model, which many hosts serve at their own price
      When its price more than halves
      Then the new price is written and the report names the move

    @unit
    Scenario: A big move at any other provider goes through
      Given a model of a provider whose prices are not held
      When its price more than doubles
      Then the new price is written and the report names the move

  Rule: A new rate on a model that already had a price goes through and is reported

    @unit
    Scenario: A new rate on a model that already had a price is taken and reported
      Given a catalogue model with a price
      When a source starts sending a price field or a long prompt rate the model did not have
      Then the new rate is written and the report names it once

  Rule: The sync writes only what changed

    @unit
    Scenario: The order of models and keys stays and new models go last
      Given a source that lists the models and their fields in another order
      When the sync settles the catalogue
      Then every known model and key keeps its place
      And new models follow, sorted by id

    @unit
    Scenario: The same input twice gives the same file
      Given a catalogue the sync has just written
      When the sync runs again on the same input at a later time
      Then the file is byte for byte the same

  Rule: What is audited and reported is what is written

    @unit
    Scenario: The settled catalogue is the one that is audited and written
      Given a run where a source drops a known price and lists a new model without one
      When the run settles what it writes
      Then the catalogue to write has the kept price and leaves out the new model
      And the audit saw that same catalogue

    @unit
    Scenario: A report that cannot be written stops the run before the catalogue is written
      Given a run whose report file cannot be written
      When the sync runs
      Then the run fails and the catalogue on disk is unchanged

  Rule: Only a wrong or changed billing unit stops the weekly update

    @unit
    Scenario: A missing price and overlay drift are reported without blocking
      Given an audit with a missing price and an overlay price that drifted
      When the blocking findings are worked out
      Then there are none, and the report still lists both

    @unit
    Scenario: A changed billing unit always stops the weekly update
      Given a model whose source moved to another billing unit, with no second source to compare with
      When the blocking findings are worked out
      Then the model is a blocking finding until a person acts

    @unit
    Scenario: A price in the wrong unit still blocks
      Given an audit with a model priced in a unit its vendor does not bill
      When the blocking findings are worked out
      Then the model is a blocking finding

  Rule: The report names an outdated `latest` pin and a person moves it

    @unit
    Scenario: The report names a pinned model that is missing or behind a newer one
      Given a run whose settled catalogue lacks one pinned model and has a newer model than another
      When the sync settles the catalogue and writes the report
      Then the report names both pins, the newer model, and that a person must move them
      And the pins do not change what is written to the catalogue

    @unit
    Scenario: A newer model that is left out does not make a pin outdated
      Given a source lists a newer model than a pinned one, without a usable price
      When the sync settles the catalogue
      Then the report does not name that pin as outdated

    @unit
    Scenario: The report has no pin section when every pin is up to date
      Given a run whose settled catalogue has every pinned model and none newer
      When the report is written
      Then it has no section about pins

  Rule: The report reads well in a pull request

    @unit
    Scenario: The report lists each kind of change once
      Given a run that added, removed, left out, newly priced, gained a rate on, kept, held and moved something
      When the report is written
      Then it has the counts and one short section for each kind of change

    @unit
    Scenario: A very long list in the report is cut
      Given a run that kept a price on more models than a section lists
      When the report is written
      Then the section ends with how many more there are
