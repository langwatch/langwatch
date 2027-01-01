Feature: AI Gateway — OpenAI client-param compatibility translation

  # All scenarios in this file describe gateway request-param
  # translation (legacy max_tokens → max_completion_tokens, upstream
  # error logging, Prometheus counters). Implemented in the Go gateway
  # service, out of scope for the TS parity check.

  As a developer using an older OpenAI SDK / CrewAI / LangChain client
  I want the gateway to accept legacy `max_tokens` on `gpt-5-*` requests
  So that I'm not forced into a client-library upgrade before I can use the latest OpenAI models through LangWatch

  # Regression coverage for finding #27 (Lane A iter 62). OpenAI changed the
  # request-parameter shape for the gpt-5 model family — `max_tokens` is
  # rejected with "use `max_completion_tokens` instead". Our OpenAI-compat
  # endpoints pass the field through untranslated, so every CrewAI / LangChain
  # client that still emits `max_tokens` gets a 400 when it targets gpt-5*.
  # The v1 gateway does NOT translate — operators can surface the issue by
  # reading the error envelope. v1.1 will add a small parameter-rewrite layer
  # keyed on the destination model family, so legacy clients "just work".

  Background:
    Given I have a virtual key "vk_prod" with a bound OpenAI provider credential
    And my VK allows the model "gpt-5-mini"

  # ============================================================================
  # v1 behaviour — pass-through, surface the upstream 400 verbatim
  # ============================================================================

  @integration @v1 @unimplemented
  Scenario: gpt-5-mini with legacy max_tokens parameter returns 400 from upstream
    When I POST to "/v1/chat/completions" with body:
      """
      {
        "model": "gpt-5-mini",
        "messages": [{"role": "user", "content": "hi"}],
        "max_tokens": 50
      }
      """
    Then the response status is 400
    And the response body.type is "upstream_4xx"
    And the response body.message contains "max_tokens"
    And the response body.message contains "max_completion_tokens"
    And the `X-LangWatch-Gateway-Request-Id` header is present
    # The error is PASSED THROUGH — the gateway does not translate the param
    # but does surface OpenAI's exact error message so the caller knows what
    # to change.

  @integration @v1 @unimplemented
  Scenario: gpt-5-mini with new max_completion_tokens parameter succeeds
    When I POST to "/v1/chat/completions" with body:
      """
      {
        "model": "gpt-5-mini",
        "messages": [{"role": "user", "content": "hi"}],
        "max_completion_tokens": 50
      }
      """
    Then the response status is 200
    And the response body.choices[0].message.content is non-empty

  @integration @v1 @unimplemented
  Scenario: gpt-4o with legacy max_tokens continues to work (v1 parity with OpenAI)
    When I POST to "/v1/chat/completions" with body:
      """
      {
        "model": "gpt-4o-mini",
        "messages": [{"role": "user", "content": "hi"}],
        "max_tokens": 50
      }
      """
    Then the response status is 200
    # gpt-4-series still accepts max_tokens upstream. The gateway is a pass-
    # through; whatever OpenAI accepts, we accept. No translation needed
    # for the old model families.

  # ============================================================================
  # Observability — operators can measure the tail before translating
  # ============================================================================

  @unit @v1 @unimplemented
  Scenario: upstream 400 with "max_tokens" in the error body emits a structured log
    When the gateway receives an upstream 400 with body containing "max_tokens"
    Then a structured log is written at INFO with `reason=legacy_max_tokens_rejected`
    And the log includes `model`, `virtual_key_id`, and `gateway_request_id`
    And the log is rate-limited to once per VK per hour to avoid noise

  @unit @v1 @unimplemented
  Scenario: Prometheus counter tracks the legacy-param rejection tail
    Given `gateway_http_requests_total{status="400", reason="legacy_max_tokens"}` is a declared metric
    When the gateway receives an upstream 400 with body containing "max_tokens"
    Then the counter increments by 1
    And operators can `rate(...[5m])` the counter to decide whether v1.1 translation is worth shipping

  # ============================================================================
  # v1.1 behaviour — automatic translation at the gateway
  # ============================================================================

  @out_of_scope @v1.1
  Scenario: gpt-5-mini with legacy max_tokens is translated on the hot path
    When a v1.1 gateway receives:
      """
      {
        "model": "gpt-5-mini",
        "max_tokens": 50
      }
      """
    Then the gateway rewrites the field to `max_completion_tokens: 50`
    And the rewrite is logged at DEBUG with `reason=compat_param_rewrite`
    And a response header `X-LangWatch-Compat: max_tokens->max_completion_tokens` is set
    # The header lets clients learn they're using a legacy shape without
    # surfacing as a 400 in the wild.

  @out_of_scope @v1.1
  Scenario: Translation is disabled per-VK for full upstream-shape parity
    Given a VK has `config.openai_compat_translate = false`
    When that VK sends `max_tokens` on `gpt-5-mini`
    Then the gateway passes through untranslated
    And the request fails with 400 from upstream (original v1 behaviour)

  # ============================================================================
  # Out of scope for v1.1 — more aggressive translation
  # ============================================================================

  @out_of_scope @v2
  Scenario: Model alias + param translation composed together
    # If v1.1 lands both `max_tokens` translation AND the model-alias layer
    # already exists, operators could argue for a one-hop rewrite that lets
    # gpt-4o-via-alias requests flow to gpt-5-mini with both the model
    # substitution AND the param translation. Too policy-heavy for v1.1 —
    # defer to v2 behind an explicit VK-config opt-in.

  # ============================================================================
  # Translated lanes: the client's output cap must survive translation
  # ============================================================================

  # Everything above is about the RAW-FORWARD lanes (OpenAI, Azure, vLLM),
  # where the gateway passes the body through and upstream applies its own
  # param rules. The lanes below are different: for Anthropic, Bedrock,
  # Gemini and Vertex the gateway PARSES the OpenAI-shape body and builds
  # the provider-native request itself, so param fidelity is the gateway's
  # own responsibility. Bifrost's neutral ChatParameters carries the cap
  # only as max_completion_tokens; a client's legacy max_tokens used to
  # unmarshal into nothing, the Anthropic and Bedrock translators found no
  # cap and substituted the model's own maximum (Anthropic's Messages API
  # requires max_tokens, so a default was injected; Bedrock omitted
  # inferenceConfig.maxTokens). Result observed on the production canary:
  # max_tokens: 5 answered with 26 to 28 completion tokens and
  # finish_reason "stop". A client-set cap is a guarantee, not a hint:
  # dropping it silently breaks cost control on exactly the lanes where
  # the gateway is the one writing the provider request.

  Rule: Translated lanes honor the client's output cap

    @unit
    Scenario: translated lanes map legacy max_tokens onto the provider request
      When a client POSTs /v1/chat/completions with max_tokens 5 toward an anthropic, bedrock, gemini, or vertex credential
      Then the parsed provider request carries the client's cap as its native max-tokens field
      And the provider stops generation at the cap, surfacing finish_reason "length"

    @unit
    Scenario: explicit max_completion_tokens wins over the max_tokens alias
      When a client sends both max_tokens 5 and max_completion_tokens 9
      Then the provider request carries 9
      # max_tokens is OpenAI's deprecated alias for max_completion_tokens;
      # when both arrive, the explicit modern field is authoritative.

    @unit
    Scenario: a malformed max_tokens is rejected, not silently un-capped
      When a client sends max_tokens "five" or 5.7 toward a translated lane
      Then the gateway responds 400 bad_request
      And nothing is dispatched upstream
      # Mirrors the strictness of max_completion_tokens, which is typed as
      # an integer and already rejects malformed values at parse time.

  Rule: Every parameter has an explicit disposition per translated lane

    # The parameter policy table (adapters/providers/param_policy.go) is
    # the single source of truth for every lane the gateway authors the
    # body for: the translated chat lanes here, and the codex Responses
    # lane (specs/model-providers/codex-account-provider.feature). Every
    # parameter is mapped, dropped with a signal, or refused. Raw-forward
    # lanes bypass it entirely: when the gateway forwards bytes, it never
    # touches them. The docs page docs/ai-gateway/parameter-mapping.mdx
    # renders the tables and a parity test keeps the two in sync.

    @unit
    Scenario: tier-3 params are dropped with a signal by default
      When a client sends a tuning param the lane cannot map (seed, logit_bias, user, ...) with drop_tuning_params unset
      Then the request proceeds without the param
      And the response carries extra_fields.params_dropped naming it
      And the X-LangWatch-Params-Dropped response header carries the same list
      And the gateway span records langwatch.gateway.params_dropped

    @unit
    Scenario: drop_tuning_params false refuses any unmappable param
      When a client sends seed toward anthropic with drop_tuning_params false
      Then the gateway responds 400 unsupported_parameter
      And the message names the param, the lane, and how to proceed

    @unit
    Scenario: contract params always refuse, drop_tuning_params cannot drop them
      When a client sends response_format json_object toward anthropic or bedrock, or logprobs toward anthropic or bedrock, or legacy functions, or tool_choice allowed_tools, or reasoning_effort toward a Bedrock family with no reasoning mapping
      Then the gateway responds 400 unsupported_parameter regardless of drop_tuning_params
      And the message explains the functional dependency

    @unit
    Scenario: a named tool_choice must reference a tool in the request
      When tool_choice names a function absent from tools on a translated lane
      Then the gateway refuses with the missing name instead of letting the provider fail downstream

    @unit
    Scenario: top_p with temperature is dropped visibly on Anthropic models
      When a client sends both temperature and top_p toward an Anthropic model on the anthropic or bedrock lane
      Then top_p is dropped with a signal and temperature wins
      And strict mode refuses the combination instead
      # Verified live: Anthropic models hard-400 the pair ("temperature and
      # top_p cannot both be specified"), so a faithful both-params mapping
      # does not exist; the previous behavior was the same drop, silent.

    @unit
    Scenario: a thinking-exhausted cap yields finish_reason length, not an empty 200
      Given a gemini request whose thinking consumes the whole completion cap
      When the provider answers with no content parts
      Then the response carries one choice with finish_reason "length" and empty content
      And usage stays intact
      # Previously: HTTP 200 with choices null, usage billed, no signal.

    @unit
    Scenario: the managed Bedrock endpoint maps reasoning and json_schema like public bedrock
      When a request with reasoning_effort or response_format json_schema dispatches over the Bedrock VPCE path
      Then additionalModelRequestFields carries the same thinking and output_config shapes bifrost's bedrock translator emits
      And no output cap the caller never sent is force-set

    @unit
    Scenario: Claude 5 models take a thinking level in the form they accept
      Given a Claude 5 model on Anthropic, Bedrock with or without a private endpoint, Vertex AI or Azure
      When a chat, Responses or Messages request asks for a reasoning effort or a thinking budget
      Then the model gets adaptive thinking, beside any JSON schema and tools
      And it gets that effort, on every provider but Vertex AI
      And it is not forced to call the schema tool while it thinks
      And a budget is left out, because these models refuse one
      And a Claude 4 model gets the same request as before

    @unit
    Scenario: A thinking level that does not reach Claude on Vertex AI is reported
      Given a Claude 5 model on Vertex AI whose effort Bifrost takes out of the request
      When a chat, Responses or Messages request asks for a reasoning effort
      Then the model thinks at its default level, and the effort is named on X-LangWatch-Params-Dropped
      And a chat or Responses request with drop_tuning_params false is refused with 400 unsupported_parameter

    @unit
    Scenario: A Messages request keeps its effort on the Anthropic API without streaming
      Given Opus 5.5, Sonnet 5.5 or Haiku 5.5 on the Anthropic API
      When a Messages request without streaming sets output_config.effort
      Then Anthropic receives that effort, as it does when the request streams
      And the caller gets Anthropic's own answer and its token counts
      And nothing is named on X-LangWatch-Params-Dropped
      And the body and beta headers are the ones the same call carries to Sonnet 5.5, with only the model changed
      And Opus 4.7, Sonnet 4.6 and Opus 4.5 keep their effort, streamed or not

    @unit
    Scenario: Thinking cannot be turned off on a Claude model that always thinks
      When a client sends reasoning_effort none toward Opus 5.5
      Then the gateway responds 400 unsupported_parameter and names "low" as the least thinking
      And a model that can go without thinking is told not to think

    @unit
    Scenario: A remark beside the schema does not lose the answer of an older Claude that thinks
      Given a Claude 4 model that thinks, on Bedrock without a private endpoint
      When it writes a sentence beside the JSON the caller's schema asks for
      Then the JSON is the answer, and the request is not changed for it

    @unit
    Scenario: A rule the schema tool cannot hold is told to the model
      Given a Claude 5 model that is asked, not forced, to call the schema tool
      When the caller's schema has a rule the tool cannot hold, such as a least number of properties or an enum of objects
      Then the request is sent, and the model is told that rule beside the instruction to call the tool

    @live
    Scenario Outline: client cap verifiably bounds output on the anthropic and bedrock lanes
      When a client POSTs /v1/chat/completions toward <provider> with <cap_field> 16 asking for a long answer, <mode>
      Then the response carries usage.completion_tokens <= 16
      And the finish reason is "length"

      Examples:
        | provider  | cap_field             | mode      |
        | anthropic | max_tokens            | sync      |
        | anthropic | max_tokens            | streaming |
        | anthropic | max_completion_tokens | sync      |
        | anthropic | max_completion_tokens | streaming |
        | bedrock   | max_tokens            | sync      |
        | bedrock   | max_tokens            | streaming |
        | bedrock   | max_completion_tokens | sync      |
        | bedrock   | max_completion_tokens | streaming |
