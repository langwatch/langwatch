Feature: OpenTelemetry evaluation results become evaluations
  OpenTelemetry's GenAI semantic conventions (v1.38.0) define one event for an evaluation:
  `gen_ai.evaluation.result`. A team that already sends it from any OpenTelemetry SDK sees its
  results as evaluations on the trace, with no LangWatch attribute and no LangWatch SDK.

  It is the one shape LangWatch reads evaluations in. What the convention has no attribute for
  (a pass or fail, a cost, a status, a stable id) rides on `langwatch.evaluation.*` attributes
  beside it, and our SDKs send it as a span event on the span they evaluated. The event our
  older SDKs send, `langwatch.evaluation.custom`, is rewritten into this shape before it is read,
  so both are read by one parser and an older sender stores what it always stored (ADR-231).

  Evaluation peer-subscribes to log's and trace's facts and reports each result on its own
  reportEvaluation command. It never reads their tables, and the log record or the span event
  stays stored as it was (ARCHITECTURE.md section 9).

  Rule: Both ways of sending the event are read

    @integration
    Scenario Outline: A log record named gen_ai.evaluation.result becomes an evaluation on its trace
      Given a span was sent to the OTLP traces endpoint
      When an OTLP <encoding> log record with that event_name and the span's trace and span ids is sent
      Then the trace has one evaluation with the name, score, label and explanation that were sent
      And the log record is still stored on the trace

      Examples:
        | encoding |
        | protobuf |
        | JSON     |

    @integration
    Scenario: A span event named gen_ai.evaluation.result becomes an evaluation on its trace
      When a span carrying that event is sent to the OTLP traces endpoint
      Then the trace has one evaluation with the name, score, label and explanation that were sent

    @unit
    Scenario: A log record that names the event in the older event.name attribute is read the same
      Given a log record with no event_name field and an `event.name` attribute of "gen_ai.evaluation.result"
      When log prepares the record
      Then the record evaluation hears is named "gen_ai.evaluation.result"

    @unit
    Scenario: A JSON log export with a charset keeps its event name and trace
      Given a JSON log export sent as "application/json; charset=utf-8"
      When it is parsed
      Then its records keep their event name, trace id and span id

    @unit
    Scenario: Two results of one evaluation in one log request keep the order they were sent in
      Given one log request that reports one evaluation as failed and then as passed
      When evaluation hears the records and the failed one is accepted last
      Then only the passed result is reported, and the evaluation holds it

    @unit
    Scenario: A result of a later log request wins over an earlier request with several
      Given a log request with several results of one evaluation
      And another request received a millisecond later that reports the same evaluation
      When the results of the first request are accepted last
      Then the evaluation holds the result of the later request

    @unit
    Scenario: A result that names its trace but no span is an evaluation on the trace
      Given a log record with a trace id and no span id
      When evaluation hears the record
      Then it reports the evaluation on that trace

    @unit
    Scenario: A span carrying both our SDK's event and the standard event reports both
      Given a span with a `langwatch.evaluation.custom` event and a `gen_ai.evaluation.result` event
      When evaluation hears the span
      Then it reports one evaluation for each

  Rule: The attributes mean what the convention says

    @unit
    Scenario: Every attribute of the convention is read
      Given a result with a name, a score value, a score label, an explanation and a response id
      When evaluation reports it
      Then the evaluation carries the name, the score, the label and the explanation as its details
      And the response id is in the evaluation's inputs

    @unit
    Scenario: A score label is never a pass or a fail
      Given a result whose score label is "pass" or "fail"
      When evaluation reports it
      Then the label is kept and the evaluation has no pass or fail

    @unit
    Scenario: A result with an error type is an errored evaluation
      Given a result with `error.type` "timeout" and a stray score and label
      When evaluation reports it
      Then the evaluation is errored with "timeout" and has no score or label

    @unit
    Scenario Outline: A score value that is not a finite number is no score
      Given a result whose score value is <value>
      When evaluation reports it
      Then the evaluation has no score

      Examples:
        | value          |
        | an empty text  |
        | not a number   |

  Rule: The langwatch.evaluation extension carries what the convention lacks

    @unit
    Scenario: Every extension attribute is read
      Given a result with a pass, an evaluation id, an evaluator id, a guardrail flag, a cost id and a cost of 0.002 USD
      When evaluation reports it
      Then the evaluation carries the pass, both ids and the guardrail flag
      And it records a cost of 0.002 US dollars

    @unit
    Scenario: A cost with no currency is in US dollars and any other currency records none
      Given a result whose cost is 0.002 with no currency, or 0.002 EUR
      When evaluation reports it
      Then the first records 0.002 US dollars and the second no cost

    @unit
    Scenario: A named status wins over the error type
      Given a result with status "processed", an `error.type` and an older-convention `error.message`
      When evaluation reports it
      Then the evaluation is processed with its verdict and keeps the error message

    @unit
    Scenario: A skipped result has no verdict
      Given a result with status "skipped" and a stray score, label and pass
      When evaluation reports it
      Then the evaluation is skipped with no score, label or pass

    @unit
    Scenario: An error message and stack trace are the evaluation's error
      Given a result with `error.type`, `exception.message` and `exception.stacktrace`
      When evaluation reports it
      Then the evaluation is errored with the message as its error and the stack trace as its error details

    @unit
    Scenario Outline: An extension value that is not of its kind is ignored
      Given a result whose <attribute> is <value>
      When evaluation reports it
      Then the evaluation reads that attribute as absent

      Examples:
        | attribute                        | value      |
        | langwatch.evaluation.passed      | "yes"      |
        | langwatch.evaluation.status      | "finished" |
        | langwatch.evaluation.cost.amount | "-1"       |

    @unit
    Scenario: An evaluation id the sender gives is the evaluation's id on every delivery
      Given a result with `langwatch.evaluation.id` "eval_sdk_1"
      When evaluation hears it twice, as a log record or as a span event
      Then both reports carry the evaluation id "eval_sdk_1"

  Rule: The older SDK event is an alias of the standard event

    @unit
    Scenario: The older SDK event is rewritten into the standard event's attributes
      Given a span with a `langwatch.evaluation.custom` event
      When evaluation hears the span
      Then its payload is read as the attributes of a `gen_ai.evaluation.result` event

    @regression
    Scenario: An older SDK event stores what it stored before the alias
      Given `langwatch.evaluation.custom` payloads with and without ids, errors, statuses and verdicts
      When evaluation reports them through the alias
      Then each report is the one the older parser gave, with the same evaluation id

    @unit
    Scenario: An older SDK event whose payload does not parse is no evaluation
      Given a `langwatch.evaluation.custom` event whose payload is not JSON or names nothing
      When evaluation hears the span
      Then it reports nothing for that event

    @integration
    Scenario: The standard event and the older event store the same evaluation
      Given a span with a `gen_ai.evaluation.result` event carrying the extension attributes
      And another span with the same result as a `langwatch.evaluation.custom` event
      When both are sent to the OTLP traces endpoint
      Then both traces have the same stored evaluation

  Rule: Redelivery never duplicates and different results never merge

    @unit
    Scenario: The same log record delivered twice is one evaluation
      When evaluation hears the same log record twice, minutes apart
      Then both reports carry the same evaluation id

    @unit
    Scenario: The same span delivered twice is one evaluation for each result
      When evaluation hears the same span twice, minutes apart
      Then both reports carry the same evaluation id

    @unit
    Scenario: Two results of the same name on one span both survive
      Given two results with the same name on one span, as log records or as span events
      When evaluation reports them
      Then they have different evaluation ids

  Rule: Anything else stays what it was

    @unit
    Scenario: A result without a trace id stays a plain log
      Given a log record named "gen_ai.evaluation.result" with no trace id
      When evaluation hears the record
      Then it reports nothing

    @unit
    Scenario: A result without the required name is no evaluation
      Given a result with no `gen_ai.evaluation.name`
      When evaluation hears it
      Then it reports nothing

    @unit
    Scenario: A record from a resync reports nothing
      Given a log record accepted more than an hour ago
      When evaluation hears the record
      Then it reports nothing

    @integration
    Scenario: The worker hosts evaluation's lane on log's records
      Given the worker booted over its installed modules
      Then evaluation_processing carries the logEvaluationResult lane
