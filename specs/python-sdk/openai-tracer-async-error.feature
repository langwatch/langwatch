Feature: Python SDK OpenAI tracer records a failed async request
  As a Python SDK user whose async OpenAI calls are autotracked
  I want a request that fails to show up in my trace as an errored LLM span
  So that an auth failure, rate limit or timeout is visible in LangWatch like it is for the sync client

  Background:
    The sync tracer wraps the original create call in a try block, so an
    exception ends the LLM span with the error. The async tracer awaited the
    call outside that block: the span was opened but never ended, so it was
    never exported, and the failure left no LLM span in the trace.

  @unit
  Scenario: an async chat completion that raises records an errored LLM span
    Given an AsyncOpenAI client autotracked inside a LangWatch trace
    And the endpoint answers 401
    When the caller awaits a chat completion
    Then the caller receives the openai AuthenticationError
    And an LLM span is exported with status ERROR

  @unit
  Scenario: an async legacy completion that raises records an errored LLM span
    Given an AsyncOpenAI client autotracked inside a LangWatch trace
    And the endpoint answers 401
    When the caller awaits a legacy completion
    Then the caller receives the openai AuthenticationError
    And an LLM span is exported with status ERROR

  @unit
  Scenario: the sync client keeps recording a failed chat completion
    Given an OpenAI client autotracked inside a LangWatch trace
    And the endpoint answers 401
    When the caller creates a chat completion
    Then an LLM span is exported with status ERROR

  @unit
  Scenario: a stream that breaks while the caller reads it records an errored LLM span
    Given an OpenAI or AsyncOpenAI client autotracked inside a LangWatch trace
    And the endpoint sends one stream chunk, then drops the connection
    When the caller iterates the stream
    Then the caller receives the connection error
    And an LLM span is exported with status ERROR

  @unit
  Scenario: a failed request with tuple messages keeps the request's own exception
    Given an AsyncOpenAI client autotracked inside a LangWatch trace
    And the endpoint answers 401
    When the caller awaits a chat completion with messages passed as a tuple
    Then the caller receives the openai AuthenticationError
    And an LLM span is exported with status ERROR
