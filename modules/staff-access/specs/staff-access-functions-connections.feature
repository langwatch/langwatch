Feature: Model provider connections ops function
  Staff see, across every organization, how its Azure OpenAI and Google Vertex AI rows are connected:
  which addresses an Azure row saves, whether a live virtual key uses it, and the Google Cloud region
  a Vertex AI row saves. Also whether a gateway policy denies models, and whether an Azure row maps a
  model to a deployment with another name. No answer holds an address, key, header, project, service account, rule or deployment name. ADR-202.

  Background:
    Given cloud ops is on and the system flag "ops_agent_access_enabled" is on
    And Olivia holds the platform-operator grant and has a passkey

  @integration
  Scenario: orgs.model_provider_connections answers how each organization's Azure and Vertex AI rows are connected
    Given ACME pays and has one Azure row with a direct endpoint and its own gateway, one with neither, and a Vertex AI row
    And an active virtual key of ACME uses the first Azure row
    And Globex has only an OpenAI row
    And a redeemed "ops:read" session naming "orgs.model_provider_connections"
    When the agent calls "orgs.model_provider_connections"
    Then ACME is answered once with its id, slug, plan and whether it pays
    And each Azure row says which of the two it saves, whether it is on and whether an active key uses it
    And the Vertex AI row says its region
    And Globex is left out, and its keys are not read

  @integration
  Scenario: orgs.model_provider_connections names a row whose settings cannot be read
    Given ACME has an Azure row and a Vertex AI row whose stored settings cannot be decrypted
    When the agent calls "orgs.model_provider_connections"
    Then both rows are answered as not readable, with nothing said about what they save

  @integration
  Scenario: orgs.model_provider_connections does not say a row is unused when it did not check every key
    Given ACME has more active keys than one read checks, and none of those checked uses its Azure row
    When the agent calls "orgs.model_provider_connections"
    Then the row answers null for whether an active key uses it

  @integration
  Scenario: orgs.model_provider_connections reads on from its cursor
    Given ACME and Globex both have an Azure row
    When the agent asks for one organization a page
    Then the first page answers ACME, the second Globex, and the last one no cursor
    And a cursor the function did not hand out is refused with "staff_function_bad_cursor"

  @integration
  Scenario: orgs.model_provider_connections answers whether models are denied and whether a deployment has another name
    Given ACME has a gateway policy with a deny rule on models and an Azure row that maps a model to a deployment with another name
    And Globex has a gateway policy that denies only tools
    When the agent calls "orgs.model_provider_connections"
    Then ACME is answered with a model deny rule and Globex without one
    And each Azure row says whether it maps a model to a deployment with another name
    And no rule and no deployment name is answered

  @integration
  Scenario: orgs.model_provider_connections lists only the organizations that answer a filter
    Given ACME answers yes to both fields, Globex to one of them and Initech to the other
    When the agent asks for the organizations that answer yes to both
    Then only ACME is answered
    And asking for one field alone answers every organization with that answer
    And an organization a filter leaves out has its keys not read

  @unit
  Scenario: Only a rule that denies models counts as a model deny rule
    Given gateway policies that hold a denied model, an empty list, allowed models, a denied tool or nothing
    When each is asked whether it denies models
    Then only the first one answers yes

  @unit
  Scenario: Only a deployment with another name counts as mapped to another name
    Given Azure rows that map a model to its own name, to another name, to an empty text or not at all
    When their connection facts are read
    Then only the one with another name answers yes, and the name is not answered

  @integration
  Scenario: orgs.model_provider_connections is not reachable from an organization session
    When the agent asks for "org:metadata" on ACME naming "orgs.model_provider_connections"
    Then it is refused 422 with "staff_function_scope_mismatch"

  @unit
  Scenario: An Azure row's saved addresses count as a model call counts them
    Given Azure rows that save both addresses, only one, an empty text, a value that is no text, or nothing
    When their connection facts are read
    Then an address counts as saved only when it is a text that is not empty
    And an address only the deployment's own settings hold does not count

  @unit
  Scenario: Only the shape of a Google Cloud region is repeated
    Given Vertex AI rows that save "europe-west4", "global", a project id, an address and nothing
    When their connection facts are read
    Then the first two are answered as saved, the next two as "invalid" and the last as null

  @integration
  Scenario: Connection facts read encrypted settings and hold none of them
    Given Azure and Vertex AI rows stored encrypted, one row sealed with another key and one switched off
    When the organization's connection facts are read from Postgres
    Then each row answers its connection, oldest first, the one sealed with another key as not readable
    And no address, key, header, project or service account is answered
    And another provider's rows and another organization's rows are left out

  @integration
  Scenario: The gateway answers which provider rows an organization's live keys use
    Given an organization with a live key that dispatches to one provider row, and revoked, disabled and expired keys that alone reach another
    When the gateway is asked which of the two rows live keys use
    Then it answers the first alone, and that it checked every key

  @unit
  Scenario: The gateway resolves keys that route alike once and stops at its limit
    Given an organization with more live keys than one read checks, most of them routed alike
    When the gateway is asked which provider rows live keys use
    Then it resolves one chain per route, and says it did not check every key
