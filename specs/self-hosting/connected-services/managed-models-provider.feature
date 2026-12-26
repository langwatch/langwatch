Feature: LangWatch as an upstream provider for a self-hosted gateway
  A self-hosted gateway can forward OpenAI-compatible calls to the LangWatch
  gateway as one more upstream provider. The call carries the license token and
  the instance id, and it is metered on the LangWatch side against the same
  organization budget as every other hosted service.

  This delivers the provider and its entitlement only. Choosing a model by
  evaluation results is not part of it.

  As the operator of a connected self-hosted install
  I want my gateway to reach LangWatch-managed models with the license I already hold
  So that I need no provider account of my own for them

  Background:
    Given a self-hosted gateway with a "langwatch" provider pointed at the LangWatch gateway endpoint
    And a registered license entitled to "managed_models"

  # ============================================================================
  # The install's gateway
  # ============================================================================

  @integration
  Scenario: A call routed to the langwatch provider is served by the LangWatch gateway
    When a chat completion for model "langwatch/gpt-5-mini" arrives at the self-hosted gateway
    Then it is forwarded to the LangWatch gateway as model "gpt-5-mini"
    And the forwarded call carries the license token and the instance id
    And the response is returned to the caller unchanged

  @unit
  Scenario: The langwatch prefix is read as a provider, not as part of a model name
    When a request names model "langwatch/gpt-5-mini"
    Then the provider is "langwatch" and the model is "gpt-5-mini"

  @unit
  Scenario: A langwatch-prefixed model routes to the langwatch provider
    Given the virtual key also holds an "openai" provider
    When a request names model "langwatch/gpt-5-mini"
    Then only the "langwatch" provider is tried

  @unit
  Scenario: A model name without the langwatch prefix never reaches LangWatch
    When a request names a model with no provider prefix
    Then the "langwatch" provider is left out of the providers that may serve it, including every fallback
    And the other providers are chosen as if the "langwatch" provider were absent
    But when "langwatch" is the only provider, the request is refused with code "model_not_recognized"

  @unit
  Scenario: A call for another provider never falls back to LangWatch
    Given the virtual key also holds "openai" providers
    When a request for "openai/gpt-5-mini" fails with a 429, 5xx or 404 on every "openai" provider
    Then the "langwatch" provider is never tried

  @integration
  Scenario: Forwarded calls are metered under the customer organization
    When a call is forwarded and answered
    Then the LangWatch side records its spend under the customer organization and the managed key of that license
    And it counts against the same budget as Instant Evals

  @unit
  Scenario: A license without the managed models entitlement is refused
    Given the license is not entitled to "managed_models"
    When a call is forwarded to the LangWatch gateway
    Then it is refused with code "connect_service_not_entitled"

  @integration
  Scenario: A spent budget stops forwarded calls
    Given the customer organization has spent its budget
    When a call is forwarded to the LangWatch gateway
    Then the caller of the self-hosted gateway receives status 402

  @unit
  Scenario: The license token is never written to logs or traces
    When a call is forwarded
    Then neither gateway writes the license token to its logs or spans

  @unit
  Scenario: The provider refuses an endpoint that is not HTTPS
    Given the "langwatch" provider is configured with a plain HTTP endpoint outside local development
    When a call is routed to it
    Then the call is refused because the license token would travel unencrypted

  @unit
  Scenario: A streamed completion is forwarded as a stream
    When a streamed chat completion is routed to the langwatch provider
    Then the chunks reach the caller as they arrive

  # ============================================================================
  # What the install configures
  # ============================================================================

  @unit
  Scenario: The install adds the LangWatch provider only when Connect and the service are on
    Given an organization that has switched "managed_models" on
    When the install materialises the configuration of one of its virtual keys
    Then a "langwatch" provider carrying the license token and the instance id is added after the organization's own providers
    But an install with Connect switched off, or an organization that has not switched the service on, gets no such provider

  @unit
  Scenario: Managed models is listed in Settings, Connect with what it sends
    When an admin opens Settings, Connect
    Then "Managed models" is listed as a hosted service that starts switched off
    And its entry states that the prompts and completions of calls routed to a langwatch model are sent to LangWatch
    And it states that nothing else leaves the install

  # ============================================================================
  # LangWatch Cloud
  # ============================================================================

  @integration
  Scenario: The resolved license key carries the license's hosted services
    When a gateway resolves the license token
    Then the answer names the services the license is entitled to

  @unit
  Scenario: An entitled license key resolves to the platform's shared providers
    Given the license is entitled to "managed_models"
    When the managed key's eligible providers are resolved
    Then they are the providers the platform holds its own keys for
    And a license without the entitlement resolves to none

  @integration
  Scenario: The configuration of an entitled license key lists the platform's shared providers
    When the managed key's configuration is materialised
    Then it carries the platform's shared providers
    And the configuration of a key whose license lacks the entitlement carries none

  # ============================================================================
  # LangWatch's own models through the licence (ADR-271)
  # ============================================================================

  @unit
  Scenario: An entitled licence key serves Instant, Evals and Judge
    When the managed key's configuration is materialised
    Then it lists Instant, Evals and Judge as the LangWatch models it serves
    And it lists no PII Redaction model
    And the configuration of a key whose licence lacks the entitlement lists no LangWatch model

  @unit
  Scenario: A licence key's System One call reaches the models door
    When a System One call for "langwatch/instant-preview" arrives with the license token
    Then it is answered by LangWatch's hosted models, not by a provider

  @unit
  Scenario: A licence key's chat call for a LangWatch model reaches the models door
    When a chat completion for "langwatch/judge-preview" arrives with the license token
    Then it is answered by LangWatch's hosted models, not by a provider
    But a chat completion for "langwatch/gpt-5-mini" is dispatched to the platform's shared providers as before

  @unit
  Scenario: A licence key never calls PII Redaction through the licence
    When a PII call arrives with the license token
    Then it is refused with code "model_not_allowed"

  @unit
  Scenario: A licence call is paid by the contract, never by credits or the free allowance
    Given credits are released for the customer organization
    When a licence key's System One call reaches the models door
    Then billing is not asked who pays
    And the judge bills the call as a LangWatch models call, never from the free allowance

  @unit
  Scenario: A licence call does not wait for the LangWatch models API release
    Given the LangWatch models API is not released for the customer organization
    When a licence key's System One call reaches the models door
    Then the call is judged

  @unit
  Scenario: A licence call is recorded as hosted Instant Evals spend on the contract
    When the judge's spend for a licence key's call is written to the ledger
    Then the row's request type is "instant_eval", as a hosted Instant Evals call's is
    And it names the managed key, so the contract budget is charged
    But a call from an ordinary key paid as a model call is recorded as "langwatch_models"

  # ============================================================================
  # LangWatch's own models from the install (ADR-271 decision 7)
  # ============================================================================

  @unit
  Scenario: The install forwards LangWatch's own models by their full name
    When a chat completion for model "langwatch/judge-preview" is routed to the langwatch provider
    Then it is forwarded to the LangWatch gateway as model "langwatch/judge-preview"
    But a chat completion for model "langwatch/gpt-5-mini" is still forwarded as model "gpt-5-mini"

  @unit
  Scenario: The install knows LangWatch's own models by the catalogue's names
    Then the gateway's list of LangWatch's own models is the catalogue's Instant, Evals and Judge models and their aliases
    And PII Redaction is not on it

  @unit
  Scenario: The install's System One call for a LangWatch model is forwarded to LangWatch
    Given the virtual key holds the "langwatch" provider
    When a System One call for model "langwatch/instant-preview" arrives at the self-hosted gateway
    Then it is forwarded to the LangWatch gateway's System One route as model "langwatch/instant-preview"
    And the install's own models door is not asked

  @unit
  Scenario: The install's Decisions call for a LangWatch model is forwarded to LangWatch
    Given the virtual key holds the "langwatch" provider
    When a Decisions call for model "langwatch/evals-preview" arrives at the self-hosted gateway
    Then it is forwarded to the LangWatch gateway's Decisions route as model "langwatch/evals-preview"

  @unit
  Scenario Outline: The install refuses a retry key on a LangWatch model call it would forward
    Given the virtual key holds the "langwatch" provider
    When a <route> call for model "langwatch/evals-preview" arrives with an Idempotency-Key
    Then the install refuses it with "operation_unsupported"
    And nothing is sent to LangWatch, so a retry is never charged twice

    Examples:
      | route            |
      | System One       |
      | Decisions        |
      | chat completions |
      | Responses        |

  @unit
  Scenario Outline: The install refuses a retry key on an alias for a LangWatch model
    Given the virtual key holds the "langwatch" provider
    And its alias "my-judge" names "langwatch/evals-preview"
    When a <route> call for model "my-judge" arrives with an Idempotency-Key
    Then the install refuses it with the same 400 "operation_unsupported" as the full name
    And nothing is sent to LangWatch, so a retry is never charged twice
    But a call naming an alias for a provider's model with an Idempotency-Key is still accepted and forwarded

    Examples:
      | route                     |
      | chat completions          |
      | chat completions streamed |
      | Responses                 |
      | Responses streamed        |
      | Messages                  |
      | System One                |
      | Decisions                 |

  @unit
  Scenario Outline: The install forwards a call named by an alias of a LangWatch model
    Given the virtual key holds the "langwatch" provider
    And its alias "my-judge" names "langwatch/evals-preview"
    When a <route> call for model "my-judge" arrives
    Then it is forwarded to LangWatch, as the full name is
    And the install's own models door is not asked

    Examples:
      | route      |
      | System One |
      | Decisions  |

  @unit
  Scenario: Without the langwatch provider a System One call stays on the install
    Given the virtual key holds no "langwatch" provider
    When a System One call for model "langwatch/instant-preview" arrives at the self-hosted gateway
    Then the install's own models door answers it, as before

  @unit
  Scenario: Managed models names LangWatch's own models in Settings, Connect
    When an admin opens Settings, Connect
    Then the "Managed models" entry says it also reaches LangWatch Instant, Evals and Judge, paid by the license's contract
