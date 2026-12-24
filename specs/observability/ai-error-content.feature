Feature: A failed AI call leaves its facts in the log, never its content

  An AI SDK error carries the request body, the response, the headers and the prompt, and some
  of its messages quote them. Every process logs errors through one serialiser, so that is where
  the content is dropped, whichever module wrote the line.

  What stays: the error's name, the HTTP status, the provider's error code and type, a refused
  parameter we sent, the host, the model, whether a retry could help, the number of attempts and
  the call sites. The provider's sentence stays only for a refusal about the account or the model
  (402, 403, 404, 429), and only when it repeats nothing of the request.

  Background:
    Given a prompt that holds a marker text

  @unit
  Scenario: A failed AI call is logged without its request
    Given a provider that refuses the call and quotes the marker in its answer
    When the error is logged, plain, after retries, or inside other errors
    Then the line holds the status, the provider's error code and the model
    And the marker is nowhere in the line

  @unit
  Scenario: An AI error is safe under any field name of a log line
    When the error is logged under a field the logger has no serialiser for
    Then the marker is nowhere in the line

  @unit
  Scenario: A provider's sentence about the account stays readable
    Given a provider that answers 429 with a sentence about the rate limit
    When the error is logged
    Then the line holds that sentence
    But a 429 whose sentence quotes the prompt is logged without it

  @unit
  Scenario: A model answer the SDK could not read is not logged
    Given an SDK error whose message quotes the model's answer
    When the error is logged
    Then the answer is nowhere in the line

  @unit
  Scenario: A request that failed on an AI call is summarised without the prompt
    When the request's cause is summarised for its log record
    Then the marker is nowhere in the summary

  @unit
  Scenario: A span keeps the type of an AI error and not its message
    Given a span that recorded an AI SDK error
    When the span ends
    Then its exception and its status hold no marker
    And the exception keeps its type and its call sites

  @unit
  Scenario: A wrapped AI call failure is logged without the provider's sentence
    Given a provider that quotes the marker in its refusal
    When the module that made the call logs the failure it raises
    Then neither the module's line nor the raised error's line holds the marker

  @unit
  Scenario: A content filter refusal logs the filters that fired and not the answer
    Given a provider whose content filter refuses the prompt
    When the failure is logged
    Then the line names the filters that fired
    And the marker is nowhere in the line

  @unit
  Scenario: A playground stream that fails prints no request to the console
    Given a provider that refuses a playground call and quotes the marker
    When the stream fails
    Then nothing is printed to the console
