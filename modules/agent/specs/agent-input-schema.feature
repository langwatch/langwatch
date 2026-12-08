@agent
Feature: An agent's setup inputs read as one input schema
  Every agent's inputs read as one JSON Schema object whose top-level properties are the
  inputs. Slice 1 of ADR-226 (protocol and storage): the SDK may send that schema on register
  and the platform stores it as sent; today's declarations read through the same shape, and
  nothing a run, a scenario or a page does changes.

  Background: how today's declarations map.
    A scalar run parameter is a property with its type, description, default and options
    (as "enum"); a required one is listed in "required". A connector's fixture type is an
    entity schema in "$defs", named after the type, which its property refers to with "$ref":
    directly for a single entity, as "items" of an array for a list. The type's description
    sits on the property. Fixture types come first, in the order declared.

  @unit
  Scenario: A connected agent's registered parameters read as one input schema
    Given a connected agent registered with a required "region" text parameter and a "tier" with options
    When its input schema is read
    Then it is one object schema with "region" and "tier" as properties
    And "region" is listed as required
    And "tier" lists its options as "enum"

  @unit
  Scenario: A Scenario Connector's fixture types and run parameters read as one input schema
    Given a connector declaring a list fixture type "users", a single fixture type "account" and a run parameter "world"
    When its input schema is read
    Then "users" is an array whose items refer to the "users" entity in "$defs"
    And "account" refers to the "account" entity in "$defs"
    And "world" is a scalar property after them
    And each fixture type's schema sits in "$defs" as stored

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
    Given run parameters and fixture types as an agent declares them today
    When they are mapped into an input schema and read back
    Then the parameters and fixture types are the same as declared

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
  Scenario: Register accepts shared entities and value links
    Given an input schema where two properties refer to the same "$defs" entity
    And a default holds a value link {"$ref": "users[0]"}
    When it is checked for register
    Then it is accepted
