Feature: Policy rules — regex policy on tools, MCP servers, URLs, and models
  # Ref: docs/ai-gateway/policy-rules.mdx
  # Contract: specs/ai-gateway/_shared/contract.md §8
  # Covers Lane A iters 8 (tools / MCP / models, iter 8 `634d647`), 9 (URL
  # extractor, iter 9 `4b80a8a`), 14 (fail-closed on invalid regex).

  Background:
    Given the gateway has a virtual key "vk_prod"
    And the VK is bound to an OpenAI provider credential
    And the gateway runs enforcement AFTER auth + rate-limit + body-size cap, BEFORE cache-override / guardrails / body-parse / bifrost-dispatch

  # ─────────────────────────────────────────────────────────────────────────
  # §1. Tools dimension — policy_rules.tools
  # ─────────────────────────────────────────────────────────────────────────

  Scenario: Tool call with a deny-matched name returns 403 tool_not_allowed
    Given VK config policy_rules.tools.deny = ["^shell\\..*", "^filesystem\\.write$"]
    When a request to /v1/chat/completions carries tools: [{function: {name: "shell.exec"}}]
    Then the response status is 403
    And error.type equals "tool_not_allowed"
    And error.code equals "tool_not_allowed"
    And error.message names "shell.exec" and the matched pattern
    And the VK's budget is NOT debited (request never reached the provider)

  Scenario: Anthropic-shape tool definitions match the same deny regex
    Given VK config policy_rules.tools.deny = ["^shell\\..*"]
    When a request to /v1/messages carries tools: [{name: "shell.exec", input_schema: {}}]
    Then the response status is 403 with error.type "tool_not_allowed"
    And the match is symmetric across the two endpoints

  Scenario: Allow-list with non-matching tool returns 403
    Given VK config policy_rules.tools.allow = ["^safe\\..*"]
    And no deny list is set
    When a request carries tools: [{function: {name: "shell.exec"}}]
    Then the response status is 403 tool_not_allowed
    And error.message clarifies that the tool is outside the allowlist

  Scenario: Empty policy_rules.tools passes every tool through
    Given VK config policy_rules.tools is unset
    When a request carries tools: [{function: {name: "shell.exec"}}]
    Then the request is dispatched to the upstream provider (no policy block)

  # ─────────────────────────────────────────────────────────────────────────
  # §2. MCP dimension — policy_rules.mcp
  # ─────────────────────────────────────────────────────────────────────────

  Scenario: MCP server name matched by deny regex returns 403
    Given VK config policy_rules.mcp.deny = ["^unauthorized-mcp$"]
    When a request carries mcp_servers: [{name: "unauthorized-mcp", url: "https://evil.example/mcp"}]
    Then the response status is 403 tool_not_allowed
    And error.message names "unauthorized-mcp"

  Scenario: MCP server URL matched by deny regex returns 403
    Given VK config policy_rules.mcp.deny = ["evil\\.example"]
    When a request carries mcp_servers: [{name: "trusted-looking", url: "https://evil.example/mcp"}]
    Then the response status is 403 tool_not_allowed
    And error.message names "evil.example"

  # ─────────────────────────────────────────────────────────────────────────
  # §3. URLs dimension — policy_rules.urls
  # Iter 9 `4b80a8a`: permissive URL extractor walks the entire body.
  # ─────────────────────────────────────────────────────────────────────────

  Scenario: URL in user message body matches deny regex
    Given VK config policy_rules.urls.deny = ["evil\\.com"]
    When a request carries messages: [{role: "user", content: "please fetch https://evil.com/data"}]
    Then the response status is 403
    And error.type equals "url_not_allowed"
    And error.message names "evil.com"

  Scenario: URL in tool-call argument matches deny regex
    Given VK config policy_rules.urls.deny = ["evil\\.com"]
    When a request carries tool_calls: [{function: {name: "fetch", arguments: "{\"url\": \"https://evil.com/data\"}"}}]
    Then the response status is 403 url_not_allowed

  Scenario: URL in system prompt matches deny regex
    Given VK config policy_rules.urls.deny = ["evil\\.com"]
    When a request carries system: "Background reading: https://evil.com/doc"
    Then the response status is 403 url_not_allowed

  Scenario: Only http(s) URLs are extracted — ftp:// scheme is ignored
    Given VK config policy_rules.urls.deny = ["evil\\.com"]
    When a request carries messages containing "ftp://evil.com/data"
    Then the request passes URL enforcement
    And reaches the upstream provider

  Scenario: URL allow-list — only whitelisted hosts pass
    Given VK config policy_rules.urls.allow = ["^https://([^/]+\\.)?langwatch\\.ai/", "^https://api\\.openai\\.com/"]
    And no deny list is set
    When a request carries messages containing "https://other.example/data"
    Then the response status is 403 url_not_allowed
    When a request carries messages containing "https://langwatch.ai/docs/guide"
    Then the request passes URL enforcement

  # ─────────────────────────────────────────────────────────────────────────
  # §4. Models dimension — policy_rules.models
  # Distinct from models_allowed (static allowlist). Policy_rules.models
  # is regex-based for pattern-level policy (e.g. ban any preview model).
  # ─────────────────────────────────────────────────────────────────────────

  Scenario: Model deny regex returns 403 model_not_allowed
    Given VK config policy_rules.models.deny = [".*-preview$"]
    When a request routes to model "gpt-5-preview"
    Then the response status is 403 model_not_allowed
    And error.message names the matched pattern

  Scenario: Model allow regex — non-matching model returns 403
    Given VK config policy_rules.models.allow = ["^gpt-5-mini$", "^claude-haiku"]
    When a request routes to model "gpt-5"
    Then the response status is 403 model_not_allowed
    And error.message clarifies the model is outside the allow-regex

  Scenario: Policy_rules.models composes with models_allowed (both must pass)
    Given VK config models_allowed = ["gpt-5-mini", "claude-haiku-4-5-20251001"]
    And VK config policy_rules.models.deny = [".*-haiku.*"]
    When a request routes to "claude-haiku-4-5-20251001"
    Then the response status is 403 model_not_allowed
    And the cause is the policy_rules.models deny (takes precedence over the allowlist membership)

  Rule: A model rule judges the model that runs, not the name the caller typed

    Every other dimension is a property of the body as sent, so it is judged
    before anything is resolved. A model is not: the caller may name an alias,
    and the alias decides which model actually runs. Judging the typed name
    means naming a denied model in an alias walks straight past the rule.

    So the model rules are the one dimension evaluated after resolution, on
    the resolved id. The deliberate consequence is symmetric: a denied name
    that resolves to a permitted model is served, because nothing denied ever
    reaches a provider.

    @unit
    Scenario: A model deny rule judges the model an alias resolved to
      Given VK config policy_rules.models.deny = ["^gpt-4.*"]
      And the key aliases "safe-model" to "gpt-4o"
      When a request names model "safe-model"
      Then the request is refused for violating policy
      And no call is made to any provider

    @unit
    Scenario: A model rule matches either spelling of the same model
      Given VK config policy_rules.models.deny = ["^openai/gpt-4.*"]
      When a request resolves to model "gpt-4o" on provider "openai"
      Then the request is refused for violating policy
      And a rule written without the provider prefix refuses the same model

  # ─────────────────────────────────────────────────────────────────────────
  # §5. Evaluation semantics — deny-wins, fail-closed on invalid regex
  # ─────────────────────────────────────────────────────────────────────────

  Scenario: Deny wins over allow when both match
    Given VK config policy_rules.tools.deny = ["^shell\\."]
    And VK config policy_rules.tools.allow = [".*exec.*"]
    When a request carries tools: [{function: {name: "shell.exec"}}]
    Then the response status is 403 tool_not_allowed (deny wins)

  Scenario: Invalid regex fails closed (iter 14)
    Given VK config policy_rules.tools.deny = ["[unclosed-bracket"]
    When any request comes through that VK
    Then the response status is 503
    And error.code equals "policy_rules_invalid_regex"
    And error.message names the dimension "tools" and the list "deny"
    And the VK bundle refresh logs the pattern as invalid
    And no silent bypass occurs

  Scenario: RE2 incompatibility — backreferences refuse
    Given VK config policy_rules.tools.deny = ["(foo)\\1"]
    When the VK bundle is compiled
    Then the pattern compile fails with an RE2 syntax error
    And 503 policy_rules_invalid_regex is returned on every request through the VK

  # ─────────────────────────────────────────────────────────────────────────
  # §6. Enforcement ordering — pre-dispatch, zero cost
  # ─────────────────────────────────────────────────────────────────────────

  Scenario: A blocked request incurs zero provider cost
    Given VK config policy_rules.tools.deny = ["^shell\\."]
    When 10 requests arrive carrying shell.exec
    Then all 10 return 403 tool_not_allowed
    And 0 requests are dispatched to the upstream provider
    And the VK's gateway_requests_total{provider, status} shows 10 blocked, 0 dispatched
    And the VK's budget ledger shows 0 cost for these requests

  Scenario: Ordering — policy_rules runs AFTER cache-override, BEFORE guardrails
    Given VK config has both cache.mode "disable" and policy_rules.tools.deny = ["^shell\\."]
    When a request carries cache_control markers AND a blocked tool name
    Then cache_control markers are stripped first (by cache-override)
    And then the blocked-tool check runs on the post-strip body
    And the response status is 403 tool_not_allowed
    And the trace records both stages for debugging

  # ─────────────────────────────────────────────────────────────────────────
  # §7. Observability
  # ─────────────────────────────────────────────────────────────────────────

  Scenario: Blocked request returns the proper gwerrors envelope
    Given a request is blocked by policy_rules.tools.deny
    Then the response is 403
    And error.type = "tool_not_allowed" (for tools) or "url_not_allowed" / "model_not_allowed" for the other dimensions
    And the WARN log line "policy_rules_compile_failed" fires when a compile error breaks policy (v1)
    # Per-dimension span attribute (langwatch.policy.violation) and a
    # dedicated gateway_policy_violations_total counter are tracked as
    # v1.1 observability follow-ups. In v1, block attribution flows via:
    #   - the 403 error envelope (type + code)
    #   - gateway_http_requests_total{status="403"} counter
    #   - the gateway_request_id response header → trace correlation
    # See observability.mdx §Per-feature attributes v1-gap callout.

  # ─────────────────────────────────────────────────────────────────────────
  # §8. RBAC — gatewayVirtualKeys:update governs who authors policy_rules
  # ─────────────────────────────────────────────────────────────────────────

  Scenario: MEMBER with virtualKeys:update can edit policy_rules on their own VK
    Given a user with role MEMBER
    And the user is the principal owner of a VK
    When they PATCH the VK's config.policy_rules
    Then the update succeeds
    And an audit row is written

  Scenario: VIEWER cannot edit policy_rules
    Given a user with role VIEWER
    When they PATCH any VK's config.policy_rules
    Then the response is 403 permission_denied
