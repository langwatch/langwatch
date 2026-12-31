Feature: A gateway guardrail runs an evaluator at a label
  With release_online_evaluations_editor on, a new guardrail names an evaluator and a deploy label
  itself, with no monitor in between. A decision model, a specialised model or code runs on the
  gateway, and an LLM judge only after the model call. Each variable the evaluator declares reads
  the input or the output of the call in flight, and the guardrail's failure mode decides what a
  slow or failing evaluator does (ADR-285).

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
      When a guardrail before the model call is created on it
      Then it is refused with "gateway_guardrail_engine_not_allowed" and the reason "<reason>"

      Examples:
        | evaluator                                        | reason               |
        | an LLM judge                                     | llm_judge            |
        | a deterministic evaluator                        | deterministic        |
        | a built-in evaluator that calls a language model | calls_language_model |
        | a built-in evaluator that is no guardrail        | not_a_guardrail      |
        | an agent judge                                   | agent                |
        | an evaluator type this release does not know     | unknown_engine       |

    @unit
    Scenario: An LLM judge is accepted after the model call
      Given the editor flag is on and an LLM judge
      When a guardrail after the model call is created on it
      Then it is saved, and each name in the judge's prompt has to be mapped
      And a call is judged by it within the same limit as by any other evaluator
      And a judge that gives no verdict in time follows the guardrail's failure mode

    @unit
    Scenario: Only an exact check is accepted on streamed chunks
      Given the editor flag is on
      When a guardrail on each streamed chunk is created on a decision judge, an LLM judge, PII detection, a code evaluator, a format check or a text rule with a pattern
      Then it is refused with "gateway_guardrail_engine_not_allowed" and the reason "no_stream_chunks"
      And one created on an exact check, such as a competitor blocklist, is saved

    @unit
    Scenario: Streamed chunks take only an exact check with the editor flag off too
      Given the editor flag is off and an online evaluation that runs PII detection as a guardrail
      When a guardrail on each streamed chunk is created on it, or a saved one is moved to it
      Then it is refused with "gateway_guardrail_engine_not_allowed" and the reason "no_stream_chunks"
      And one on an exact check is saved, and a saved one can still be renamed

    @unit
    Scenario: When an attached guardrail runs is changed only once no key runs it
      Given a guardrail before the model call that two keys run
      When it is moved to after the model call
      Then the edit is refused with "gateway_guardrail_direction_in_use", naming both keys
      And its other settings can be edited
      And once no key runs it, the move is saved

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
    Scenario: A specialised model after the model call reads only the reply by default
      Given the editor flag is on, PII detection and a decision judge
      When a guardrail after the model call is created on each with no variables named
      Then PII detection reads only the reply
      And the decision judge reads the request and the reply

    @unit
    Scenario: A variable named like an object's own machinery is still checked
      Given an evaluator that requires a variable named "__proto__"
      Then it is mapped by default and named when nothing is mapped to it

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

    @unit
    Scenario: Renaming a guardrail does not check its evaluator again
      Given a guardrail whose evaluator's latest version no longer runs on the gateway
      When its name and failure mode are edited
      Then the edit is saved and its variables stay

    @unit
    Scenario: A new label or direction checks the saved variables again
      Given a guardrail that maps every variable of the version at "production"
      When it is moved to a label whose version needs another variable, or to before the model call
      Then the edit is refused with "gateway_guardrail_variables_invalid"

    @unit
    Scenario: Another evaluator drops the variables of the one before
      Given a guardrail on a code evaluator that maps "question"
      When it is moved to a decision judge with no variables named
      Then it reads the variables a new guardrail on that judge starts with

    @unit
    Scenario: Two edits at once never save a mix that was not checked
      Given two edits that read the same guardrail, one of its direction and one of its variables
      When both are saved
      Then the second is refused with "gateway_guardrail_changed"

    @unit
    Scenario: An edit names the guardrail its form was filled from
      Given a drawer opened on a guardrail that someone else has edited since
      When the drawer is saved
      Then the edit is refused with "gateway_guardrail_changed" and the other edit stays

    @unit
    Scenario: Two edits in one millisecond leave two versions
      Given a guardrail whose last edit is not older than the clock
      When it is edited again
      Then its new version is later than the one before

    @unit
    Scenario: An edit that cannot be announced is not saved
      Given a guardrail that a key runs, and a change feed that cannot be written
      When the guardrail is edited or archived
      Then the change fails, the guardrail stays as it was and nothing is audited

  Rule: The price of PII detection
    PII detection is paid, so the app shows its price before a guardrail that names its evaluator
    itself starts to run it, as the online evaluation editor does.

    @unit
    Scenario: A guardrail on PII detection needs the plan
      Given a project whose plan does not include PII detection
      When a guardrail is created on it, or one on another evaluator is moved to it
      Then it is refused with "pii_model_plan_required"

    @unit
    Scenario: A guardrail starts PII detection only once an admin accepted the price
      Given a project with the plan where no organization admin has accepted the price of PII checks
      When a guardrail is created on PII detection, or one on another evaluator is moved to it
      Then it is refused with "pii_checks_price_admin_only"
      And once an admin accepted the price it is saved

    @unit
    Scenario: A guardrail on PII detection is saved when its plan is not known
      Given a project whose plan cannot be read, or a server with no PII model
      When a guardrail is created on PII detection
      Then it is saved, and each of its checks asks again whether it is paid for

    @unit
    Scenario: The other edits of a PII guardrail ask nothing about its plan
      Given a guardrail on PII detection in a project whose plan ended
      When its name, direction or failure mode is edited
      Then the edit is saved

    @unit
    Scenario: PII detection is read at the guardrail's label
      Given an evaluator whose latest version is a decision judge and whose "production" detects PII
      And a project whose plan does not include PII detection
      Then a guardrail at "production" is refused and one at the latest version is saved
      And moving only the label of the saved one to "production" is refused too

    @unit
    Scenario: A guardrail that detects PII already moves without its plan
      Given a guardrail on PII detection in a project whose plan ended
      When it is moved to another evaluator or label that detects PII too
      Then the edit is saved

    @integration
    Scenario: The drawer shows the price before a guardrail starts PII detection
      Given the editor flag is on
      When a new guardrail on PII detection is saved, or one on another evaluator is moved to it
      Then the price is asked before anything is written
      And a yes saves the guardrail
      And closing the question writes nothing and keeps the drawer open

    @integration
    Scenario: The drawer reads the evaluator again before it decides about the price
      Given the drawer is open and its evaluator changed since the drawer read it
      When the guardrail is saved with another evaluator or label
      Then the price is asked by what the evaluator runs now, and also when it cannot be read again

    @unit
    Scenario: A key created with a guardrail that detects PII needs the accepted price
      Given a guardrail that detects PII, by its own evaluator or by the online evaluation it uses
      When a virtual key is created with it, from the app, the API, the MCP server or the CLI
      And the key names the project of its traces, or leaves it to its scope
      Then until an admin accepted the price it is refused with "pii_checks_price_admin_only"
      And no key is written

    @unit
    Scenario: Attaching a guardrail that detects PII to a key needs the accepted price
      Given a virtual key and a guardrail that detects PII
      When the key is updated to run it, whichever door the change comes through
      Or its traces go back to the project its scope names, which has that guardrail
      Then until an admin accepted the price it is refused with "pii_checks_price_admin_only"
      And a guardrail the key already runs, and any other edit of the key, ask nothing

    @unit
    Scenario: The guardrail list says which guardrails detect PII
      Given guardrails on PII detection, on a decision judge, at a label that detects PII and on online evaluations
      When the project's guardrails are listed
      Then the ones whose own version detects PII say so, and the one whose online evaluation does

    @unit
    Scenario: The guardrail list is shown when what a guardrail detects cannot be read
      Given guardrails whose evaluators cannot be read now
      When the project's guardrails are listed
      Then every guardrail is listed, and none is said to detect PII

    @integration
    Scenario: The guardrail list says when PII checks need a price or are paused
      Given a guardrail that detects PII, by its own evaluator or by the online evaluation it uses
      When no admin has accepted the price, or the organization reached its monthly maximum
      Then the page offers to confirm the price, or says until when such guardrails let everything through
      And with no such guardrail it says nothing

    @integration
    Scenario: The guardrail list says why PII detection cannot run on this server
      Given a guardrail that detects PII, on a server with no PII model
      When a member opens the page
      Then it says the model is not set up, how to set it up, and that such guardrails let everything through until then

    @integration
    Scenario: The drawer asks the price by the version at the label
      Given an evaluator whose latest version is a decision judge and whose "production" detects PII
      When a new guardrail at "production" is saved, or only the label of one is changed to it
      Then the price is asked before anything is written

    @integration
    Scenario: The drawer asks no price for other edits
      Given the editor flag is on
      When a guardrail on a decision judge is saved, a PII guardrail is only renamed
      Or one that detects PII already is moved to a version that does too
      Then no price is asked

  Rule: Running it

    @unit
    Scenario: A guardrail with no verdict is told apart from one that blocks
      Given a fail-closed guardrail whose evaluator fails, is refused or judges nothing
      When the gateway checks a call
      Then the answer refuses the call with the reason and says it has no verdict
      And when another guardrail blocks the same call, even later, the answer is that block

    @unit
    Scenario: A guardrail says whether the same call may get a verdict the next time
      Given a fail-closed guardrail whose evaluator's model is rate limited, too slow or down
      When the gateway checks a call
      Then the answer says it has no verdict and may be retried
      But a refused key, or a second guardrail that would fail again, is not to be retried

    @unit
    Scenario: A guardrail LangWatch failed to run is not the customer's fault
      Given a guardrail whose evaluator LangWatch failed to run, or which failed on our side
      When the gateway checks a call
      Then a fail-closed one answers a retryable 503 with no reason, which the gateway logs as its own fault
      And a fail-open one allows and names why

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
      And a fail-closed guardrail refuses the call with no verdict and a fail-open one allows
      And the reason says to set a decision model and choose it in the evaluator

    @unit
    Scenario: A label moved to a version with other required variables stops the guardrail
      Given a guardrail whose label now points at a version that requires a variable it does not map
      When the gateway checks a request
      Then the evaluator does not run
      And a fail-closed guardrail refuses the call with no verdict and a fail-open one allows

    @unit
    Scenario: An archived evaluator stops the guardrail by its failure mode
      Given a guardrail on an evaluator that was archived
      When the gateway checks a request
      Then a fail-closed guardrail refuses the call with no verdict and a fail-open one allows

    @unit
    Scenario: A code evaluator reads the variables the guardrail maps
      Given a guardrail on a code evaluator that maps "question" to the input
      When the gateway checks a request whose content is "hello"
      Then the evaluator receives "question" as "hello"

    @unit
    Scenario: A code evaluator does not receive the part of the call it does not map
      Given a guardrail after the model call on a code evaluator that maps only the output
      When the gateway checks a reply
      Then the evaluator receives no text of the request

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
    Scenario: The names in a decision judge's prompt are its variables
      Given a decision judge whose prompt is "Does {{output}} break {{policy}}?"
      Then a guardrail on it has to say what "output" and "policy" read
      And the judge receives the part of the call mapped to each name

    @unit
    Scenario: An evaluator that skips the call has not judged it
      Given a guardrail that names its evaluator, and the evaluator skips the call
      When the gateway checks a request
      Then a fail-closed guardrail refuses the call with no verdict and a fail-open one allows, naming the guardrail
      And a guardrail made on a monitor allows, as before
      And PII detection that is not paid for or has no model allows instead (specs/ai-gateway/guardrails.feature)

    @unit
    Scenario: An evaluator that answers only a category lets the call through
      Given a guardrail on an evaluator or on a monitor
      And its evaluator answers a category and has no failing categories set
      When the gateway checks a request
      Then the call goes through, whatever the guardrail's failure mode

    @unit
    Scenario: An evaluator that answers nothing has not judged the call
      Given a guardrail on an evaluator or on a monitor
      And its evaluator answers no pass, fail, score or label
      When the gateway checks a request
      Then a fail-closed guardrail refuses the call with no verdict and a fail-open one allows, naming the guardrail
      And an evaluator that answers a score with no pass or fail allows, as before

    @unit
    Scenario: A reply check that reads the request does not run without it
      Given a guardrail after the model call whose variables read the input
      When the check arrives without the request
      Then the evaluator does not run and the guardrail's failure mode decides

    @unit
    Scenario: A slow evaluator follows the guardrail's failure mode
      Given a guardrail on an evaluator that does not answer within the limit
      Then a fail-closed guardrail has no verdict and a fail-open one allows

    @unit
    Scenario: A guardrail that could not be read is retried, not reported as a block
      Given a guardrail whose evaluator or monitor cannot be read, as on a database error
      When the gateway checks a request
      Then a fail-closed guardrail has no verdict, so the caller may retry, and a fail-open one allows

    @unit
    Scenario: A guardrail whose evaluator is slow to read does not stop the others
      Given a fail-open guardrail whose evaluator cannot be read in time and another guardrail
      When the gateway checks a request
      Then the other guardrail runs and its verdict counts

    @unit
    Scenario: A fail-open guardrail with no verdict is named in the answer
      Given a fail-open guardrail whose evaluator gives no verdict
      When the gateway checks a request
      Then the check allows and names the guardrail and why it has no verdict

    @unit
    Scenario: A stream chunk goes through when the guardrail has no verdict
      Given a fail-closed guardrail on each streamed chunk, on an evaluator or on a monitor
      And its evaluator gives no verdict
      When the gateway checks a chunk
      Then the check allows and names the guardrail

    @unit
    Scenario: A slow chunk guardrail judges the whole streamed answer
      Given a saved guardrail on each streamed chunk, on a decision judge, PII detection or code
      When the gateway checks the whole answer of a streamed call with it
      Then its evaluator judges the answer and a failed check blocks
      And when it gives no verdict the check allows and names the guardrail (ADR-295)

  Rule: Evaluator asks which guardrails a save would stop (modules/evaluator/specs/evaluator-guardrail-check.feature)

    @unit
    Scenario Outline: A guardrail that could no longer run the saved evaluator is named
      Given a guardrail before the model call on the latest version of a text check, reading the input
      When evaluator asks about the evaluator as "<after>"
      Then the answer is <named>

      Examples:
        | after                                | named         |
        | code that requires input and output  | the guardrail |
        | code that requires the output alone  | the guardrail |
        | an exact match                       | the guardrail |
        | code that requires the input alone   | empty         |

    @unit
    Scenario Outline: A guardrail on a decision model is named when the judge no longer runs on it
      Given a guardrail before the model call on the latest version of a decision model
      When evaluator asks about the evaluator as "<after>"
      Then the answer is <named>

      Examples:
        | after                                        | named         |
        | an LLM judge                                 | the guardrail |
        | the same model with another name to read     | the guardrail |
        | the same model with other words and no names | empty         |

    @unit
    Scenario Outline: A slow evaluator does not stop a chunk guardrail, as it checks the whole answer
      Given a saved guardrail on each streamed chunk that runs <today>
      When evaluator asks about the evaluator as "<after>"
      Then the answer is <named> (ADR-295)

      Examples:
        | today            | after                                     | named         |
        | a text check     | a decision model                          | empty         |
        | a text check     | an LLM judge                              | empty         |
        | a text check     | a query                                   | the guardrail |
        | a decision model | code that reads a name it does not map    | the guardrail |

    @unit
    Scenario Outline: A guardrail made on a monitor is named when the monitor cannot give what is read
      Given a guardrail made on a monitor that runs the latest version of a text check
      And the monitor maps "question" from the input
      When evaluator asks about the evaluator as "<after>"
      Then the answer is <named>

      Examples:
        | after                                       | named         |
        | an exact match                              | the guardrail |
        | a query                                     | the guardrail |
        | a decision model with another name to read  | the guardrail |
        | code that requires a name it does not map   | the guardrail |
        | code that requires the output and question  | empty         |
        | an LLM judge                                | empty         |

    @unit
    Scenario: A guardrail made on a monitor follows the label of that monitor
      Given a guardrail made on a monitor whose label points at an older version
      When evaluator asks about the evaluator as an exact match
      Then the answer is empty, as the monitor keeps running the version at its label
      And once the label points nowhere the guardrail is named
      But a guardrail whose monitor is switched off is not named

    @unit
    Scenario: A guardrail the save does not touch is not named
      Given guardrails on a label the evaluator has, on another evaluator, and one that already
        could not run the latest version
      When evaluator asks about the evaluator as code that requires input and output
      Then the answer is empty
      And a guardrail on a label the evaluator does not have is named, as it runs the latest version

    @unit
    Scenario: Only the guardrails on a label that moves are named
      Given guardrails on "production" and on the latest version of a text check, both reading the
        input
      When evaluator asks about "production" at code that requires input and output
      Then the guardrail on "production" is named and the other is not
      And the answer is empty for code that requires the input alone

    @unit
    Scenario: Every guardrail that checks calls is named when nothing can run its evaluator
      Given one guardrail that runs the evaluator
      When evaluator asks which guardrails stop once no run of the evaluator can answer
      Then the guardrail is named, and it is not when it cannot run the evaluator today

    @unit
    Scenario: A label is moved off a version whose workflow is archived
      Given a guardrail on "production", which holds a version on an archived workflow
      When evaluator asks about "production" at another version, as a move or a removal gives it
      Then the answer is empty, as the guardrail runs nothing at that version today

    @unit
    Scenario: A label is moved when only the latest version's workflow is archived
      Given a guardrail on "production", and a latest version on an archived workflow
      When evaluator asks about a label at a version that can run
      Then the answer is empty
      And the guardrail is named when "production" would move to the version on that workflow

    @unit
    Scenario: A pin or an unpublish of an archived workflow stops nothing
      Given a guardrail on the latest version of an evaluator whose workflow is archived
      When evaluator asks about a changed latest version, or one that nothing can run
      Then the answer is empty

    @unit
    Scenario: A guardrail that cannot run the version at its label today is not named
      Given a guardrail on "production", which points at code that reads something it does not map
      When evaluator asks about "production" at code it cannot run either
      Then the answer is empty

  Rule: The data plane sends the request after the model call only when it is read

    @unit
    Scenario: The key's configuration says which response guardrails read the request
      Given one response guardrail whose variables read the input and one whose variables do not
      When the configuration is written for the gateway
      Then only the first is marked as reading the request

    @unit
    Scenario: The key's configuration says which chunk guardrails check the whole answer
      Given a key with chunk guardrails on a text rule, a slow evaluator, a format check and a text rule with a pattern
      When the configuration is written for the gateway
      Then every one but the text rule is marked as checking the whole answer
      And the evaluator's type and settings decide it, on a guardrail made on a monitor too

    @unit
    Scenario: Editing a guardrail reaches a gateway that already holds the key
      Given a key that runs a guardrail after the model call
      When the guardrail starts to read the request
      Then the key's configuration has another version
      And an edit of a guardrail the key does not run leaves the version as it was

    @unit
    Scenario: A key without guardrails keeps the version it had
      Given a key that runs no guardrail
      Then the project's guardrails are not read and add nothing to its configuration version

    @unit
    Scenario: Editing or archiving a guardrail tells the gateway about the keys that run it
      Given one key that runs a guardrail and one that does not
      When the guardrail is edited and then archived
      Then only the first key's configuration is announced as changed, each time

  Rule: Choosing the evaluator

    @unit
    Scenario: Every evaluator of the project is listed with why it cannot run
      Given a decision judge and an LLM judge
      When the choices are read
      Then both are listed, the LLM judge with the reason "llm_judge"

    @integration
    Scenario: The drawer offers what runs on the gateway and shows why the others cannot be picked
      Given the editor flag is on
      When the new guardrail drawer is opened
      Then a decision judge and an LLM judge can be picked, the LLM judge marked "after the model call only"
      And a deterministic evaluator is disabled, saying it does not run on the gateway

    @integration
    Scenario: The drawer offers an LLM judge after the model call alone
      Given the editor flag is on and an LLM judge that was picked
      Then "Before the model call" and "On each streamed chunk" cannot be picked for it
      And it is saved once "After the model call" is chosen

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
    Scenario: A guardrail that could not be turned on for its key can be tried again
      Given the drawer was opened from a virtual key and the key could not be saved
      When the guardrail was created
      Then the drawer stays open, says it is not on for the key, and turns that guardrail on

    @integration
    Scenario: A key that cannot be read again keeps the guardrails it has
      Given the drawer was opened from a virtual key whose refresh fails
      When a guardrail is created
      Then nothing is written to the key

    @integration
    Scenario: The drawer offers only exact checks on streamed chunks
      Given the editor flag is on, a decision judge, a code evaluator and an exact check
      Then "On each streamed chunk" can be picked only for an exact check that needs no sandbox
      And picking the judge after that choice says why and sends nothing

    @integration
    Scenario Outline: The drawer tells a missing label from one it could not read
      Given a label whose version read fails with "<code>"
      Then the drawer says "<text>"

      Examples:
        | code                        | text                                        |
        | evaluator_version_not_found | No version of the evaluator has this label. |
        | service_unavailable         | Couldn't read the version at this label.    |

    @integration
    Scenario: A saved variable the evaluator no longer has can be removed
      Given a guardrail that maps a variable its evaluator's version no longer has
      When the variable is removed and the guardrail saved
      Then the guardrail is saved without it

    @integration
    Scenario: The drawer sends only what was changed
      Given a guardrail whose label now points at an LLM judge
      When only its failure mode is changed in the drawer and saved
      Then the edit carries the failure mode alone, so its evaluator is not checked again

    @integration
    Scenario: A refused edit opens again on the guardrail as it is now
      Given a drawer whose save was refused with "gateway_guardrail_changed"
      When the drawer is closed, opened again and saved
      Then the edit names the other person's version and is not refused for it

    @integration
    Scenario: An edit of a guardrail made on a monitor names the version it was filled from
      Given a drawer opened on a guardrail made on a monitor that someone else has edited since
      When the drawer is saved
      Then the edit names the version the drawer was opened on

    @integration
    Scenario: The drawer stays open while it saves
      Given a guardrail that is being saved
      Then the drawer cannot be closed until the save ends

    @integration
    Scenario: A changed label is saved with the variables it was checked with
      Given a guardrail at "production"
      When the drawer moves it to the latest version
      Then the edit carries the evaluator, the label, the variables and the direction

    @integration
    Scenario: The drawer says when an evaluator reads nothing of the call
      Given an evaluator that has no variable the call can fill
      When a guardrail on it is saved
      Then the drawer says so and sends nothing

    @integration
    Scenario: Save waits for the version at the label
      Given a label whose version is still being read
      Then "Create" is disabled

    @integration
    Scenario: The list names a guardrail's evaluator, or the monitor of one made on a monitor
      Given one evaluator with a guardrail that names it and one made on its monitor
      Then the first shows the evaluator's name and the second the monitor's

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
