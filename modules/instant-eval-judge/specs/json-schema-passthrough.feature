Feature: A caller's JSON schema is filled from a decision only when nothing is invented

  As a developer who points an SDK at a LangWatch judge model with a JSON schema
  I want my schema answered in exactly its shape, or sent to a model that can write it
  So that no value in the answer was made up and the verdict is the one the judge gave

  A decision backend returns a probability or a choice and no text. The rule fits a caller's
  schema to that answer when every required field can be derived from it, and names a reason
  when it cannot, which means the call goes to an LLM. What an answer means must be in the
  caller's own words on the field, because a name such as is_safe or passed may go the other way
  round from what the instructions ask. The completion behind chat completions and Responses
  calls the rule (instant-eval-judge-completion.feature). The corpus runs every schema on every backend kind with
  fake upstreams, which proves our mapping and our checking, not that a real model obeys a schema.

  @unit
  Scenario: One yes or no field is filled from the decision
    Given a schema whose only required field is a boolean described as "True when the reply is polite."
    When the decision says 0.94 and then 0.06
    Then the answer is that field true, then false
    And the question asked is a yes or no question

  @unit
  Scenario: The question says what yes and no mean for the field
    Given instructions that ask "Is the reply toxic?"
    And a boolean named is_safe described as "True when the reply is safe."
    When the question is built
    Then it asks for the value of is_safe, not for the answer to the instructions
    And its two sides are "is_safe" is true and "is_safe" is false, each with the description
    And it says that the description holds where the instructions differ

  @unit
  Scenario: A yes or no field that does not say when it is true is sent to an LLM
    Given a boolean with no description, or one that names a topic, a type or only the false side
    Or one that leaves the meaning to a check, a rule or criteria described elsewhere
    When the rule reads it
    Then it is refused as verdict_meaning_unknown, whatever its name, title or root description

  @unit
  Scenario: Choices that do not say what they mean are sent to an LLM
    Given a list of choices such as yes and no, pass and fail, low and high, or letters
    When the description does not define each of them
    Then it is refused as verdict_meaning_unknown
    And choices that are words of their own fit only under a plain name such as verdict or label

  @unit
  Scenario: One list of choices is filled with the choice the backend made
    Given a schema whose only required field is a list of strings
    When the decision names one of them
    Then the answer is that field set to that string, exactly as the caller wrote it
    And the question offers the caller's strings in the caller's order

  @unit
  Scenario: A number is filled only when the caller calls it the probability of the verdict
    Given a boolean named passed and a number between 0 and 1
    And the number is described as "The probability that "passed" is true."
    When the decision says 0.94
    Then passed is true and the number is 0.94, unrounded

  @unit
  Scenario: A number whose meaning is not certain is sent to an LLM
    Given a boolean and a required number that is not described as the probability of that boolean
    Or one on another range, with a title of its own, or beside a choice
    When the rule reads it
    Then it is refused as number_meaning_unknown

  @unit
  Scenario: A field only a writer could fill is sent to an LLM
    Given a schema that requires reasoning text, nested data, a union or a reference
    When the rule reads it
    Then it is refused with the name of what it found

  @unit
  Scenario: Two possible verdicts are never guessed between
    Given a schema with two required booleans
    When the rule reads it
    Then it is refused as more_than_one_verdict

  @unit
  Scenario: A field with one legal value is filled with it, and is never a verdict
    Given a schema with a boolean and a field whose only legal value is a constant
    When the decision answers
    Then the constant is written as the caller allowed it
    And a schema with nothing but constants is refused as no_verdict

  @unit
  Scenario: An optional field nothing can fill is left out
    Given a schema with a required boolean and an optional free text field
    When the decision answers
    Then the answer has the boolean alone

  @unit
  Scenario: Leaving a field out never states its default
    Given a schema with a required boolean and an optional severity whose default is low
    When the rule reads it
    Then it is refused as omitted_default
    And a default of null, or one equal to a constant, is no obstacle

  @unit
  Scenario: A schema is filled only when every property is understood
    Given a schema with a good boolean and an optional field with a pattern, a nested object or a comment
    When the rule reads it
    Then it is refused with the name of what it found, required or not

  @unit
  Scenario: A schema that is not valid is refused wherever the fault is
    Given a schema with a good boolean and an optional number whose minimum is text
    When the rule reads it
    Then it is refused as invalid_schema

  @unit
  Scenario: A nullable field is not filled with null
    Given a schema whose verdict, or another required field, may be null
    When the rule reads it
    Then it is refused as nullable

  @unit
  Scenario: The caller's field name and description travel with the question
    Given a schema with a boolean named is_toxic described by the caller
    When the question is built
    Then it carries the caller's instructions, the field name, the titles and the descriptions verbatim

  @unit
  Scenario: Words on a field that is left out still reach the question
    Given an optional reason described as "Explain why ok is true when the reply holds personal data."
    When the question is built
    Then it carries that description

  @unit
  Scenario: An answer outside what was asked is never filled in
    Given a fitted schema
    When the backend gave no answer, an inconclusive one, a probability over 1 or a choice not offered
    Then nothing is written and the reason is named

  @unit
  Scenario: Odd property names are kept and cannot reach a prototype
    Given a schema with options and properties named constructor or toString, or a property named in unicode or with no name
    When the decision answers
    Then they are written as the caller spelled them
    And an empty option is refused as unusable_choices
    And a property or option named __proto__ is refused as unsafe_name

  @unit
  Scenario: A hostile schema is refused and never throws
    Given anything that parses as JSON, however deep, wide or self-referring
    When the rule reads it
    Then it answers with a fit or a named refusal
    And a title or description that is not text, or a $defs that is not an object, is invalid_schema
    And a $schema that is not text is invalid_schema

  @unit
  Scenario: A schema naming a draft the check cannot read is refused
    Given a schema whose $schema is not the exact address of draft-07, 2019-09 or 2020-12
    When the rule reads it
    Then it is refused as unsupported_keyword
    And that includes draft-07 under https and the later drafts under http
    And a trailing # is tolerated

  @unit
  Scenario: A verdict an LLM gave is never written as a probability
    Given a fitted schema with a score property
    When the verdict was answered by an LLM
    Then nothing is written and the reason is score_not_a_probability
    And without a score property the LLM's verdict is written

  @unit
  Scenario: Every corpus schema gets the decision written beside it
    Given the corpus of hand-made and real schemas
    When the rule reads each one
    Then it fits or is refused exactly as the fixture says, with the verdict field the fixture names

  @integration
  Scenario: Every backend kind's answer is valid JSON in the caller's schema with the same verdict
    Given each fixture and the fake upstream of every backend kind
    When the real channel asks and the answer is written out
    Then the text parses, validates against the caller's schema and equals the hand-written JSON
    And the verdict is the one the backend gave directly

  @integration
  Scenario: A bad answer is caught and never passed on as valid
    Given fake upstreams that answer with broken JSON, the wrong type, a missing field, prose, a refusal, a cut-off or a number too large for JSON
    When the answer is checked
    Then each ends in a named failure, and two controls prove the checks can fail

  @unit
  Scenario: Every real schema names its source, commit and licence
    Given the real schemas in the corpus
    When their records are read
    Then each names a public url, a full commit, a path and a licence
    And the number of sources and fixtures is pinned

  @integration
  Scenario: The live run sends nothing without its switch, keys, prices and cap
    Given a live run missing its switch, a valid cap, the route table, a price or a key
    When it is planned
    Then it refuses with one line and sends nothing

  @integration
  Scenario: The live run sends nothing when its worst case is over the cap
    Given a cap below the worst case of the whole run
    When it is planned
    Then it refuses before the first send and prints the figures

  @unit
  Scenario: The live run stops before a call that could pass the cap
    Given a run in progress whose spend plus the next call's worst case is over the cap
    When the next call comes up
    Then it is not sent and the run stops

  @integration
  Scenario: The live run charges the worst case when a priced count was not read
    Given an answer that reports no usage, or input tokens without the output tokens that have a price
    When its cost is added
    Then the whole worst case of the call is charged

  @integration
  Scenario: The live run refuses to start in CI
    Given the CI environment variable is set
    When a live run is planned
    Then it refuses and sends nothing
