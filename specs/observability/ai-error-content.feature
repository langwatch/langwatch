Feature: A failed AI call leaves its facts in the log, never its content

  An AI SDK error carries the request body, the response, the headers and the prompt, and some
  of its messages quote them. Every process logs errors through one serialiser, so that is where
  the content is dropped, whichever module wrote the line.

  What stays: the error's name, the HTTP status, the provider's error code and type, a refused
  parameter we sent, the host, the model, whether a retry could help, the number of attempts and
  the call sites. The provider's sentence stays only for a refusal about the account or the model
  (402, 403, 404, 429), and only when it repeats nothing of the request.

  The Go services follow the same rule through pkg/logsafe. A sentence the service wrote itself
  stays unless it repeats the request, and then the line says where it was raised. What the caller
  is answered does not change.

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

  @unit
  Scenario: A Go service keeps a provider's sentence only when it is about the account and quotes nothing
    Given a provider's refusal and the request it refused
    When the service states the refusal for a log line
    Then the sentence stays for a 402, 403, 404 or 429 that repeats nothing of the request
    And any other sentence is withheld, also when the request is not at hand to compare with

  @unit
  Scenario: A Go service names what a provider refused without its words
    Given a 400 that names a parameter and quotes the marker
    When the service states the refusal for a log line
    Then the line holds the provider, the model, the error type and code, and the parameter we sent
    And the marker is nowhere in the line

  @unit
  Scenario: A refusal that quotes the prompt is logged without it and answered with it
    Given a gateway request that fails with an error that quotes the marker
    When the error response is written
    Then neither the failure line nor the request line holds the marker
    And the failure line holds the status, the code, the provider, the model and the request id
    And the caller reads the same answer as before

  @unit
  Scenario: A provider's sentence about the account stays on the gateway's line
    Given a provider that answers 429 with a sentence about the rate limit
    When the error response is written
    Then the failure line holds that sentence
    But a message that quotes the prompt is replaced by the place that raised it

  @unit
  Scenario: A failed node's log line never holds what the node was given
    Given a workflow node whose failure quotes the marker
    When the node failure is recorded
    Then the line holds the node, the error type and the provider's status, code and model
    And the marker is nowhere in the line
    And the error the author reads is unchanged

  @unit
  Scenario: A failed request's log line never holds the request
    Given a workflow or playground request that fails with an error that quotes the marker
    When the error response is written
    Then the marker is nowhere in the line
    And the caller reads the same answer as before

  @unit
  Scenario: A query a model wrote is logged by its size and where it broke
    Given a model that turns a sentence into a trace query that does not parse
    When the query is asked for again
    Then the line holds the kind of problem, its position and the length of the query
    And neither the query nor the sentence is in the line
