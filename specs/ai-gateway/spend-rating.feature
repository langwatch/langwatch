Feature: The spend wire rates every billed quantity and marks what it cannot price
  As an operator paying for traffic through the gateway
  I want every quantity a provider bills to reach the debit
  So that a budget never under-counts and a zero charge can be found in the ledger

  # The catalog states a flat per-query rate for the web search tool on the
  # models that offer it. The provider bills each search on top of the tokens
  # the results add. A spend row that burned quantities and still rated at zero
  # is a catalog fault; its rate version starts with "unpriced:" so a ledger
  # read can find it.

  Rule: Web search tool calls price at the catalog's per-query rate

    @unit
    Scenario: the catalog carries the per-query web search rate to the cost rule
      Given a catalog entry with a web search rate
      When the static cost rules are built
      Then the cost rule for that model carries the web search rate

    @unit
    Scenario: the cost arithmetic prices each web search call
      Given a cost rule with token rates and a web search rate
      When a call reporting tokens and two web searches is priced
      Then the total is the tokens at their rates plus two searches at the per-query rate

    @unit
    Scenario: a spend record with web searches debits them
      Given a spend record for a model the catalog prices web search on
      When the spend wire rates a request that ran three web searches
      Then the charge includes three searches at the per-query rate

    @unit
    Scenario: a spend record without a web search count rates as before
      Given a spend record from an emitter that sends no web search count
      When the spend wire rates it
      Then only the token quantities are charged

    # Google bills Gemini 2.5 once per grounded prompt at 35 USD per 1,000 and
    # Gemini 3 and newer per search query at 14 USD per 1,000. The upstream
    # source prices both at the per-query rate, so the overlay corrects 2.5.
    @unit
    Scenario: A grounded Gemini 2.5 answer is priced at Google's price per grounded prompt
      Given a spend record for a Gemini 2.5 model with one web search
      When the spend wire rates it
      Then the search adds 0.035 USD
      And the same search on a Gemini 3 or newer model adds 0.014 USD

  Rule: Every lane records the web searches the provider reports, streamed or not

    # The provider's own count wins whenever the gateway holds its bytes:
    # Anthropic states usage.server_tool_use.web_search_requests, Gemini lists
    # groundingMetadata.webSearchQueries. Otherwise the engine's normalised
    # count stands. Repeated reports are never added up.

    @unit
    Scenario: A Messages answer without streaming counts the web searches the provider reports
      Given an Anthropic answer that reports three web searches
      When it is sent on /v1/messages with and without streaming, with and without an effort setting
      Then the usage records three web searches each time
      And the streamed and not streamed calls record the same tokens

    @unit
    Scenario: A Messages answer that ran no web search records none
      Given an Anthropic answer that reports no web search
      When it is sent on /v1/messages with and without streaming
      Then the usage records zero web searches

    @unit
    Scenario: A chat completion counts the web searches the provider reports
      Given a Claude answer on /v1/chat/completions that reports two web searches
      When it is sent with and without streaming
      Then the usage records two web searches each time

    @unit
    Scenario: A Responses answer counts each search once
      Given a Responses answer whose output holds web search calls and whose usage states a search count
      When its usage is read
      Then the stated count is recorded, never the two added together
      And an errored search the provider does not bill is not counted

    @unit
    Scenario: A Gemini answer counts the search queries it lists
      Given a Gemini answer whose grounding lists three search queries
      When it is read on the chat, Responses and native lanes, streamed or not
      Then the usage records three web searches
      And a grounded answer that lists no query keeps the engine's count
      And a stream whose frames arrive in one read keeps the count

    @unit
    Scenario: A Gemini answer counts the queries it lists the way Google bills its model
      Given a grounded Gemini answer that lists four search queries
      When it comes from Gemini 3 or a model name the gateway cannot place
      Then each unique non-empty query counts once over the whole answer, streamed or not
      When it comes from Gemini 2.5 or older
      Then it counts as one grounded prompt, however many queries or candidates
      And Google's bill can be higher, since it also bills queries the answer leaves out

    @unit
    Scenario: A translated streamed Messages answer keeps its web search count
      Given a streamed /v1/messages answer from a provider the gateway translates
      When the final usage reports two web searches
      Then the usage records two web searches

    @unit
    Scenario: A Codex answer counts its web search calls
      Given a Codex answer whose output items include two web search calls
      When it is read streamed and not streamed
      Then the usage records two web searches
      And an answer that searched once, opened a page and found text in it records one

    @unit
    Scenario: An Anthropic body the engine could not decode keeps its cache counts
      Given an Anthropic /v1/messages body with cache reads, cache writes and two web searches
      When the gateway reads its usage from the raw body
      Then the cache reads, cache writes and searches are all recorded

  Rule: On OpenAI and Azure OpenAI only a search step of a web search counts

    # A web search lists one web_search_call item per step: a search, opening
    # a page or finding text in a page. OpenAI bills only the search action.
    # An item with no action is an older answer and still counts.

    @unit
    Scenario: Only a search step of an OpenAI web search counts as a web search
      Given an OpenAI or Azure OpenAI answer that searched once, opened a page and found text in it
      When it is read on /v1/responses or /v1/messages, streamed or not
      Then the usage records one web search
      And an answer whose two web search items name no action records two

    @unit
    Scenario: A provider that does not say how it bills a search step counts every step
      Given an xAI answer that searched once, opened a page and found text in it
      When the gateway reads its usage
      Then the usage records three web searches

  Rule: A spend row that burned something and rated at zero is marked unpriced

    @unit
    Scenario: an unknown model with usage is stamped unpriced
      Given a spend record for a model the catalog does not carry
      When the spend wire rates a request that reported tokens
      Then the charge is zero
      And the rate version starts with "unpriced:" followed by the registry version

    @unit
    Scenario: a known model whose rule prices none of the quantities is stamped unpriced
      Given a spend record whose model rule prices characters only
      When the spend wire rates a request that reported tokens only
      Then the rate version starts with "unpriced:"

    @unit
    Scenario: a carried rate version keeps its value under the unpriced mark
      Given a spend record that carries its own rate version for an unknown model
      When the spend wire rates it
      Then the rate version is "unpriced:" followed by the carried version

    @unit
    Scenario: a priced row, a free model and an empty failure are not marked
      Given a priced request, a request on a deliberately free model and a failure with no usage
      When the spend wire rates each
      Then none of the rate versions starts with "unpriced:"
