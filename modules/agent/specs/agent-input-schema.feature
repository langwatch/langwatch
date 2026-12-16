@agent
Feature: An agent's setup inputs read as one input schema
  Every agent's inputs read as one JSON Schema object whose top-level properties are the
  inputs. Slice 1 of ADR-226 (protocol and storage): the SDK may send that schema on register
  and the platform stores it as sent; today's declarations read through the same shape, and
  nothing a run, a scenario or a page does changes.

  Background: how today's declarations map.
    A run parameter is a property with its type, description, default and options (as "enum");
    a required one is listed in "required". An untyped parameter, which takes any JSON value,
    is a property with no type. A connector's stored fixture types are not read (decision
    2026-12-10, drop scenario fixtures).

  @unit
  Scenario: A connected agent's registered parameters read as one input schema
    Given a connected agent registered with a required "region" text parameter and a "tier" with options
    When its input schema is read
    Then it is one object schema with "region" and "tier" as properties
    And "region" is listed as required
    And "tier" lists its options as "enum"

  @unit
  Scenario: A Scenario Connector's run parameters read as one input schema, its stored fixture types left out
    Given a connector stored with a fixture type "users" and a run parameter "world"
    When its input schema is read
    Then "world" is its only property
    And the schema has no "$defs"

  @unit
  Scenario: An authored agent's run parameters read as one input schema
    Given an HTTP agent whose config declares a run parameter "world"
    When its input schema is read
    Then "world" is its only property

  @unit
  Scenario: A voice agent declares no inputs
    Given a voice agent
    When its input schema is read
    Then it is an object schema with no properties

  @unit
  Scenario: Declarations read back unchanged through the input schema
    Given typed and untyped run parameters as an agent declares them today
    When they are mapped into an input schema and read back
    Then the parameters are the same as declared

  @unit
  Scenario: Register stores the input schema and its hash as the SDK sent them
    Given a register frame whose agent carries an input schema with "$defs" and its hash
    When the instance registers
    Then the connected agent's config holds that input schema and hash unchanged

  @unit
  Scenario: An SDK that sends no input schema registers as before
    Given a register frame whose agent carries no input schema
    When the instance registers
    Then the connected agent's config holds no input schema and its parameters as before

  @unit
  Scenario: Register refuses an input schema over 64 KiB
    Given a register frame whose agent's input schema serializes to more than 64 KiB
    When the instance registers
    Then it is refused as "parameters_invalid"
    And no agent row is written

  @unit
  Scenario: Register refuses an input schema nested more than 64 levels deep
    Given an input schema that nests more than 64 levels deep
    When it is checked for register
    Then it is refused as "parameters_invalid", before it is serialized

  @unit
  Scenario: Register refuses an input schema that refers to itself
    Given an input schema whose "$defs" entity refers back to itself, directly or through another
    When it is checked for register
    Then it is refused, naming where the cycle closes

  @unit
  Scenario: Register accepts shared definitions and a default shaped like a link
    Given an input schema where two properties refer to the same "$defs" definition
    And a default holds an object with a "$ref" key, {"$ref": "users[0]"}
    When it is checked for register
    Then it is accepted

  @unit
  Scenario: A registered object, list or model parameter declares an untyped parameter
    Given a connected agent registered with "customers" as an array of a "$defs" model, "project" as an object and "order" as a bare "$ref"
    When its declared parameters are read
    Then each is declared with no type, so a run may give it any JSON value
    And no note says it is presented as text

  @unit @integration
  Scenario: A registered object or list default reaches the agent drawer
    Given a connected agent registered with an object "order" and a list "tags", each with a default
    When its declared parameters are read
    Then each keeps its default, and a required one with a default is not required
    And a default the value limits refuse is dropped with a note
    And the agent drawer shows "order" as an object and "tags" as a list, each default as mono JSON
