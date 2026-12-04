Feature: OpenTelemetry evaluation results become evaluations
  OpenTelemetry's GenAI semantic conventions (v1.38.0) define one event for an evaluation:
  `gen_ai.evaluation.result`. A team that already sends it from any OpenTelemetry SDK sees its
  results as evaluations on the trace, with no LangWatch attribute and no LangWatch SDK.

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
