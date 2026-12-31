Feature: A failed AI call leaves its facts in the log, never its content

  An AI SDK error carries the request body, the response, the headers and the prompt, and some
  of its messages quote them. Every process logs errors through one serialiser, so that is where
  the content is dropped, whichever module wrote the line.

  What stays is a fixed list of facts: the error's name, the HTTP status, the provider's error code
  and type, a parameter name from a list we keep, the host, the model, whether a retry could help,
  the number of attempts, the call sites and the length of the text that was dropped. No sentence
  of a provider, of a customer's code or of a customer's data is logged, for any status. A log
  line does not compare the text with the request, because a short value would pass. A code, a type
  and an id are trusted when they are one word of at most 64 characters: a custom endpoint that
  puts a value of the request there is logged with it.

  The same rule holds for an error that could not read its input, because its text quotes it:
  JSON, a schema, a query language, what ClickHouse says of a statement, a request refused with
  400, 404, 409 or 422, and an answer of a provider we could not use. What stays is the position,
  the rule and the path, without a part that is not one short word: a sender names the keys of a
  record. A limit is not about an input, so it keeps its sentence. Of ClickHouse's errors only a
  listed few about the server or a limit keep theirs.

  It holds too for an error of a client that carries the request it sent or the answer it got: a
  failed Slack message holds the text and the webhook's address, and a mail server's refusal names
  the recipient. An error with the status of an answer is one of those, whichever library threw it.
  The status, the codes and the host stay. An error of our own whose sentence quotes another
  service's answer is marked where it is made, and is logged the same way. Any other
  error keeps its sentence and its call sites, and of its own fields the numbers, the dates, the
  codes and the ids: an object or a sentence hung on an error can be what a customer sent.

  The Go services follow the same rule through pkg/logsafe. An error of our own is logged by its
  code and the file and line that raised it, which name the message the caller read. What the
  caller is answered does not change.

  Background:
    Given a prompt that holds a marker of eight characters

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
  Scenario: A provider's sentence is not logged for any status
    Given a provider that answers 402, 403, 404 or 429 with a sentence that holds the marker
    When the error is logged
    Then the marker is nowhere in the line
    And the line holds the length of the sentence and the known parameters it names

  @unit
  Scenario: Errors around an AI error are logged without their text
    Given an error that holds an AI SDK error in its cause, a list, a map, a set or a plain field
    When it is logged with or without a message
    Then neither its own text nor that of the errors beside it is in the line
    And an error with no AI SDK error in it is logged as before

  @unit
  Scenario: An error that quotes the input it could not read is logged without it
    Given an error of a parser, a schema or a refused request that quotes the marker
    When it is logged, plain or inside another error, or summarised for the request log
    Then the line holds its type, its code and where the input broke
    And the marker is nowhere in the line
    And a refusal that is not about an input keeps its sentence

  @unit
  Scenario: A failed request of a client is logged without what it sent
    Given an error of an HTTP, Slack, AWS or mail client that holds its request or its answer
    When it is logged, plain or inside another error, or summarised for the request log
    Then the line holds the names, the codes and the status
    And neither the address, the body nor the answer is in the line

  @unit
  Scenario: No client library's error puts what it sent or read in the log
    Given an error of each library that sends for us, made by the library where it exports one
    And the marker where the library puts what it sent or read
    When it is logged, plain or inside our own error, or summarised for the request log
    Then the line holds the codes, the status and the id of the request
    And the marker is nowhere in the line

  @unit
  Scenario: A client library's error about its server keeps its sentence
    Given a Redis, Prisma or fetch error about a server or a constraint
    When it is logged
    Then the line holds its sentence

  @unit
  Scenario: An error that quotes another service's answer is logged without it
    Given an error of ours whose sentence holds the answer of another service
    When it is logged
    Then the line holds its type and its call sites
    And the marker is nowhere in the line
    And the caller still reads the sentence

  @unit
  Scenario: A database refusal keeps Postgres's own code
    Given a deadlock and a statement that ran out of time, each inside Prisma's error
    When it is logged
    Then the line holds the code Postgres gave, which tells the two apart
    And the line holds the model and the columns Prisma named

  @unit
  Scenario: An HTTP error of our own keeps its sentence
    Given an error of ours with an HTTP status, whose sentence we wrote
    When it is logged, plain or inside another error
    Then the line holds its sentence and its status

  @unit
  Scenario: A refused transform statement is logged by its place
    Given an ingestion source whose statement the gateway refuses, with an answer that quotes it
    When the batch is read without the transform
    Then the line holds the number of refusals, the statement, the line and the column
    And the marker is nowhere in the line

  @unit
  Scenario: Customer.io's refusal is logged by its length
    Given a call Customer.io refuses with a body that holds the marker
    When the refusal is logged
    Then the line holds the status and the length of the body
    And the marker is nowhere in the line

  @integration
  Scenario: Spans the collector could not store are logged by count and type
    Given a trace whose spans fail with an error that quotes the marker
    When the collector logs the failure
    Then the line holds how many failed and the types of the errors
    And the marker is nowhere in the line

  @unit
  Scenario: A judge's trace request that fails is logged as an error
    Given a scenario child whose judge trace read fails
    When the parent logs the failure
    Then the line holds the error itself, which the log states by the rules above

  @unit
  Scenario: An error of our own keeps its sentence and the codes among its fields
    Given an error of ours with a code, a number, ids, a sentence and a payload in its fields
    When it is logged under any field name
    Then the line holds its sentence, the code, the number and the ids
    And neither the other sentence nor the payload is in the line

  @unit
  Scenario: A failed Redis command is logged without what it wrote
    Given a Redis command that fails and carries its arguments
    When it is logged
    Then the line holds the command's name and its key
    And the value it wrote is not in the line

  @unit
  Scenario: A limit keeps the sentence that tells which one was reached
    Given a query refused because the server or the query ran out of memory or read too much
    When it is logged
    Then the line holds ClickHouse's sentence with the sizes

  @unit
  Scenario: An error of our own that quotes no input keeps its sentence
    Given an error of ours that is marked as quoting no input and holds the refused value
    When it is logged
    Then the line holds its sentence and the name of the field
    And the value is nowhere in the line

  @unit
  Scenario: The details of a handled error are kept when they are codes
    Given a handled error with a status, a code, a sentence and lists in its details
    When it is logged
    Then the line holds the status, the code and the list of codes
    And neither the sentence nor the list that holds one is in the line

  @unit
  Scenario: Logging an error never throws
    Given an error whose fields cannot be read
    When the error is logged
    Then the line is written with the fields beside it and the caller goes on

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
  Scenario: A span keeps no text of a wrapped or relayed error
    Given a span that recorded an error around an AI SDK error, or one another service sent us
    When the span ends
    Then its exception and its status hold no marker
    And the exception keeps its type and its call sites

  @unit
  Scenario: A wrapped AI call failure is logged without the provider's sentence
    Given a provider that quotes the marker in its refusal
    When the module that made the call logs the failure it raises
    Then neither the module's line nor the raised error's line holds the marker

  @unit
  Scenario: A failed judge call is logged by its cause and its model
    Given a judge model whose provider refuses with the marker
    When the evaluation records the failure
    Then the line holds the cause, the model, the provider's HTTP status and the reference the run shows
    And the marker is nowhere in the line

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
    And the marker is nowhere in the log line, also when the failure is a plain object

  @unit
  Scenario: A Go service states an error by its types and its length
    Given an error whose text holds the marker
    When the service states it for a log line
    Then the line holds the Go types of the error, its length and a failure of the network by name
    And a handled error is stated by its code and where it was raised

  @unit
  Scenario: A Go service names what a provider refused without its words
    Given a 400 that names a parameter and quotes the marker
    When the service states the refusal for a log line
    Then the line holds the provider, the model, the error type and code, and a parameter from the known list
    And the marker is nowhere in the line

  @unit
  Scenario: A refusal that quotes the prompt is logged without it and answered with it
    Given a gateway request that fails with an error that quotes the marker
    When the error response is written
    Then neither the failure line nor the request line holds the marker
    And the failure line holds the status, the code, the provider, the model and the request id
    And the caller reads the same answer as before

  @unit
  Scenario: The provider engine's own log lines carry no text
    Given a provider answer the engine cannot decode, or a line the engine logs itself
    When the gateway writes the line
    Then it holds where the line came from, the field that did not fit and lengths
    And the marker is nowhere in the line

  @unit
  Scenario: A panic is recorded by the type of its value
    Given a panic whose value holds the marker
    When it is recovered
    Then the log line and the span hold the type of the value and the stack
    And the marker is in neither

  @unit
  Scenario: A results batch that was refused is logged by its status
    Given an evaluation whose results batch is answered 500 with the marker
    When the run ends
    Then every line holds the status and none holds the marker
    And the author still reads the whole answer

  @unit
  Scenario: An error another service sent us is logged by its code
    Given an error rebuilt from the answer of a Go service, whose text holds the marker
    When a request that failed on it is logged
    Then the line holds its code and status
    And the marker is nowhere in the line
    And the caller reads the same answer as before

  @unit
  Scenario: A scenario run that fails logs its error without its text
    Given a scenario whose failure quotes the marker anywhere in its causes
    When the run or the generation fails
    Then the log line holds the error's name, code and status
    And the marker is nowhere in the line
    And the result the platform reads is unchanged
    And the line the child answers with is logged by its length

  @integration
  Scenario: A long reason for a failed run reaches the parent whole
    Given a run that fails with a reason longer than a pipe holds at once
    When the child process ends
    Then the parent reads the whole result line
    And the child ends with exit code 1

  @unit
  Scenario: A failed topic clustering page is logged without the service's answer
    Given a clustering page whose service fails with an answer that holds the marker
    When the page is tried again, and when it was the last attempt
    Then the line holds the error's type and its code
    And the marker is nowhere in the line
    And the run's record keeps the whole sentence

  @unit
  Scenario: A warning email that could not be sent is logged without its address
    Given a usage warning whose email is refused with a sentence that holds the address
    When the refusal and the summary of the warning are logged
    Then the lines hold the ids of the admins it did not reach
    And the address is nowhere in the lines

  @unit
  Scenario: An evaluator's error that holds a key is logged without its sentence
    Given an evaluator's error, or the error under it, whose sentence holds an API key
    When it is made ready for a log line
    Then the line holds its type and not its sentence
    And an error that holds no key keeps its sentence, whatever file it was thrown from

  @unit
  Scenario: An error that keeps a request or a storage address is logged without it
    Given a Stripe delivery whose signature does not match, and a stored payload that cannot be read
    When the failure is logged
    Then the line holds the error's type
    And neither the delivery's body and signature nor the storage address is in the line

  @unit
  Scenario: A refused Genie request is logged with its path
    Given a Databricks workspace that refuses a pull or an agent listing
    When the refusal is logged
    Then the line holds the status and the path that was asked
    And the workspace's own status text is not part of the error

  @unit
  Scenario: A refusal of another service is logged by its status
    Given another service, an agent or a customer's endpoint that refuses a call
    When the refusal is logged
    Then the line holds the status, or our own sentence with it
    And the answer's text is not in the line
    And a person who is shown the answer still is

  @unit
  Scenario: A migration that failed on too few replicas logs their counts
    Given a ClickHouse cluster with fewer live replicas than a write waits for
    When the migration run fails on it
    Then the line holds how many replicas are alive and how many are needed

  @unit
  Scenario: A blocked job's handler stack names the handler, never its message
    Given a handler's error with a two-line message, wrapped by the queue
    When the group is blocked and the line about it is written
    Then the handler stack names the function that threw
    And neither line of the message is in it

  @unit
  Scenario: Text that arrived from outside is logged by its length
    Given a tracked event, a broadcast or a cancellation that cannot be read or sent
    And a provider that refuses a credential check with a sentence
    When the line about it is written
    Then the line holds the ids, the codes and the length that are known
    And the text itself is nowhere in the line

  @unit
  Scenario: A span the pipeline refused is noted by the error's type
    Given a span whose hand-off fails with an error that quotes the marker
    When the failure is noted on the request's own span
    Then the note holds the error's type and never its message

  @unit
  Scenario: A failed node's log line never holds what the node was given
    Given a workflow node whose failure quotes the marker
    When the node failure is recorded
    Then the line holds the node, the error type and the provider's status, code and model
    And the marker is nowhere in the line, also for a short dataset value or what a code block printed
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
    When the query is asked for again, and when every attempt failed
    Then the line holds the kind of problem, its position and the length of the query
    And neither the query nor the sentence is in the line, also where the search falls back

  @unit
  Scenario: A failed scenario run is logged by its error's code and status
    Given a run that fails, before it starts or in its child, with a sentence
    When the failure line is written
    Then the line holds the error's code, the HTTP status it names and its length
    And the sentence is on the run and nowhere in the line

  @unit
  Scenario: A run refused before it starts is logged with its cause
    Given a run whose secret parameter does not open, or whose starter lacks a permission
    And an agent test whose target, project or agent does not allow it
    When the run is prepared
    Then a line of its own holds the error, or says what was missing
