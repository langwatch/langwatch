Feature: Scenario run parameters
  As a subject-matter expert who owns a scenario
  I want to name the values a run depends on and give each one a default
  So that the same scenario can be re-run against another account, tenant or
  region without rewriting it, and whoever starts the run can see and change
  those values in one place.

  Background: how a value is resolved.
    A scenario declares its parameters by name. Each declaration carries an
    optional description and an optional default value. Whoever starts a run
    may supply a value for any declared name. A supplied value wins over the
    declared default, and a name with neither a supplied value nor a default is
    missing. The resolved values are handed to the target under test, and the
    scenario's own situation and criteria can read them as "params.NAME".

  # --- Declaring and resolving ---

  @integration
  Scenario: Parameter definitions are persisted on a scenario
    Given a scenario declaring "account_tier" with the description "Which plan the customer is on" and the default "gold"
    When the scenario is saved and read back
    Then the declaration is still there with its description and its default

  @integration
  Scenario: The parameters editor opens ready to declare the first parameter
    Given a scenario that declares no parameters
    When its parameters editor opens
    Then an empty row is ready with its name, description and default value fields
    And the name field hints an example name
    And closing the editor without typing leaves the scenario declaring none

  @unit
  Scenario: A run-time value overrides the scenario's default value
    Given a scenario declaring "account_tier" with the default "gold"
    When the run supplies "account_tier" as "platinum"
    Then the run resolves "account_tier" to "platinum"

  @unit
  Scenario: A parameter with no run-time value falls back to its default
    Given a scenario declaring "region" with the default "eu-central"
    When the run supplies no value for "region"
    Then the run resolves "region" to "eu-central"

  @integration
  Scenario: A run-time key no scenario in the run declares is rejected with scenario_parameter_unknown
    Given a run covering scenarios that between them declare only "region" and "account_tier"
    When the run is started with a value for "regoin"
    Then the run is rejected with "scenario_parameter_unknown"
    And the rejection names "regoin" and the names the run does declare

  # --- Limits at save time and at run time ---

  @unit
  Scenario: A parameter name outside the identifier grammar is rejected at save time
    Given a scenario declaring a parameter named "account tier"
    When the scenario is saved
    Then the save is rejected before the scenario is stored

  @unit
  Scenario: More than twenty definitions on one scenario are rejected at save time
    Given a scenario declaring twenty-one parameters
    When the scenario is saved
    Then the save is rejected before the scenario is stored

  @unit
  Scenario: A run-time payload over the size limits is rejected before scheduling
    Given a run supplying values for more than fifty names
    When the run is requested
    Then the request is rejected before any job is scheduled
    And a payload whose values together exceed 64 KiB (65,536 bytes) is rejected the same way

  # --- Rendering the scenario's own text ---

  @integration
  Scenario: Situation and criteria render params references before the simulated user and judge see them
    Given a scenario whose situation and criteria read "params.account_tier"
    And the run resolves "account_tier" to "platinum"
    When the scenario runs
    Then the simulated user is briefed with "platinum" in place of the reference
    And the judge scores against criteria that read "platinum" too

  @unit
  Scenario: A scenario without parameters renders byte-identical to its stored text
    Given a scenario that declares no parameters and a run that supplies none
    And its situation contains the characters "{{" and "{%"
    When the run prepares the situation and criteria
    Then the text handed on is byte-identical to what was stored

  @unit
  Scenario: A params reference with no resolved value fails the run request with scenario_parameter_missing
    Given a scenario whose situation reads "params.account_tier"
    And neither a supplied value nor a default for "account_tier"
    When the run prepares the situation
    Then preparation fails with "scenario_parameter_missing"
    And the failure names "account_tier" and the field it was read from

  @unit
  Scenario: A hostile template is stopped by the render limits
    Given a scenario whose situation is written to loop without end
    When the run prepares the situation
    Then preparation fails with "scenario_parameter_template_invalid"
    And the failure names the field that could not be rendered

  # --- Declaring a parameter inline in the situation (ADR-180) ---
  #
  # "{ key: value }" with single braces in the situation declares the run
  # parameter "key" with the default "value". It is read before Liquid, which
  # never sees it, and is replaced by the value the run resolves for "key".
  # A "{" that is not such a declaration stays as text.

  @unit
  Scenario: An inline declaration in the situation declares a parameter with its default
    Given a scenario whose situation reads "The customer is { tone: frustrated } about a late order"
    And the scenario declares no parameters of its own
    When the run supplies no value for "tone"
    Then the run resolves "tone" to "frustrated"
    And the simulated user is briefed with "The customer is frustrated about a late order"

  @unit
  Scenario: Several inline declarations, a value with spaces among them
    Given a scenario whose situation reads "A { tier: gold plan } customer in { region: eu-central }"
    When the run prepares the situation
    Then the run resolves "tier" to "gold plan" and "region" to "eu-central"
    And the situation handed on reads "A gold plan customer in eu-central"

  @unit
  Scenario: A run-time value wins over an inline default
    Given a scenario whose situation reads "The customer is { tone: frustrated }"
    When the run supplies "tone" as "calm"
    Then the run is not refused as naming an unknown parameter
    And the situation handed on reads "The customer is calm"

  @unit
  Scenario: A brace that is not an inline declaration stays as text
    Given a scenario whose situation holds "{}", "{ no colon }", "{ key: }" and the JSON '{"order_id": "123"}'
    When the run prepares the situation
    Then no parameter is declared from them
    And each of them is handed on as it was written

  @unit
  Scenario: Inline declarations and params references work in one situation
    Given a scenario declaring "region" with the default "eu-central"
    And its situation reads "A { tone: frustrated } customer in {{ params.region }}"
    When the run prepares the situation
    Then the text Liquid renders no longer holds the inline declaration
    And the situation handed on reads "A frustrated customer in eu-central"

  @unit
  Scenario: The same name declared inline twice keeps the first default
    Given a scenario whose situation reads "{ tone: calm } at first, still { tone: angry } later"
    When the run supplies no value for "tone"
    Then the run resolves "tone" to "calm"
    And both places in the situation read "calm"

  @unit
  Scenario: A name the scenario already declares keeps its stored declaration
    Given a scenario declaring "tone" with the default "calm"
    And its situation reads "The customer is { tone: angry }"
    When the run supplies no value for "tone"
    Then the run resolves "tone" to "calm"

  @unit
  Scenario: A stored parameter with no default does not take the inline default
    Given a scenario declaring "tone" with no default
    And its situation reads "The customer is { tone: angry }"
    When the run supplies no value for "tone"
    Then the run is refused with "scenario_parameter_missing"
    And the refusal names "tone" and the situation
    But a run that supplies "tone" as "calm" reads "The customer is calm"

  @unit
  Scenario: Inline declarations past the scenario's parameter limit are not declared
    Given a scenario declaring nineteen parameters
    And its situation reads "A { tone: calm } customer in { region: eu-central }"
    When the parameters the scenario declares are read
    Then "tone" is declared and "region" is not
    And a run with no value for "region" is refused with "scenario_parameter_missing" naming "region"

  @unit
  Scenario: An inline declaration naming a secret parameter is refused
    Given a scenario declaring the secret parameter "api_token"
    And its situation reads "Use { api_token: abc123 } to sign in"
    When the run is started with a value for "api_token"
    Then the run is refused with "scenario_secret_parameter_in_text"

  @unit
  Scenario: A declaration inside double braces is left to Liquid
    Given a scenario whose situation reads "The customer is {{ tone: calm }}"
    When the situation is read for inline declarations
    Then no parameter "tone" is declared
    And the text is left as written for Liquid

  @unit
  Scenario: The run dialog lists an inline-declared parameter with its default
    Given a scenario in the run whose situation reads "The customer is { tone: frustrated }"
    When the run dialog lists the parameters the run can carry
    Then "tone" is listed as declared by the scenario with the default "frustrated"
    And a value typed for "tone" is not flagged as undeclared

  # --- Inline declarations in the scenario editor ---
  #
  # The editor reads the situation with the same reader the run uses, so what
  # it marks and lists is what a run declares. A conflict is shown, never
  # resolved silently, and a secret's value is never shown.

  @unit
  Scenario: The editor marks exactly what a run declares
    Given a situation reading 'A { plan: free } user, {{ tone: calm }}, {"id": 1}, {} in { region: eu-central }'
    When it is read for inline declarations
    Then "{ plan: free }" and "{ region: eu-central }" are placed in the text
    And nothing else is

  @unit
  Scenario: A name declared inline twice with another default is flagged
    Given a situation reading "{ plan: free } now, { plan: pro } later, { plan: free } again"
    When it is read for inline declarations
    Then the second declaration is flagged as a duplicate whose first default "free" is used
    And the third, repeating the first default, is not flagged

  @unit
  Scenario: An inline name a stored parameter has is flagged as overridden
    Given a scenario declaring "plan" with the default "pro"
    And its situation reads "A { plan: free } customer"
    When it is read for inline declarations
    Then the declaration is flagged as overridden by the stored default "pro"

  @unit
  Scenario: An inline name a stored secret has is flagged as refused
    Given a scenario declaring the secret parameter "api_token"
    And its situation reads "Use { api_token: abc } or { api_token: def }"
    When it is read for inline declarations
    Then both declarations are flagged as a secret

  @unit
  Scenario: An inline name past the scenario's parameter limit is flagged as refused
    Given a scenario declaring nineteen parameters
    And its situation reads "A { tone: calm } customer in { region: eu-central }"
    When it is read for inline declarations
    Then "tone" is declared
    And "region" is flagged as over the limit

  @integration
  Scenario: The editor highlights the inline declarations in the situation
    Given the scenario editor is open
    When the situation reads 'A { plan: free } customer in { region: eu-central } says {{ tone: calm }} and {"id": 1}'
    Then "{ plan: free }" and "{ region: eu-central }" are highlighted
    And "{{ tone: calm }}" and the JSON are not

  @integration
  Scenario: The editor lists the inline parameters live with their defaults
    Given the scenario editor is open on a scenario that declares no parameters
    When the situation reads "A { plan: free } customer in { region: eu-central }"
    Then the parameters section is open without being asked for
    And it lists "plan" with "free" and "region" with "eu-central", each marked as from the situation
    And neither can be edited there

  @integration
  Scenario: The editor shows a stored parameter winning over an inline one
    Given the scenario editor is open on a scenario declaring "plan" with the default "pro"
    When the situation reads "A { plan: free } customer"
    Then the parameters line still reads "plan=pro"
    And "plan" from the situation is listed as overridden by the stored parameter with "pro"

  @integration
  Scenario: The editor warns that a stored parameter with no default ignores the inline default
    Given the scenario editor is open on a scenario declaring "plan" with no default
    When the situation reads "A { plan: free } customer"
    Then the parameters line still reads "plan="
    And "plan" from the situation is listed as overridden, saying "free" is not used and a run must give a value

  @integration
  Scenario: The editor shows an inline declaration past the parameter limit as refused
    Given the scenario editor is open on a scenario declaring nineteen parameters
    When the situation reads "A { tone: calm } customer in { region: eu-central }"
    Then "tone" is listed as declared from the situation
    And "region" is listed as over the limit with "Over the 20-parameter limit: a run of this scenario is refused until it is removed"

  @integration
  Scenario: The editor warns when a name is declared twice inline with another default
    Given the scenario editor is open
    When the situation reads "{ plan: free } now, { plan: pro } later"
    Then the editor warns "plan is declared more than once; the first default, free, is used"

  @integration
  Scenario: The editor refuses an inline declaration naming a stored secret
    Given the scenario editor is open on a scenario declaring the secret parameter "api_token"
    When the situation reads "Use { api_token: abc123 } to sign in"
    Then "api_token" is listed as refused: a secret cannot be declared in the situation
    And the listed parameters show no value for it
    And saving is refused with that message and nothing is sent

  # --- Reaching the target under test ---

  @unit
  Scenario: An http target reads params in its url and body templates
    Given an http target whose url and body template read "params.account_tier"
    And the run resolves "account_tier" to "platinum"
    When the target takes a turn
    Then the request it sends carries "platinum" in both the url and the body

  @integration
  Scenario: A code target reads params.NAME the same way it reads secrets.NAME
    Given a code target reading "params.region"
    And the run resolves "region" to "eu-central"
    When the target takes a turn
    Then the code reads "eu-central" from "params.region"

  @unit
  Scenario: A workflow target receives params as entry inputs
    Given a workflow target and a run resolving "region" to "eu-central"
    When the target takes a turn
    Then the workflow entry receives "region" as an input holding "eu-central"

  @unit
  Scenario: A prompt target reads params in its prompt template
    Given a prompt target whose template reads "params.account_tier"
    And the run resolves "account_tier" to "platinum"
    When the target takes a turn
    Then the prompt sent to the model reads "platinum"

  # --- Starting a run and reading it back ---

  @integration
  Scenario: Resolved parameter values are recorded on the run and shown in the run detail drawer
    Given a run started with "account_tier" as "platinum"
    When the run finishes and someone opens its detail drawer
    Then the drawer shows "account_tier" holding "platinum"

  @integration
  Scenario: Suite run confirmation prefills parameter values from scenario defaults
    Given a run plan whose scenarios declare "region" with the default "eu-central"
    When the run confirmation opens
    Then "region" is offered already filled in with "eu-central"
    And changing it there changes the value the run uses

  @integration
  Scenario: The suite run REST endpoint schedules jobs and returns the batch id
    Given a run plan and a set of parameter values
    When the run is requested over the API
    Then the response carries the batch id for the scheduled run

  @unit
  Scenario: The experiment run command passes param flags the same way suite run does
    Given an experiment started from the command line with a param flag
    When the command runs
    Then the run it starts resolves that name to the flag's value

  @unit
  Scenario: The workflow run command merges param flags into its entry inputs
    Given a workflow started from the command line with a param flag
    When the command runs
    Then the workflow entry receives that name as an input holding the flag's value

  # --- Parameters per target ---
  #
  # A run may point one agent at itself on two models. A target can therefore
  # carry parameter overrides of its own, merged over the values supplied for
  # the run as a whole. The target's values win. Each target's merged set is
  # checked the way the run's values are: a name no scenario in the run
  # declares is refused. Secret values are supplied once per run and never per
  # target, so a target that tries to carry one is refused before anything is
  # scheduled or written.

  @unit
  Scenario: Each target receives its own parameters merged over the run parameters
    Given a scenario declaring "model" with the default "gpt-5" and "region" with the default "eu-central"
    And a run supplying "region" as "us-east"
    And a target carrying the override "model=gpt-5-mini" beside a target carrying none
    When the run is prepared
    Then the target with the override resolves "model" as "gpt-5-mini" and "region" as "us-east"
    And the target without one resolves "model" as "gpt-5" and "region" as "us-east"

  @unit
  Scenario: A target override no scenario in the run declares is refused
    Given a scenario declaring only "model"
    When a run is started with a target carrying the override "seats=12"
    Then the run is refused with the code "scenario_parameter_unknown"
    And nothing is scheduled

  @unit
  Scenario: The refusal names the target it was resolved for
    Given a run against two connected agents that declare different parameters
    When one of them is given a value only the other one declares
    Then the refusal carries the name and the environment of that target
    And the customer reads that this target does not declare the name

  @unit
  Scenario: A target override naming a secret parameter is refused
    Given a scenario declaring the secret parameter "api_token"
    When a run is started with a target carrying the override "api_token=..."
    Then the run is refused with a validation error naming the targets field
    And nothing is scheduled

  @unit
  Scenario: The target key and its parameters travel in the run metadata
    Given a run against "prod-agent" and against "prod-agent" with the override "model=gpt-5-mini"
    When the runs of the batch are queued
    Then every run carries "targetKey" in the reserved langwatch namespace
    And the run of the variant carries "targetParameters" holding only the override
    And the run of the plain target carries no "targetParameters" key
    And the "parameters" of each run hold that target's merged values

  @integration
  Scenario: The target key and its parameters read back off the stored run
    Given a run queued against "prod-agent" with the override "model=gpt-5-mini"
    When the run is stored and read back
    Then its metadata carries the target key and the override under the reserved langwatch namespace

  # --- Parameters declared on an authored agent ---
  #
  # A connected agent declares its parameters in its code. Every other agent
  # but a voice agent (Scenario Connector, HTTP, code, workflow, signature)
  # declares them in its own config, as "runParameters", in the same shape:
  # name, description, default, type, options and required. Secrets stay
  # scenario-declared. A run reads them the way it reads a connected agent's:
  # after the scenarios' own declarations, so a scenario's default wins, and
  # each target's names are checked against its own agent.

  @unit
  Scenario: A Scenario Connector declares run parameters in its config
    Given a Scenario Connector whose config declares "world" with the options "no-recent-traces" and "busy-project" and the default "no-recent-traces"
    When the agent's declared parameters are read
    Then "world" is declared with its options and its default

  @unit
  Scenario: Every authored agent type but voice reads its declared parameters from its config
    Given an HTTP, a code, a workflow and a signature agent whose configs each declare "world"
    When each agent's declared parameters are read
    Then each one declares "world"
    And a voice agent declares none

  @unit
  Scenario: A connected agent keeps declaring its parameters from its code
    Given a connected agent whose code declares "model" and whose config also carries "runParameters"
    When the agent's declared parameters are read
    Then only "model" is declared

  @unit
  Scenario: A connected agent's stored declarations are read as stored
    Given a connected agent whose code declares "model" with a description longer than 500 characters
    When the agent's declared parameters are read
    Then "model" is declared

  @unit
  Scenario: A stored declaration the platform cannot read hides only that entry
    Given an authored agent whose stored "runParameters" hold an entry that no longer parses and "world"
    When the agent's declared parameters are read
    Then it declares only "world", and its runs go on without the unreadable one

  @unit
  Scenario: An authored agent's stored fixture default hides only that entry
    Given an authored agent whose stored "runParameters" hold "customers" with an entity default and "world"
    When the agent's declared parameters are read
    Then it declares only "world"

  @unit
  Scenario: An agent's config cannot declare a secret parameter
    Given an agent config declaring "api_token" as secret
    When the config is saved
    Then it is refused

  @unit
  Scenario: An agent's config declares at most twenty parameters
    Given an agent config declaring twenty one parameters
    When the config is saved
    Then it is refused
    And twenty are accepted

  @unit
  Scenario: An agent's config cannot default a parameter outside its options
    Given an agent config declaring "world" with the options "no-recent-traces" and "busy-project"
    When the config is saved with the default "empty-project"
    Then it is refused on the default

  @unit
  Scenario: A default outside the options another source declares is refused
    Given a scenario declaring "world" with the option "no-recent-traces" and no default
    And the run's agent declaring "world" with the default "busy-project"
    When the run supplies no value for "world"
    Then the run is refused with the code "scenario_parameter_option_invalid"
    And nothing is queued
    And a scenario's default outside its agent's options is refused the same way

  @unit
  Scenario: A supplied value outside any option list declared for its name is refused
    Given a scenario declaring "world" with the option "empty"
    And the run's agent declaring "world" with the option "busy"
    When the run supplies "world" set to "empty"
    Then the run is refused with the code "scenario_parameter_option_invalid", naming the agent's options

  @unit
  Scenario: A scenario's own default outside its own options still runs
    Given a scenario declaring "world" with the option "busy-project" and the default "empty"
    And no agent declaring "world"
    When the run supplies no value for "world"
    Then the run resolves "world" to "empty", as before agents declared parameters

  @unit
  Scenario: An agent's config cannot declare one name twice
    Given an agent config declaring "world" twice
    When the config is saved
    Then it is refused on the second declaration

  @unit
  Scenario: An agent's config refuses a parameter name outside the grammar
    Given an agent config declaring "my-world"
    When the config is saved
    Then it is refused

  @unit
  Scenario: An edit that leaves the declared parameters out keeps them
    Given a Scenario Connector declaring "world"
    When an editor that does not show run parameters saves the agent
    Then the agent still declares "world"

  @unit
  Scenario: An edit with an empty list clears the declared parameters
    Given a Scenario Connector declaring "world"
    When the agent is saved with an empty "runParameters" list
    Then the agent declares none

  # --- Declaring run parameters in the agent editor ---
  #
  # The HTTP, code, workflow and Scenario Connector editors show a "Run
  # parameters" section: one row per parameter with its name, type, options,
  # default, required flag and description. Options are typed comma-separated
  # and read by the row's type. A row's problem shows on the row once a save is
  # tried, and nothing is saved until it is fixed. Signature and voice agents
  # have no such editor.

  @integration
  Scenario: An agent editor adds a run parameter and saves it
    Given an agent editor open on an agent declaring no run parameters
    When the user adds the parameter "world" in the run parameters section and saves
    Then the agent is saved declaring "world"

  @integration
  Scenario: An agent editor saves a run parameter's type, options, default, required flag and description
    Given an agent editor open on an agent declaring "world"
    When the user makes "world" a required string with the options "empty" and "busy", the default "busy" and a description
    Then the agent is saved declaring "world" with exactly those fields

  @integration
  Scenario: Removing every run parameter in an agent editor saves an empty list
    Given an agent editor open on an agent declaring "world"
    When the user removes "world" and saves
    Then the agent is saved with an empty "runParameters" list, which clears it

  @integration
  Scenario: Saving an agent editor without touching its run parameters keeps the stored list
    Given an agent editor open on an agent declaring "world"
    When the user renames the agent and saves without touching the run parameters
    Then the agent still declares "world" as stored

  @unit
  Scenario: Run parameter rows seeded from a stored list it cannot read are left as stored
    Given run parameter rows seeded from a stored list holding an entry that no longer parses
    When the rows are saved without being touched
    Then the save leaves "runParameters" out, so the stored list is kept

  @integration
  Scenario: An agent editor shows a run parameter name outside the grammar on its row and does not save
    Given an agent editor open on an agent declaring no run parameters
    When the user adds the parameter "my-world" and saves
    Then the row shows that the name is not allowed
    And nothing is saved

  @unit
  Scenario: An agent editor shows a repeated run parameter name on the second row
    Given run parameter rows declaring "world" twice
    When the rows are checked
    Then the second row shows the duplicate name
    And the rows cannot be saved

  @unit
  Scenario: An agent editor shows a run parameter default outside its options on its row
    Given a run parameter row "world" with the options "empty" and "busy" and the default "half"
    When the rows are checked
    Then the row shows that the default must be one of its options
    And the rows cannot be saved

  @integration
  Scenario: An agent editor holds at most twenty run parameters
    Given an agent editor holding twenty run parameters
    Then "Add parameter" is disabled
    And twenty one rows are refused with the limit

  @integration
  Scenario: An agent editor saves a number parameter's options and default as numbers
    Given an agent editor open on an agent declaring no run parameters
    When the user adds "max_items" of type number with the options "5, 10" and the default "10" and saves
    Then the agent is saved declaring "max_items" with the options 5 and 10 and the default 10, as numbers

  @integration
  Scenario: The HTTP, code, workflow and Scenario Connector editors each save the run parameters they show
    Given each of those editors open on an agent
    When the user adds "world" in its run parameters section and saves
    Then each one saves "world" in the agent's config

  @unit
  Scenario: A run reads what its target agent declares
    Given a Scenario Connector declaring "world"
    When a run reads the reference state of its target
    Then the state carries "world" beside the agent's name
    And it carries none of the agent's config

  @unit
  Scenario: A run against an authored agent reads the agent's default
    Given a scenario declaring nothing and a Scenario Connector target declaring "world" with the default "no-recent-traces"
    When a run is started with no values
    Then the queued run carries "world" as "no-recent-traces"

  @unit
  Scenario: A single run accepts a name only its target agent declares
    Given a scenario declaring nothing and a Scenario Connector target declaring "world"
    When a run is started with "world" as "busy-project"
    Then the queued run carries "world" as "busy-project"

  @unit
  Scenario: A value outside an authored agent's options is refused
    Given a Scenario Connector target declaring "world" with the options "no-recent-traces" and "busy-project"
    When a run is started with "world" as "half-empty"
    Then the run is refused with the code "scenario_parameter_option_invalid"
    And nothing is queued

  @unit
  Scenario: A single run refuses a name its target agent does not declare, naming it
    Given a scenario declaring nothing and a Scenario Connector target declaring "world"
    When a run is started with "region" as "eu"
    Then the run is refused with the code "scenario_parameter_unknown"
    And the refusal names the connector

  @unit
  Scenario: A suite run fills each target with its own agent's defaults
    Given a run against a Scenario Connector declaring "world" with a default and an HTTP agent declaring nothing
    When the run supplies no value
    Then the connector's runs carry the default of "world"
    And the HTTP agent's runs carry no "world"

  @unit
  Scenario: A suite run carries a fixture value to each scenario run unchanged
    Given a run plan whose scenario declares "customers"
    When the plan is run with "customers" as a list of entities, one holding a "$ref"
    Then the values are accepted
    And the queued run's parameters hold "customers" exactly as sent, the "$ref" unresolved

  @unit
  Scenario: A suite run checks each target's names against its own agent
    Given a run against a Scenario Connector declaring "world" and an HTTP agent declaring nothing
    When the HTTP target carries a value for "world"
    Then the run is refused with the code "scenario_parameter_unknown", naming the HTTP agent
    And nothing is queued

  @unit
  Scenario: A suite plan keeps an override equal to another agent's default
    Given a run against two agents declaring "world", one defaulting to "x" and one to "y"
    When the agent defaulting to "y" carries "world" set to "x"
    Then the stored target keeps the override "world" = "x"
    And that target runs with "world" set to "x"

  @unit
  Scenario: A suite plan reads a scenario's inline default before dropping an override
    Given a run against an agent declaring "world" with the default "a"
    And a scenario whose situation declares "world" inline with the default "b"
    When the target carries "world" set to "a"
    Then the stored target keeps the override

  @unit
  Scenario: A suite plan keeps an override one of its scenarios would not resolve alike
    Given a run against an agent declaring "world" with the default "c"
    And two scenarios whose situations declare "world" inline with the defaults "a" and "b"
    When the target carries "world" set to "a"
    Then the stored target keeps the override
    And both scenarios run with "world" set to "a"

  @unit
  Scenario: A suite plan whose canonical target will not hold up stores nothing
    Given a scenario declaring "world" with the option "empty" and the default "empty"
    And the run's agent declaring "world" with the option "busy"
    When the target carries "world" set to "empty", equal to the scenario's default
    Then the run is refused with the code "scenario_parameter_option_invalid"
    And no plan is stored

  @unit
  Scenario: A suite plan keeps an override equal to its default when the run sets another
    Given a run against an agent declaring "world" with the default "a"
    And the run supplies "world" set to "b"
    When the target carries "world" set to "a"
    Then the target keeps the override
    And it runs with "world" set to "a"

  @unit
  Scenario: A suite plan keeps an override equal to the run's own value
    Given a run against an agent declaring "world" with the default "a"
    And the run supplies "world" set to "b"
    When one target carries "world" set to "b" and another target of that agent carries "c"
    Then the stored targets keep both overrides, since the plan stores no run values

  @unit
  Scenario: A suite plan drops an override every scenario resolves alike without it
    Given a run against an agent declaring "world" with the default "a"
    And no scenario declaring "world"
    When the target carries "world" set to "a"
    Then the stored target carries no override
    And the run target carries no override
    And the scenario runs with "world" set to "a"

  # Decision 2026-12-02, scenario params as fixtures: a connector's fixture type is a JSON Schema
  # whose defaults are the factory. A field the scenario sets is fixed; one it leaves out is filled.
  Rule: Fixture types a connector declares

    @unit
    Scenario: A fixture field the scenario leaves out takes the default the connector's schema gives it
      Given a connector declaring a "users" list type whose "role" defaults to "MEMBER"
      And a scenario whose "users" fixture is one user with only an email
      When the run's parameters are resolved
      Then the user reaches setup with the email and the role "MEMBER"
      And a role the scenario sets is kept

    @unit
    Scenario: A fixture that breaks its connector's schema refuses the run with the path
      Given a connector declaring a "users" list type whose "role" is one of "ADMIN" and "MEMBER"
      When the run sets the second user's role to "OWNER"
      Then the run is refused with scenario_parameter_fixture_schema_invalid at "users[1].role"
      And the refusal names the connector

    @unit
    Scenario: A list fixture type takes a list of objects and a single type one object
      Given a connector declaring "users" as a list type and "project" as a single type
      When the run sets "users" to one object, or "project" to a list, or a user to a string
      Then the run is refused with scenario_parameter_fixture_schema_invalid at that fixture

    @unit
    Scenario: A $ref passes in place of any field of a declared fixture
      Given a connector declaring an "orders" type whose "customer" is an object with a required id
      When the run sets an order's customer to {"$ref": "users[0].id"}
      Then the order reaches setup with the $ref unchanged and nothing filled inside it

    @unit
    Scenario: A required field with a default is satisfied when the scenario leaves it out
      Given a connector declaring a "project" type whose required "plan" defaults to "free"
      When the run sets "project" to an empty object
      Then the project reaches setup with the plan "free"

    @unit
    Scenario: A required field with no default that the scenario leaves out refuses the run with its path
      Given a connector declaring a "users" list type whose "email" is required with no default
      When the run sets a user without an email
      Then the run is refused with scenario_parameter_fixture_schema_invalid at "users[0].email"

    @unit
    Scenario: A field the scenario leaves out with no default reaches setup absent
      Given a connector declaring a "users" list type whose "name" has no default
      When the run sets a user without a name
      Then the user reaches setup without a name, for setup to generate

    @unit
    Scenario: Fields a declared entity's schema does not list reach setup untouched
      Given a connector declaring a "users" list type that lists only "role"
      When the run sets a user with a "nickname" too
      Then the user reaches setup with the nickname unchanged

    @unit
    Scenario: A declared fixture type the run does not set adds nothing
      Given a connector declaring "users" and "project" fixture types
      When the run sets only "users"
      Then no "project" reaches setup

    @unit
    Scenario: A fixture name the connector does not declare reaches setup untouched
      Given a connector declaring a "users" fixture type
      And a scenario declaring an "invoices" fixture
      When the run's parameters are resolved
      Then the invoices reach setup exactly as the scenario set them

    @unit
    Scenario: A connector with no fixture types leaves fixtures untouched
      Given a connector declaring no fixture types
      And a scenario declaring a "users" fixture
      When the run's parameters are resolved
      Then the users reach setup exactly as the scenario set them

    @unit
    Scenario: Declared fixture types reach setup in the order the connector declares them
      Given a connector declaring "project", then "users", then "orders"
      And a scenario declaring "orders", then "users", then "project"
      When the run's parameters are resolved
      Then setup receives "project", then "users", then "orders"

    @unit
    Scenario: Filled fixture defaults count toward the 64 KiB cap
      Given a connector whose "users" type fills a default note of 40 KiB
      When the run sets two users that fit the cap without their defaults
      Then the run is refused with scenario_parameter_values_too_large

    @unit
    Scenario: A suite run fills each target's fixture defaults
      Given a suite run against a connector declaring a "users" type with a role default and an HTTP agent declaring none
      When the scenario's users fixture leaves out the role
      Then the connector's run gets the role default and the HTTP agent's run gets the users untouched

    @unit
    Scenario: A scenario whose fixture default no declaring connector accepts is refused when saved
      Given a project connector whose "users" type needs an email
      When a scenario is created, updated or restored with a "users" default that has no email
      Then it is refused with scenario_parameter_fixture_schema_invalid naming the connector
      And nothing is stored

    @unit
    Scenario: A scenario's fixture default is saved when any connector declaring it accepts it
      Given two project connectors declaring "users", one needing an email and one not
      When a scenario is saved with a "users" default that has no email
      Then it is saved

    @unit
    Scenario: A fixture default no connector declares is saved with only the usual checks
      Given no project connector declaring "invoices"
      When a scenario is saved with an "invoices" default
      Then it is saved without the project's agents shaping it
