Feature: A gateway guardrail runs an evaluator at a label
  With release_online_evaluations_editor on, a new guardrail names an evaluator and a deploy label
  itself, with no monitor in between. Only fast engines run on the gateway: a decision model, a
  specialised model or code. The evaluator reads two variables of the call in flight, input and
  output, and the guardrail's failure mode decides what a slow or failing evaluator does (ADR-281).

  Rule: Saving a guardrail on an evaluator

    @unit
    Scenario: A guardrail is saved on an evaluator and a label with no monitor
      Given the editor flag is on and a decision judge labelled "production"
      When a guardrail is created on it at "production"
      Then the guardrail keeps the evaluator, the label and its variables
      And no monitor is asked for

    @unit
    Scenario Outline: An engine that is too slow for a request in flight is refused
      Given the editor flag is on and <evaluator>
      When a guardrail is created on it
      Then it is refused with "gateway_guardrail_engine_not_allowed" and the reason "<reason>"

      Examples:
        | evaluator                                        | reason               |
        | an LLM judge                                     | llm_judge            |
        | a deterministic evaluator                        | deterministic        |
        | a built-in evaluator that calls a language model | calls_language_model |
        | a built-in evaluator that is no guardrail        | not_a_guardrail      |

    @unit
    Scenario Outline: A fast engine is accepted
      Given the editor flag is on and <evaluator>
      When a guardrail is created on it
      Then the guardrail is saved

      Examples:
        | evaluator                 |
        | a decision judge          |
        | PII detection             |
        | a code evaluator          |
        | a workflow evaluator      |

    @unit
    Scenario: The engine is read at the label, not at the latest version
      Given an evaluator whose latest version is an LLM judge and whose "production" is a decision judge
      Then a guardrail at "production" is saved and one at the latest version is refused

    @unit
    Scenario: A required variable with nothing to read is refused by name
      Given a code evaluator that requires "question" and "answer"
      When a guardrail before the model call maps only "question" to the input
      Then it is refused with "gateway_guardrail_variables_invalid", naming "answer"

    @unit
    Scenario: The output cannot be read before the model call
      Given a code evaluator with a "text" variable
      When a guardrail before the model call maps "text" to the output
      Then it is refused with "gateway_guardrail_variables_invalid", naming "text"

    @unit
    Scenario: With the editor flag off a guardrail still needs a guardrail monitor
      Given the editor flag is off and an evaluator with no guardrail monitor
      When a guardrail is created on it
      Then it is refused with "gateway_guardrail_evaluator_invalid"

    @unit
    Scenario: Editing a guardrail made on a monitor keeps it on the monitor
      Given the editor flag is on and a guardrail made on a guardrail monitor
      When its name and failure mode are edited
      Then it still runs the monitor's evaluator

  Rule: Running it

    @unit
    Scenario: The check runs the evaluator version at the label
      Given a guardrail on an evaluator at "production"
      When the gateway checks a request
      Then the version at "production" runs with that version's settings and number

    @unit
    Scenario: A label moved to a slow engine stops the guardrail by its failure mode
      Given a guardrail on an evaluator whose label now points at an LLM judge
      When the gateway checks a request
      Then the evaluator does not run
      And a fail-closed guardrail blocks and a fail-open one allows

    @unit
    Scenario: An archived evaluator stops the guardrail by its failure mode
      Given a guardrail on an evaluator that was archived
      When the gateway checks a request
      Then a fail-closed guardrail blocks and a fail-open one allows

    @unit
    Scenario: A code evaluator reads the variables the guardrail maps
      Given a guardrail on a code evaluator that maps "question" to the input
      When the gateway checks a request whose content is "hello"
      Then the evaluator receives "question" as "hello"

    @unit
    Scenario: A judge after the model call reads the request only when its input is mapped
      Given a decision judge after the model call
      When its "input" variable is mapped to the input
      Then it reads the request and the reply
      And with "input" unmapped it reads the reply alone

    @unit
    Scenario: A guardrail on a monitor reads only the reply after the model call
      Given a guardrail on a monitor, after the model call
      When the call's request reaches the check with the reply
      Then its evaluator reads an empty input, as before

    @unit
    Scenario: A slow evaluator follows the guardrail's failure mode
      Given a guardrail on an evaluator that does not answer within the limit
      Then a fail-closed guardrail has no verdict and a fail-open one allows

  Rule: The data plane sends the request after the model call only when it is read

    @unit
    Scenario: The key's configuration says which response guardrails read the request
      Given one response guardrail whose variables read the input and one whose variables do not
      When the configuration is written for the gateway
      Then only the first is marked as reading the request

  Rule: Choosing the evaluator

    @unit
    Scenario: Every evaluator of the project is listed with why it cannot run
      Given a decision judge and an LLM judge
      When the choices are read
      Then both are listed, the LLM judge with the reason "llm_judge"

    @integration
    Scenario: The drawer offers fast engines and shows why the others cannot be picked
      Given the editor flag is on
      When the new guardrail drawer is opened
      Then a decision judge can be picked and an LLM judge is disabled, saying it does not run on the gateway

    @integration
    Scenario: The drawer saves the evaluator, the label and the variables
      Given the editor flag is on and a code evaluator with a "question" variable
      When it is picked at "production" to run before the model call and saved
      Then the guardrail is created with that label and "question" read from the input

    @integration
    Scenario: The drawer names a variable that has nothing to read
      Given a code evaluator whose required "answer" variable is not mapped
      When the drawer is saved
      Then it asks for "answer" and sends nothing

    @integration
    Scenario: A guardrail made from a virtual key is attached to it
      Given the editor flag is on and the drawer was opened from a virtual key with one guardrail
      When a guardrail is created
      Then the key keeps the guardrail it had and gains the new one

    @integration
    Scenario: The virtual key page opens the drawer for that key
      Given the editor flag is on
      When "Add guardrail" is pressed on a virtual key
      Then the drawer opens for that key

    @integration
    Scenario: With the editor flag off the drawer is the one on monitors
      Given the editor flag is off
      When the new guardrail drawer is opened
      Then it lists the evaluators with a guardrail monitor and no labels
