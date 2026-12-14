Feature: A caller's JSON schema is filled from a decision only when nothing is invented

  As a developer who points an SDK at a LangWatch judge model with a JSON schema
  I want my schema answered in exactly its shape, or sent to a model that can write it
  So that no value in the answer was made up and the verdict is the one the judge gave

  A decision backend returns a probability or a choice and no text. The rule fits a caller's
  schema to that answer when every required field can be derived from it, and names a reason
  when it cannot, which means the call goes to an LLM. Names are used for one thing only:
  deciding whether a number is the probability of yes. Nothing calls the rule yet; the chat
  endpoint that will is built apart. The corpus runs every schema on every backend kind with
  fake upstreams, which proves our mapping and our checking, not that a real model obeys a schema.

  @unit
  Scenario: One yes or no field is filled from the decision
    Given a schema whose only required field is a boolean
    When the decision says 0.94 and then 0.06
    Then the answer is that field true, then false
    And the question asked is a yes or no question

  @unit
  Scenario: One list of choices is filled with the choice the backend made
    Given a schema whose only required field is a list of strings
    When the decision names one of them
    Then the answer is that field set to that string, exactly as the caller wrote it
    And the question offers the caller's strings in the caller's order

  @unit
  Scenario: A pass and its score are filled from one probability
    Given a schema with a boolean named passed and a number named score between 0 and 1
    When the decision says 0.94
    Then passed is true and score is 0.94, unrounded

  @unit
  Scenario: A number whose meaning is not certain is sent to an LLM
    Given a schema with a boolean and a number named confidence, or a described score
    Or a score on another range, or a boolean that is not named passed
    Or any property with a description or examples, or a constant beside the score
    Or a verdict whose title is not its own name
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
  Scenario: A nullable field is not filled with null
    Given a schema whose verdict, or another required field, may be null
    When the rule reads it
    Then it is refused as nullable

  @unit
  Scenario: The caller's field name and description travel with the question
    Given a schema with a boolean named is_toxic described by the caller
    When the question is built
    Then it carries the caller's instructions, the field name and the descriptions verbatim

  @unit
  Scenario: An answer outside what was asked is never filled in
    Given a fitted schema
    When the backend gave no answer, an inconclusive one, a probability over 1 or a choice not offered
    Then nothing is written and the reason is named

  @unit
  Scenario: Odd property names are kept and cannot reach a prototype
    Given a schema with options and properties named constructor, toString, unicode or empty
    When the decision answers
    Then they are written as the caller spelled them
    And a property or option named __proto__ is refused as unsafe_name

  @unit
  Scenario: A hostile schema is refused and never throws
    Given anything that parses as JSON, however deep, wide or self-referring
    When the rule reads it
    Then it answers with a fit or a named refusal
    And a title or description that is not text, or a $defs that is not an object, is invalid_schema
    And a $schema or $id that is not text is invalid_schema

  @unit
  Scenario: A schema naming a draft the check cannot read is refused
    Given a schema whose $schema names a draft other than draft-07, 2019-09 or 2020-12
    When the rule reads it
    Then it is refused as unsupported_keyword
    And the supported drafts fit, with http or https and a trailing # tolerated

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

  @unit
  Scenario: Every backend kind's answer is valid JSON in the caller's schema with the same verdict
    Given each fixture and the fake upstream of every backend kind
    When the real channel asks and the answer is written out
    Then the text parses, validates against the caller's schema and equals the hand-written JSON
    And the verdict is the one the backend gave directly

  @unit
  Scenario: A refused schema never reaches a decision backend
    Given a schema the rule refuses
    When the runner handles it
    Then the fake decision upstreams saw no request

  @unit
  Scenario: A bad answer is caught and never passed on as valid
    Given fake upstreams that answer with broken JSON, the wrong type, a missing field, prose, a refusal or a cut-off
    When the answer is checked
    Then each ends in a named failure, and two controls prove the checks can fail

  @unit
  Scenario: Every real schema names its source, commit and licence
    Given the real schemas in the corpus
    When their records are read
    Then each names a public url, a full commit, a path and a licence
    And the number of sources and fixtures is pinned

  @unit
  Scenario: The live run sends nothing without its switch, keys, prices and cap
    Given a live run missing its switch, a valid cap, the route table, a price or a key
    When it is planned
    Then it refuses with one line and sends nothing

  @unit
  Scenario: The live run sends nothing when its worst case is over the cap
    Given a cap below the worst case of the whole run
    When it is planned
    Then it refuses before the first send and prints the figures

  @unit
  Scenario: The live run stops before a call that could pass the cap
    Given a run in progress whose spend plus the next call's worst case is over the cap
    When the next call comes up
    Then it is not sent and the run stops

  @unit
  Scenario: The live run refuses to start in CI
    Given the CI environment variable is set
    When a live run is planned
    Then it refuses and sends nothing
