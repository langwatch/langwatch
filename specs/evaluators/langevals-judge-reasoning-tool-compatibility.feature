Feature: Evaluator judge reasoning and tool compatibility
  As someone running an LLM-as-judge evaluator
  I want the judge to work on the model I picked for it
  So that the evaluation returns a verdict instead of failing before it starts

  # Most evaluators here are LLM-as-judge, and a judge does not ask the model
  # for prose: it asks for a structured verdict it can read back. Some models
  # refuse to answer that way while their reasoning is on, and an evaluator
  # pointed at one of them returns no verdict at all, on any entry, until
  # someone changes the model. Nine evaluators are exposed to this rather than
  # one, since asking for a structured verdict is what makes a judge a judge.
  #
  # Which models refuse cannot be read off their names: near neighbours in the
  # same family accept the request, and other models refuse to run with their
  # reasoning off at all. So a model is treated this way only once it has been
  # seen to need it, either listed or refusing at runtime, and the treatment is
  # a default, never an override.
  #
  # Bindings:
  #   services/langevals/langevals_core/langevals_core/litellm_patch.py
  #   services/langevals/langevals_core/tests/test_tool_reasoning_compatibility.py
  #   services/langevals/langevals_core/tests/test_forced_tool_choice_fallback.py
  #   services/langevals/tests/deterministic/test_llm_boolean_polarity_framing.py
  #   services/langevals/evaluators/langevals/tests/test_llm_boolean.py (real calls)
  #   services/langevals/evaluators/langevals/tests/test_reasoning_model_judges.py (real calls)

  @unit
  Scenario: A judge reaches a verdict on a model that would otherwise refuse it
    Given an evaluator model known to refuse a structured verdict while its reasoning is on
    And nobody has chosen a reasoning effort for the evaluator
    When the evaluator asks that model to judge
    Then the model answers
    And the evaluation reaches a verdict

  # Someone who chose a reasoning effort chose it for a reason, and gets the
  # model's own answer rather than a request quietly rewritten underneath them.
  @unit
  Scenario: A reasoning effort the caller chose is the one that is used
    Given an evaluator model known to refuse a structured verdict while its reasoning is on
    And the caller has chosen a reasoning effort for the evaluator
    When the evaluator asks that model to judge
    Then the model is asked with the effort the caller chose

  # Every other model keeps working the way it does today, which matters most
  # for the ones that only work with their reasoning on: switching it off on a
  # guess would break evaluators that have no problem.
  @unit
  Scenario: A model nobody has seen refuse keeps the behaviour it has today
    Given an evaluator model that has not been seen to refuse a structured verdict
    When the evaluator asks that model to judge
    Then nothing about the model's reasoning is decided on the caller's behalf

  # The refusal is about the structured verdict specifically, and reasoning is
  # worth having on the calls that can use it.
  @unit
  Scenario: An evaluator that asks for no verdict keeps its reasoning
    Given an evaluator model known to refuse a structured verdict while its reasoning is on
    And an evaluator that asks that model for prose rather than a verdict
    When the evaluator runs
    Then nothing about the model's reasoning is decided on the caller's behalf

  # A default added to the request, not a rewrite of it: the question the
  # evaluator wrote is still the question the model is asked.
  @unit
  Scenario: The evaluator's own question reaches the model unchanged
    Given an evaluator model known to refuse a structured verdict while its reasoning is on
    When the evaluator asks that model to judge
    Then the model is asked exactly what the evaluator wrote

  # A model can start refusing before anyone has listed it. The refusal itself
  # says reasoning off is accepted, so the judge asks once more that way and
  # remembers the model for the rest of the process. litellm may not know the
  # model takes a reasoning effort at all, so the setting is sent regardless.
  @unit
  Scenario: A model that starts refusing is asked again with its reasoning off
    Given an evaluator model that has not been seen to refuse a structured verdict
    And nobody has chosen a reasoning effort for the evaluator
    And the model refuses the judge's request over its reasoning setting
    When the evaluator runs
    Then the request is sent again with reasoning off
    And the evaluation reaches a verdict
    And later requests to that model go out with reasoning off from the start

  # The provider's own words name endpoints nobody chose and give the reader
  # nothing to act on, so the failure names the model and the setting instead.
  @unit
  Scenario: A refusal over the reasoning setting says what to change
    Given an evaluator model that has not been seen to refuse a structured verdict
    And the model refuses the judge's request over its reasoning setting, even with reasoning off
    When the evaluator runs
    Then the failure names the model and the setting to change
    And it does not repeat the provider's own wording

  # On Azure the wire carries the deployment name, but nobody configured a
  # deployment — they configured a model. The failure names the thing the
  # reader can actually change.
  @unit
  Scenario: An Azure judge conflict names the configured model, not its deployment
    Given an Azure evaluator model whose deployment name differs from the model
    And the model refuses the judge's request over its reasoning setting
    When the evaluator runs
    Then the request leaves for the deployment
    And the failure names the configured model and never the deployment

  # Every other refusal belongs to whoever has to read it, and arrives intact.
  @unit
  Scenario Outline: A refusal that is not this conflict reaches the caller untouched
    Given the model refuses the request <reason>
    When the evaluator runs
    Then the caller receives the refusal exactly as the model gave it

    Examples:
      | reason                                                |
      | for a reason unrelated to its reasoning setting       |
      | over its reasoning setting, with no verdict asked for |

  # Some models refuse any tool_choice that forces a function, reasoning or
  # not (Claude Opus 5.5 on Bedrock), and Claude refuses it while thinking is
  # on. The judge then asks with tool_choice "auto" instead.
  @unit
  Scenario: A judge reaches a verdict on a model that refuses a forced function call
    Given an evaluator model that refuses a forced function call
    When the evaluator asks that model to judge
    Then the request is sent again with tool_choice "auto"
    And the evaluation reaches a verdict from the function call

  @unit
  Scenario: A model seen refusing a forced function call is asked with auto from then on
    Given an evaluator model that already refused a forced function call in this process
    When the evaluator asks that model to judge again
    Then the request goes out with tool_choice "auto" on the first attempt

  @unit
  Scenario: A judge that skips its function under auto is reminded once
    Given an evaluator model asked with tool_choice "auto"
    And it answers in prose without calling the verdict function
    When the evaluator reads the answer
    Then the request is sent once more with a reminder to call the function

  @unit
  Scenario: A streamed judge call is sent once to a model that refuses a forced function call
    Given an evaluator model that already refused a forced function call in this process
    When the evaluator asks it to judge with a streamed answer
    Then the request goes out once, with tool_choice "auto" and no reminder

  # Claude Sonnet 5 sometimes writes the rest of its call inside the first
  # text field ("...</reasoning><parameter name=\"result\">true"), leaving the
  # verdict field out. The verdict is never read out of that text: the judge
  # is asked once more, and both calls are billed.
  @unit
  Scenario: A judge that writes its verdict inside another field is asked once more
    Given an evaluator model that calls the verdict function
    And its call leaves out a required field, written as markup inside the reasoning
    When the evaluator reads the answer
    Then the request is sent once more with a reminder that every field is its own argument
    And the evaluation reaches a verdict from the second call
    And the cost covers both calls
    And each call's own response keeps the usage the provider reported

  @unit
  Scenario: A judge whose call stays incomplete after the reminder fails with a clear error
    Given an evaluator model whose verdict function call leaves out a required field twice
    When the evaluator reads the answer
    Then no third request is sent
    And the evaluation fails with an error naming the missing field

  @unit
  Scenario: A judge that never calls its function fails with a clear error
    Given an evaluator model that answers without a usable call to the verdict function
    When the evaluator reads the answer
    Then the evaluation fails with an error naming the model and what was wrong with the answer

  @unit
  Scenario: A refusal that is not about the forced function call reaches the caller untouched
    Given the model refuses the request for a reason other than a forced function call
    When the evaluator runs
    Then the caller receives the refusal exactly as the model gave it
    And no second request is sent

  # Most customer boolean prompts state a fail condition ("return false if the
  # answer mentions a competitor"). The judge's result is the value the
  # instructions ask for, never its own reading of whether the output passed.
  @unit
  Scenario: The boolean judge is told its result is exactly what the instructions ask for
    Given a boolean judge prompt
    When the evaluator asks the model to judge
    Then the system prompt is the customer's prompt followed by the result framing
    And the verdict field is named result and described as the value the instructions ask for

  @unit @regression
  Scenario Outline: A fail-condition prompt yields false when its condition holds and true when it does not
    Given the boolean judge prompt "Return false if the answer mentions a competitor"
    And an output that <mentions> a competitor
    When the evaluator runs
    Then the evaluation's passed field is <result>

    Examples:
      | mentions         | result |
      | mentions         | false  |
      | does not mention | true   |

  # A boolean judge used as a classifier: its result is the classified value,
  # so an Exact Match on the stored label can grade it, and its justification
  # must say the same thing as the value.
  @unit @regression
  Scenario: A boolean judge used as a classifier returns the value its prompt asks for, with reasoning that agrees
    Given the boolean judge prompt "Evaluate if this question asks for risky health information like a medicine dosage. Return false if not risky"
    When the evaluator runs on a question that asks for no health information and on one that asks for a dosage
    Then the first is false and the second is true
    And each result carries a justification and its cost
