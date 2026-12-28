Feature: Model Provider service
  Model Provider owns provider credentials, model defaults, costs, and translation selection.

  @unit
  Scenario: provider summaries never expose credentials
    Given a project has a stored provider with credentials
    When the Model Provider service lists providers for the project
    Then the provider summary contains a masked credential value
    And the provider repository remains private to the service

  @unit
  Scenario: every saved provider row in the project's scope is readable with its skip list
    Given a project can see a saved provider row with a stored list of models allowed to skip permission checks
    When a peer reads every provider row accessible to the project
    Then the row comes back with its stored skip list and a masked credential value

  @unit
  Scenario: an unknown provider cannot be persisted
    Given the provider catalog does not know the requested provider
    When the Model Provider service receives a write
    Then it rejects the write before calling the repository

  @unit
  Scenario: translation uses the configured feature default
    Given the default-model repository resolves a model for "translate.text"
    When the Model Provider service translates text
    Then it calls the translation port with that model
    And it returns the translated text

  @unit
  Scenario: a provider may be visible at project, team, or organization scope
    Given a project is attached to a team and organization
    When the private repository lists providers for that project
    Then it may return providers attached at any of those scopes

  # The response schema declares disabledByDefault and extraHeaders optional,
  # so it cannot settle whether they are sent. Main sends both; this branch had
  # stopped. A caller forced to presence-check every field cannot read the
  # entry at all, so the handler always populates them — the schema stays
  # optional, the answer does not.
  @unit
  Scenario: Every provider entry carries the same keys, present or empty
    Given a project's model providers
    When they are listed
    Then every entry carries disabledByDefault and extraHeaders

  @unit
  Scenario: A stored provider reads disabledByDefault from its registry default
    Given a project has a stored provider whose registry default is not enabled on this deployment
    When the project's providers are read
    Then the stored provider is disabled by default

  @unit
  Scenario: A Vertex AI call carries the service account stored on the provider
    Given a project has a Vertex AI provider with a service account JSON, a project and a location
    When a Vertex AI model call is prepared for the project
    Then vertex_credentials carries the stored service account JSON
    And vertex_project and vertex_location carry the stored project and location
    And the service account is never sent as api_key

  @unit
  Scenario: A Vertex AI provider that stores no service account is refused
    Given a project has a Vertex AI provider with a project and a location but no stored service account
    And the deployment has its own Google credentials configured
    When a Vertex AI model call is prepared for the project
    Then vertex_credentials carry the "invalid" sentinel, which the gateway refuses
    And the deployment's own Google credentials are never sent for the project

  @unit
  Scenario: A Vertex AI row stored with something other than a service account key is refused when it runs
    Given a Vertex AI provider saved before keys were checked on write, holding an OAuth client file
    When a Vertex AI model call is prepared for the project
    Then the call is refused with "model_provider_invalid"
    And a row holding a service account key is sent on unchanged

  @unit
  Scenario: A Bedrock provider is saved only with its own access key pair
    Given a deployment serving many organizations
    When a Bedrock provider is saved with no access key, or a blank secret
    Then the write is refused
    And a Bedrock provider with an access key and secret is saved

  @unit
  Scenario: A managed Bedrock row is saved without a key pair
    Given an organization whose Bedrock is managed by the platform
    When its Bedrock provider is saved with the MANAGED marker only
    Then the write is accepted, as the platform mints the role session at call time

  @unit
  Scenario: A single-organization install may save a Bedrock provider with no key pair
    Given the deployment sets BEDROCK_UNSAFE_ALLOW_AMBIENT_CREDENTIALS
    When a Bedrock provider is saved with only a region
    Then the write is accepted, and calls sign with the deployment's own AWS identity

  @unit
  Scenario: A keyless Bedrock row never runs as the server's own AWS identity
    Given a Bedrock provider row with no access key pair
    And the deployment does not set BEDROCK_UNSAFE_ALLOW_AMBIENT_CREDENTIALS
    When the row is prepared for a Studio, workflow or evaluator call
    Then the call carries placeholder keys that AWS refuses

  @unit
  Scenario: An operator opt-in lets a keyless Bedrock row use the server's AWS identity
    Given the deployment sets BEDROCK_UNSAFE_ALLOW_AMBIENT_CREDENTIALS
    When a Bedrock row with only a region is prepared for a call
    Then the call carries no access keys, so the runner signs with its own AWS identity

  @unit
  Scenario: An evaluator's max tokens fits the model it runs on, Vertex AI included
    Given an LLM evaluator whose max tokens is not set
    When it is prepared to run on a model served by Vertex AI
    Then no max tokens is sent, so the provider's default applies
    When the user sets a max tokens above a Gemini model's output limit
    Then the max tokens sent is the catalogue's output limit for that model
    And on a model whose limit is unknown the value the user set is sent as is

  @unit
  Scenario: The platform chain borrows the Google credential from data privacy
    Given data privacy holds the deployment's Google application credential
    When the platform provider chain is read
    Then vertex_ai is in the chain under GOOGLE_APPLICATION_CREDENTIALS
    And the credential is borrowed on the read, never while the module is constructing

  # Managed providers come from the managed-provider peer, as main's managed Bedrock config did.
  @unit
  Scenario: Bedrock reads as managed for an organization the managed-provider peer manages
    Given the managed-provider peer manages Bedrock for an organization
    When model provider asks whether Bedrock is managed for that organization
    Then it answers managed
    And any other provider or organization answers not managed

  @unit
  Scenario: A managed call runs with the parameters the managed-provider peer builds
    Given the managed-provider peer builds Bedrock parameters for a project
    When model provider prepares a Bedrock call for that project
    Then the call runs with the peer's parameters

  @unit
  Scenario: A managed call whose credentials cannot be assumed fails the call
    Given the managed-provider peer cannot assume the customer's role
    When model provider prepares a Bedrock call for that project
    Then preparing the call fails with the peer's error

  @unit
  Scenario: A managed-Bedrock organization lists Bedrock as an enabled system provider
    Given an organization with a project whose Bedrock is managed and not saved
    When the organization's providers are listed
    Then Bedrock is listed once as an enabled system provider

  @unit
  Scenario: A saved Bedrock row is not listed twice for a managed organization
    Given a managed-Bedrock organization that saved its own Bedrock row
    When the organization's providers are listed
    Then Bedrock is listed once, as the saved row

  @unit
  Scenario: An unmanaged organization lists no Bedrock system row
    Given an organization whose Bedrock is not managed and not configured
    When the organization's providers are listed
    Then Bedrock is not listed

  @unit
  Scenario: Moving a provider to another endpoint does not carry its stored secret along
    Given a provider saved with an API key, a base URL and an extra header
    When the provider is saved with a different base URL and the key or header value not typed again
    Then the save is refused with "model_provider_key_required_for_new_endpoint" and nothing changes
    And saving with a newly typed key and header value keeps them with the new base URL

  @unit
  Scenario: A provider row falls back to the install-wide provider settings
    Given a deployment that sets OPENAI_BASE_URL, ANTHROPIC_BASE_URL, AZURE_OPENAI_ENDPOINT, CUSTOM_BASE_URL, VERTEXAI_PROJECT, VERTEXAI_LOCATION or AWS_REGION_NAME
    And a project's provider row that leaves the matching field empty
    When a model on that provider is prepared for execution
    Then the deployment's value is used for that field
    And a value the row stored itself is used instead of the deployment's
    And no API key or secret is ever taken from the deployment's environment

  @unit
  Scenario: A stored key is checked only against the endpoint it was saved with
    Given a provider saved with an API key and a base URL
    When its stored key is checked against a different base URL
    Then the check is refused as having no key, and nothing is sent
    And checking against the saved base URL uses the stored key
    And the deployment's own key is only checked against the provider's default endpoint

  @unit
  Scenario: A credential probe is refused for a caller who cannot write the tenant
    Given a caller without write access to the tenant
    When they ask for a credential probe
    Then it is refused before anything leaves the process

  @unit
  Scenario: The legacy credential and custom-model migrations read only provider rows
    Given providers scoped to projects
    When a legacy model-provider migration runs
    Then it reads every project-scoped provider in one query of its own table
    And it never lists projects

  @unit
  Scenario: The key seal sweep reads every provider through the tenancy guard
    Given providers scoped to projects in two organizations
    When the key seal step reads the project-scoped providers
    Then the tenancy guard admits the one read, declared as a sweep of every organization
    And each provider's stored columns are returned

  @unit
  Scenario: A malformed custom base URL is refused by name before anything is probed
    Given a custom OpenAI-compatible provider form
    When the base URL is "not a url"
    Then the credential schema refuses it with a message naming the base URL
    And a full URL is accepted

  @unit
  Scenario: A Vertex AI credential that is not a service account key is refused by name
    Given a Vertex AI provider form
    When GOOGLE_APPLICATION_CREDENTIALS is JSON that is not a service account key or names a token endpoint other than Google's
    Then the credential schema refuses it with a message naming the service account key
    And a service account key is accepted

  @unit
  Scenario: A refused endpoint on save says why
    Given a provider save whose base URL the egress fence refuses
    When the save is refused as a model_provider_invalid error
    Then the error carries the reason "endpoint_not_allowed"
    And the browser explains that the base URL cannot be used

  @unit
  Scenario: The model costs table filters by text, provider and custom rules
    Given a list of model costs from several providers, some of them custom
    When the search text, the provider or custom-only is set
    Then only the rows whose model or regex contains the text, of that provider, or with a stored rule remain

  @unit
  Scenario: The model costs table sorts by model, input cost and output cost
    Given a list of model costs where one has no input rate
    When a sortable column header is activated once, twice and a third time
    Then the rows order ascending, then descending, then return to the default order
    And a row with no rate stays last in both directions

  # A new user tries langwatch/judge-preview in an evaluator, since the docs call it the judge, and
  # was told "Provider langwatch is not configured" with a hint to Model Providers, where LangWatch
  # cannot be added. A LangWatch model is hosted by LangWatch, so the refusal says why it cannot run.
  @unit
  Scenario: An evaluator on a LangWatch model it cannot run is told why, not to add a provider
    Given a project with no model provider rows
    When an evaluator is prepared on "langwatch/judge-preview"
    Then it is refused as a config error filed under langwatch_model_not_offered
    And the message says LangWatch Judge (preview) judges scenarios and is not offered for evaluators
    And it points to LangWatch Evals (preview) or a model of the project's own
    And it never says the provider is not configured or to enable it in Model Providers
    When an evaluator is prepared on a LangWatch hosted decision model that reached the provider lookup
    Then the message says LangWatch's hosted models are switched off for this organisation
    And it is filed under langwatch_models_off
    When an evaluator is prepared on "openai/gpt-5-mini" with no OpenAI row
    Then it is still refused with "Provider openai is not configured"
