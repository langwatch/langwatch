Feature: AI Gateway — prompt-cache token telemetry and cache-aware cost

  When a request reuses a provider's prompt cache, most of the prompt is read
  from cache at a fraction of the normal input price (≈10% for a cache read),
  while writing a new cache entry costs a premium. For billing and
  observability to be honest, the gateway's emitted trace span must record the
  cache token breakdown — how many tokens were read from cache, how many were
  written — as separate counts from the fresh, non-cached input tokens. The
  cost is then computed at cache pricing.

  Without the breakdown, a cached follow-up is billed as if every prompt token
  were fresh input. A customer reported this: an immediate follow-up that
  reused a ~37k-token cached prefix was priced as 37k fresh input tokens
  (dollars) instead of a cache read (cents).

  The span attribute names are the OTel GenAI dotted form, already read by the
  control-plane trace ingestion:
    gen_ai.usage.cache_read.input_tokens
    gen_ai.usage.cache_creation.input_tokens
  The fresh input-token count (gen_ai.usage.input_tokens) is the non-cached
  remainder and must NOT include the cached tokens, so the cost calculation can
  price each bucket once without subtraction.

  See also: span-shape.feature (the span the gateway emits), and the
  control-plane cost calculation that turns token counts into a cost.

  Background:
    Given a virtual key routing to a provider that supports prompt caching
    And the gateway emits a trace span per request

  # ==========================================================================
  # Gateway emission: the span must carry the cache breakdown
  # ==========================================================================

  @bdd @gateway @cache-telemetry @integration
  Scenario: A cached request records the cache-read and cache-write token counts on the span
    Given a follow-up request reuses a large cached prompt prefix
    When the gateway completes the request
    Then the span records the number of tokens read from the cache
    And the span records the number of tokens written to the cache
    And both are recorded separately from the fresh input-token count

  @bdd @gateway @cache-telemetry @integration
  Scenario: The fresh input-token count excludes cached tokens
    Given a request whose prompt is mostly served from the cache
    When the gateway completes the request
    Then the span's input-token count is only the non-cached remainder
    And it does not double-count the tokens read from or written to the cache

  @bdd @gateway @cache-telemetry @integration
  Scenario: A request with no cache activity records no cache tokens
    Given a request that neither reads nor writes the prompt cache
    When the gateway completes the request
    Then the span records no cache-read or cache-write tokens
    And the input-token count is the full prompt

  # A streamed response reaches the gateway as a sequence of network reads,
  # and a read boundary can land in the middle of the provider's usage
  # report. The report must survive that split: the input and cache counts
  # arrive exactly once, at the very start of the stream, so losing them
  # meters and bills the whole call at zero input.

  @bdd @gateway @cache-telemetry @unit
  Scenario: A usage report split across stream reads still counts
    Given a streamed response whose usage report arrives split across two reads
    When the stream completes
    Then the span records the full input-token count
    And the cache-read and cache-write token counts from that report

  # Anthropic states the cached tokens beside its input count, and a stream on
  # /v1/messages reaches the client untouched, so the gateway adds them up
  # itself. Every other lane states a prompt that already holds them. A count
  # that leaves them out has the cached share taken off twice, and part of the
  # new input goes uncharged.

  @bdd @gateway @cache-telemetry @unit
  Scenario: A streamed answer from Claude counts its prompt as the whole answer does
    Given a Claude answer that read part of its prompt from the cache and wrote part of it
    When the same answer arrives whole and streamed, on every route that serves Claude
    Then both state one prompt count that includes the cached tokens
    And both state one total
    And the input charged at the input rate is the part the cache did not serve

  @bdd @gateway @cache-telemetry @unit
  Scenario: A streamed web search counts the input the search added
    Given a streamed Claude answer that searched the web
    And the last usage report states more input than the first
    When the stream completes
    Then the prompt count is the one from the last report

  # Anthropic bills each server-side web search on top of the tokens. Every
  # /v1/messages lane reads usage.server_tool_use.web_search_requests, whether
  # the answer arrives whole or streamed, and whether the caller set an effort.
  # The count prices the call and debits budgets the same on both lanes.

  @bdd @gateway @cache-telemetry @unit
  Scenario: A non-streamed /v1/messages answer records the provider's web searches
    Given a Claude model answers /v1/messages without streaming
    And the provider reports three web searches
    When the gateway records usage, with and without an effort setting
    Then both records show three web searches
    And a streamed answer with the same usage shows the same three searches
    And the searches are billed the same and count against budgets

  # A cache write is priced by how long its entry lives: Anthropic charges twice
  # the input rate for an hour-long entry against 1.25 times for a five-minute
  # one, and states which is which only in its own `usage.cache_creation`
  # breakdown. The Anthropic-native lanes read that breakdown off the provider's
  # body and put it on the span. The translated messages lane reads the same
  # split from Bifrost's write details, which Bedrock fills. Other lanes carry
  # one flat cache-write count, so their writes stay priced short-lived; that is
  # a known gap, and the session totals a coding agent reports for itself are
  # where it would show.

  @bdd @gateway @cache-telemetry @unit
  Scenario: A cache write bought for an hour is recorded as such on the span
    Given an Anthropic-bound request whose response states its writes bought an hour-long entry
    When the gateway completes the request
    Then the span records how many tokens were written to an hour-long cache
    And they are recorded alongside, not instead of, the total written

  @bdd @gateway @cache-telemetry @unit
  Scenario: A cache write whose lifetime the provider did not state is left unqualified
    Given a response that reports cache writes without saying how long they live
    When the gateway completes the request
    Then the span records no hour-long cache write count
    And those writes are priced short-lived, as they were before

  # The raw-forward lane returns the provider's bytes verbatim while taking its
  # usage from the normalized struct, so the write total and the hour-long split
  # arrive from two different sources and the normalized struct reports no
  # writes at all. The span derives fresh input by subtracting the write total,
  # so leaving the pair unreconciled bills the same tokens as fresh input and
  # again as an hour-long write.

  @bdd @gateway @cache-telemetry @unit
  Scenario: An hour-long write count never exceeds the write total it is part of
    Given a response whose hour-long writes are larger than the reported write total
    When the usage is reconciled
    Then the write total covers the hour-long writes

  @bdd @gateway @cache-telemetry @unit
  Scenario: An hour-long cache write is not also counted as fresh input
    Given a lane that reports hour-long writes with no write total of its own
    When the gateway completes the request
    Then the span's input-token count excludes those written tokens
    And they are recorded once, as an hour-long cache write

  # ==========================================================================
  # Making caching happen: provider defaults, no configuration required
  # ==========================================================================

  @bdd @gateway @cache-telemetry @unit
  Scenario: Anthropic-bound requests get a prompt-cache breakpoint by default
    Given a request routed to an Anthropic model with no cache rules configured
    And the client sent no cache markers of its own
    When the gateway forwards the request
    Then the forwarded request carries a cache breakpoint covering the prompt prefix
    And an immediate follow-up in the same conversation is served from the provider's cache

  @bdd @gateway @cache-telemetry @unit
  Scenario: A client's own cache markers are never overridden by the default
    Given a request that already carries a cache marker the provider will honor
    When the gateway forwards the request
    Then the body is forwarded with the client's markers untouched
    And no additional breakpoint is injected

  @bdd @gateway @cache-telemetry @unit
  Scenario: Per-message cache markers on the chat dialect reach the provider instead of the default
    Given an OpenAI-dialect request with a cache marker on its system or user message
    When the gateway forwards the request to an Anthropic or Bedrock model
    Then the marker lands on that message's last content block, its lifetime kept
    And no default breakpoint is added beside it

  @bdd @gateway @cache-telemetry @unit
  Scenario: Providers that cache automatically are left alone
    Given a request routed to a provider that caches long prompts on its own
    When the gateway forwards the request
    Then the body is forwarded unchanged

  # ==========================================================================
  # Codex lane: the bundled-account lane reports its cached share too
  # ==========================================================================

  @bdd @gateway @cache-telemetry @unit
  Scenario: A codex-lane response's cached prompt share is captured
    Given a codex-backed request whose response reports part of the prompt as cached
    When the gateway completes the request
    Then the span records the number of tokens read from the cache
    And the fresh input-token count excludes the cached share

  # ==========================================================================
  # Cost: cache reads priced cheap, not as fresh input
  # ==========================================================================

  # Two surfaces price the same request: the trace, from the span the gateway
  # emits, and the budget, from the spend record it emits. Both feed the same
  # rate table, so they can only disagree when the two records state different
  # quantities. They did: the span took the cached tokens out of its input
  # count and the spend record did not, so the Usage page and the budget
  # reported different money for the same virtual key.

  @bdd @cost @cache-telemetry @unit
  Scenario: The trace and the bill price a cached request at the same number
    Given one cached request's usage as the gateway measured it
    When the trace surface and the spend surface each price it
    Then both arrive at the same cost
    And an input count that still holds the cached tokens costs more than both

  @bdd @cost @cache-telemetry @integration
  Scenario: Cost reflects cache pricing, not the full input price
    Given a span that read a large prompt prefix from the cache
    When the cost is computed for the span
    Then the cached-read tokens are priced at the provider's cache-read rate
    And the cached-write tokens are priced at the provider's cache-write rate
    And the resulting cost is far lower than pricing the same tokens as fresh input

  # ==========================================================================
  # End-to-end: a real cached follow-up is billed at cents, not dollars
  # ==========================================================================

  @bdd @cache-telemetry @e2e
  Scenario: A real cached follow-up is billed at the cache rate, not full input price
    Given a real agent wrapper sends a follow-up that reuses a cached prompt prefix
    When the trace lands in the product
    Then the span shows the cache-read token count
    And the computed cost reflects the cache-read rate, not the full input price
