@agent
Feature: An agent's setup inputs read as one input schema
  Every agent's inputs read as one JSON Schema object whose top-level properties are the
  inputs. Slice 1 of ADR-226 (protocol and storage): the SDK may send that schema on register
  and the platform stores it as sent; today's declarations read through the same shape, and
  nothing a run, a scenario or a page does changes. Slice 2 (the SDKs): the Python and
  TypeScript SDKs build that schema from the parameters declared in code and send it with its
  hash, beside the `parameters` they already send; the platform still reads only `parameters`.
  Slice 4, first part (the drawer): a connected agent's drawer lists the input schema it registered;
  runs still read `parameters`.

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

  # --- Slice 2: the SDKs send the schema declared in code ---

  @unit
  Scenario: The Python SDK registers the function's parameters as the input schema
    Given a function decorated with connect_agent whose keyword parameters carry type hints and defaults
    When its register frame is built
    Then "inputSchema" is one object schema with a property per run parameter, typed and defaulted as declared
    And "inputSchemaHash" is "sha256:" followed by the hash of the schema's canonical JSON
    And "parameters" is sent as before

  @unit
  Scenario: A pydantic model parameter sits once in the input schema's $defs
    Given a function with one parameter of a pydantic model and another holding a list of that model
    When its input schema is built
    Then "$defs" holds the model once, at the root
    And both properties refer to it with a "#/$defs/" pointer
    And a model the parameter's model nests is in "$defs" too

  @unit
  Scenario: A hook's keyword parameters join the input schema
    Given an agent whose setup hook declares a keyword parameter the agent function does not
    When its register frame is built
    Then that parameter is a property of "inputSchema"

  @unit
  Scenario: The TypeScript SDK registers a zod schema as the input schema
    Given connectAgent with parameters declared as a zod object holding a list of entity objects
    When its register frame is built
    Then "inputSchema" is the zod schema's JSON Schema, entities not flattened to text
    And "inputSchemaHash" is "sha256:" followed by the hash of the schema's canonical JSON
    And "parameters" is sent as before

  @unit
  Scenario: The input schema hash does not depend on key order
    Given two input schemas that differ only in the order of their keys
    When each is hashed
    Then the hashes are equal
    And a schema with one more property hashes differently

  @unit
  Scenario: An input schema register would refuse is left out with a warning
    Given an agent whose declared parameters make a schema that refers to itself, or one over 64 KiB
    When its register frame is built
    Then the frame carries "parameters" and no "inputSchema" or "inputSchemaHash"
    And one warning names the agent and why the schema was left out

  @unit
  Scenario: The SDK fills an entity's declared defaults before the agent's code runs
    Given a parameter declared as an entity whose schema gives a field a default
    When the agent's code is called with that entity without the field
    Then it receives the entity with the field's default filled in

  # --- Slice 4, first part: the drawer reads the schema the code registered ---

  @unit
  Scenario: A connected agent's registered input schema is what the agent view reads
    Given a connected agent registered with an input schema holding a "tier" with options and a list of "users" entities in "$defs"
    And a "tier" parameter declared beside it
    When its input schema is read
    Then it is the input schema as registered, "$defs" included
    And its run parameters are still read from its parameters

  @unit
  Scenario: A connected agent registered without an input schema reads its parameters as before
    Given a connected agent registered with parameters and no input schema
    When its input schema is read
    Then it is one object schema made from its parameters
