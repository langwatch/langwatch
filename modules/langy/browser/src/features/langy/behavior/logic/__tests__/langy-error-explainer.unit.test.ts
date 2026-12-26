import { describe, expect, it } from "vitest";

import {
  explainLangyError,
  isLangyConversationPending,
  isStaleLangyHistoryRead,
  KNOWN_LANGY_ERROR_KINDS,
  LANGY_CONVERSATION_PENDING_GRACE_MS,
  type LangyDomainError,
  readLangyStreamError,
  resolveLiveTurnError,
} from "../langy-error-explainer.ts";

/**
 * The kind list is the contract between the worker's turn classifier (the Langy server
 * turn-error contract) and the copy the browser renders.
 */

function domain(overrides: Partial<LangyDomainError>): LangyDomainError {
  return { code: "unknown", httpStatus: 500, meta: {}, retryable: false, ...overrides };
}

describe("KNOWN_LANGY_ERROR_KINDS", () => {
  it("pins the exact set of handled Langy error kinds", () => {
    expect([...KNOWN_LANGY_ERROR_KINDS]).toEqual([
      "langy_conversation_not_found",
      "langy_conversation_not_owned",
      "langy_agent_unavailable",
      "langy_agent_at_capacity",
      "langy_agent_session_lost",
      "langy_turn_timeout",
      "langy_turn_idle",
      "langy_worker_restarting",
      // The manager tried to start a worker and it never came up. This was
      // landing in `unknown` — a failure we can name exactly, shown to the user
      // as "Something went wrong" plus a trace id.
      "langy_worker_spawn_failed",
      // The worker stopped mid-reply and the control plane exhausted its recovery
      // — a FINAL state, not a client auto-retry.
      "langy_worker_stopped",
      // The worker finished but its answer never reached the control plane.
      "langy_turn_result_undelivered",
      // The agent itself reported the turn failed (its LLM call was rejected)
      // — the worker is fine, the reply failed. Terminal with a manual retry.
      "langy_agent_errored",
      // Raised from the TOOL STREAM (the agent reached for `gh` with no token),
      // never from the model's prose. Produced by the manager's GitHub gate
      // (services/langyagent/app/githubgate.go); the command grammar lives in
      // server/app-layer/langy/execution/githubCommand.ts.
      "langy_github_not_connected",
      // Same gate, credentialed variant: the app installation doesn't cover the
      // repository the agent reached for (the clone/push 404'd).
      "langy_github_repo_not_accessible",
      // Turn-START rejections from the control plane (LangyTurnService), reaching
      // the browser as coded TRPCErrors from the create/continue mutations.
      "langy_model_not_configured",
      "langy_model_not_allowed",
      // Refusals that answer the same way every time: no retry action.
      "langy_agent_not_configured",
      "langy_not_enabled",
      "langy_skill_not_available",
      "langy_dispatch_rejected",
      "langy_egress_misconfigured",
      "langy_insufficient_scope",
      "langy_turn_in_progress",
      // A turn on an aggregate project, refused before anything is written
      // with the shared read-only refusal.
      "aggregate_project_is_read_only",
      // Sending faster than the per-user limit allows: without an entry here it
      // fell into the generic default, which tells a throttled user Langy is
      // broken and offers a retry into the same limit.
      "langy_rate_limited",
      // Codex (sign-in-with-OpenAI): dead OAuth session / ChatGPT plan limit,
      // promoted off the agent-errored reason chain by exact reason code.
      "langy_codex_session_expired",
      "langy_codex_plan_limit",
      "langy_model_unavailable",
    ]);
  });

  it("has bespoke copy for every known kind — none falls through to the generic default", () => {
    const generic = explainLangyError(domain({ code: "some_new_kind" }));

    for (const kind of KNOWN_LANGY_ERROR_KINDS) {
      const presentation = explainLangyError(domain({ code: kind }));
      expect(presentation.kind).toBe(kind);
      expect(presentation.title).not.toBe(generic.title);
      expect(presentation.description.length).toBeGreaterThan(0);
    }
  });
});

describe("explainLangyError", () => {
  describe("given an agent failure whose reason chain carries a dead codex session", () => {
    describe("when the failure is explained", () => {
      it("promotes to the session-expired card with the sign-in action", () => {
        const presentation = explainLangyError(
          domain({
            code: "langy_agent_errored",
            reasons: [
              {
                kind: "provider_error",
                reasons: [{ kind: "codex_session_expired" }],
              },
            ],
          }),
        );
        expect(presentation.kind).toBe("langy_codex_session_expired");
        expect(presentation.title).toBe("Your OpenAI session expired");
        expect(presentation.action).toEqual({
          label: "Sign in to Codex",
          kind: "reconnect-codex",
        });
      });
    });
  });

  describe("given an agent failure whose reason chain carries the plan limit", () => {
    describe("when the failure is explained", () => {
      it("promotes to the plan-limit card suggesting another model", () => {
        const presentation = explainLangyError(
          domain({
            code: "langy_agent_errored",
            reasons: [{ kind: "usage_limit_reached" }],
          }),
        );
        expect(presentation.kind).toBe("langy_codex_plan_limit");
        // The registry's words, not a second authoring at the call site.
        expect(presentation.title).toBe("You've reached your OpenAI plan's limit");
        expect(presentation.action).toEqual({
          label: "Try again",
          kind: "retry",
        });
      });
    });
  });

  describe("given an agent failure the model provider rate-limited", () => {
    describe("when the failure is explained", () => {
      /** @scenario A rate-limited model reads as the provider being busy */
      it("says the provider is rate-limiting and to wait, not that Langy broke", () => {
        const presentation = explainLangyError(
          domain({
            code: "langy_agent_errored",
            reasons: [
              {
                kind: "provider_error",
                reasons: [{ kind: "upstream_rate_limited" }],
              },
            ],
          }),
        );

        expect(presentation.kind).toBe("llm_upstream_error");
        expect(presentation.description).toBe(
          "The model provider is rate-limiting this model right now. Wait a minute and send your message again, or pick a model with more room.",
        );
        expect(presentation.action).toEqual({
          label: "Try again",
          kind: "retry",
        });
      });

      /** @scenario A rate limit filed under the provider's own code reads the same way */
      it("reads the provider's own rate limit code as the provider rate limiting, with no status reason", () => {
        const presentation = explainLangyError(
          domain({
            code: "langy_agent_errored",
            reasons: [
              {
                kind: "llm_upstream_error",
                meta: { http_status: 429, provider: "azure", body_kind: "json" },
                reasons: [{ kind: "rate_limit_exceeded" }],
              },
            ],
          }),
        );

        expect(presentation.kind).toBe("llm_upstream_error");
        expect(presentation.description).toBe(
          "The model provider is rate-limiting this model right now. Wait a minute and send your message again, or pick a model with more room.",
        );
        expect(presentation.action).toEqual({ label: "Try again", kind: "retry" });
      });

      /** @scenario A model the provider refuses to this key reads as a credential to check */
      it("reads a Bedrock access_denied as the provider refusing the key, and offers the settings", () => {
        // The chain a guided-onboarding turn on Bedrock recorded: the key had
        // no access to the model and Bedrock answered 403 access_denied.
        const presentation = explainLangyError(
          domain({
            code: "langy_agent_errored",
            reasons: [
              {
                kind: "llm_upstream_error",
                meta: {
                  http_status: 403,
                  provider: "bedrock",
                  body_kind: "json",
                },
                reasons: [{ kind: "access_denied" }],
              },
            ],
          }),
        );

        expect(presentation.title).toBe("This provider rejected the API key");

        expect(presentation.kind).toBe("llm_upstream_error");
        expect(presentation.title).toBe("This provider rejected the API key");
        expect(presentation.description).toBe(
          "The model provider refused this key or its permissions for this model. Check the credential configured for it and that it has access to the model, or pick a different model.",
        );
        expect(presentation.action).toEqual({
          label: "Configure model",
          kind: "configure-model",
        });
      });

      /** @scenario A refused credential in a dialect the client does not know still reads as a credential to check */
      it.each([
        // A wrong AWS secret, by Bedrock's own exception name.
        [[{ kind: "InvalidSignatureException" }]],
        [[{ kind: "UnrecognizedClientException" }]],
        // A discriminant no list names, with the status reason beside it.
        [[{ kind: "SomeFutureAuthException" }, { kind: "upstream_forbidden" }]],
        [[{ kind: "invalid_request_error" }, { kind: "upstream_unauthorized" }]],
      ])("reads %j as the provider refusing the key, and offers the settings", (reasons) => {
        const presentation = explainLangyError(
          domain({
            code: "langy_agent_errored",
            reasons: [
              {
                kind: "llm_upstream_error",
                meta: { http_status: 403, provider: "bedrock" },
                reasons,
              },
            ],
          }),
        );

        expect(presentation.kind).toBe("llm_upstream_error");
        expect(presentation.title).toBe("This provider rejected the API key");
        expect(presentation.description).toBe(
          "The model provider refused this key or its permissions for this model. Check the credential configured for it and that it has access to the model, or pick a different model.",
        );
        expect(presentation.action).toEqual({
          label: "Configure model",
          kind: "configure-model",
        });
      });

      /** @scenario A model the provider does not know reads as a model to check */
      it("reads a model_not_found as a model to check, and offers the settings", () => {
        const presentation = explainLangyError(
          domain({
            code: "langy_agent_errored",
            reasons: [
              {
                kind: "llm_upstream_error",
                meta: {
                  http_status: 404,
                  provider: "openai",
                  body_kind: "json",
                },
                reasons: [{ kind: "model_not_found" }],
              },
            ],
          }),
        );

        expect(presentation.kind).toBe("llm_upstream_error");
        expect(presentation.description).toBe(
          "The model provider does not serve this model to this key. Check the model name, or pick a different model.",
        );
        expect(presentation.action).toEqual({
          label: "Configure model",
          kind: "configure-model",
        });
      });

      /** @scenario A missing model behind the gateway's generic provider error still reads as a missing model */
      it("reads the gateway's generic provider error on a 404 as a model to check", () => {
        const presentation = explainLangyError(
          domain({
            code: "langy_agent_errored",
            reasons: [
              {
                kind: "llm_upstream_error",
                meta: { http_status: 404, provider: "openai-url", body_kind: "json" },
                reasons: [{ kind: "provider_error" }, { kind: "upstream_not_found" }],
              },
            ],
          }),
        );

        expect(presentation.description).toBe(
          "The model provider does not serve this model to this key. Check the model name, or pick a different model.",
        );
        expect(presentation.action).toEqual({
          label: "Configure model",
          kind: "configure-model",
        });
      });

      it("says a model Bedrock retired was retired, with another model as the way out", () => {
        const presentation = explainLangyError(
          domain({
            code: "langy_agent_errored",
            reasons: [
              {
                kind: "llm_upstream_error",
                meta: { http_status: 404, provider: "bedrock", body_kind: "json" },
                reasons: [
                  { kind: "provider_error" },
                  { kind: "upstream_not_found" },
                  { kind: "llm_provider_model_retired" },
                ],
              },
            ],
          }),
        );

        expect(presentation.title).toBe("The model provider retired this model");
        expect(presentation.description).toBe(
          "The model provider has retired this model and no longer serves it. Pick another model.",
        );
        expect(presentation.action).toEqual({
          label: "Configure model",
          kind: "configure-model",
        });
      });

      /** @scenario Any failure filed under the proxy's upstream code reads as the provider's */
      it("reads an unclassified provider code under the proxy's upstream code as the provider card", () => {
        const presentation = explainLangyError(
          domain({
            code: "langy_agent_errored",
            reasons: [
              {
                kind: "llm_upstream_error",
                meta: {
                  http_status: 400,
                  provider: "bedrock",
                  body_kind: "json",
                },
                reasons: [{ kind: "some_new_provider_code" }],
              },
            ],
          }),
        );

        expect(presentation.kind).toBe("llm_upstream_error");
        expect(presentation.title).toBe("The model provider rejected that");
        expect(presentation.action).toEqual({
          label: "Try again",
          kind: "retry",
        });
      });

      /** @scenario A request the provider refuses as invalid reads as the provider's, with another model as the way out */
      it("reads a Bedrock ValidationException as an invalid request, and offers the settings", () => {
        // The chain a Bedrock turn records once the gateway forwards the 400
        // under Bedrock's own exception name.
        const presentation = explainLangyError(
          domain({
            code: "langy_agent_errored",
            reasons: [
              {
                kind: "llm_upstream_error",
                meta: { http_status: 400, body_kind: "json" },
                reasons: [{ kind: "ValidationException" }],
              },
            ],
          }),
        );

        expect(presentation.kind).toBe("llm_upstream_error");
        expect(presentation.title).toBe("The model provider rejected that");
        expect(presentation.description).toBe(
          "The model provider refused the request as invalid, and it refuses the same request every time. Pick a different model, or share the trace with support.",
        );
        expect(presentation.action).toEqual({
          label: "Configure model",
          kind: "configure-model",
        });
      });

      /** @scenario A request the provider refuses with a plain 400 offers no retry */
      it.each([[[{ kind: "invalid_request_error" }]], [[{ kind: "upstream_bad_request" }]]])(
        "reads %j as an invalid request, and offers the settings",
        (reasons) => {
          // The chain every Anthropic turn on a Claude 5.5 model recorded while
          // the worker sent a thinking shape those models refuse.
          const presentation = explainLangyError(
            domain({
              code: "langy_agent_errored",
              reasons: [
                {
                  kind: "llm_upstream_error",
                  meta: { http_status: 400, provider: "anthropic", body_kind: "json" },
                  reasons,
                },
              ],
            }),
          );

          expect(presentation.kind).toBe("llm_upstream_error");
          expect(presentation.action).toEqual({
            label: "Configure model",
            kind: "configure-model",
          });
        },
      );

      /** @scenario A spent provider balance reads as the account to top up, with no retry */
      it("reads a spent balance as the account to top up, and offers the settings", () => {
        const presentation = explainLangyError(
          domain({
            code: "langy_agent_errored",
            reasons: [
              {
                kind: "llm_upstream_error",
                meta: { http_status: 400, provider: "anthropic", body_kind: "json" },
                reasons: [
                  { kind: "invalid_request_error" },
                  { kind: "llm_provider_out_of_credit" },
                ],
              },
            ],
          }),
        );

        expect(presentation.kind).toBe("llm_upstream_error");
        expect(presentation.title).toBe("This provider account is out of credit");
        expect(presentation.description).toBe(
          "Your account with this model provider has no allowance left. Check its billing or usage limits, or pick a model from a different provider.",
        );
        expect(presentation.action).toEqual({
          label: "Configure model",
          kind: "configure-model",
        });
      });

      /** @scenario A key the provider refuses on a 400 reads as a credential to check */
      it("reads the proxy's refused-key reason as the provider refusing the key", () => {
        const presentation = explainLangyError(
          domain({
            code: "langy_agent_errored",
            reasons: [
              {
                kind: "llm_upstream_error",
                meta: { http_status: 400, provider: "gemini", body_kind: "json" },
                reasons: [{ kind: "INVALID_ARGUMENT" }, { kind: "llm_provider_key_rejected" }],
              },
            ],
          }),
        );

        expect(presentation.title).toBe("This provider rejected the API key");
        expect(presentation.action).toEqual({
          label: "Configure model",
          kind: "configure-model",
        });
      });

      /** @scenario A failure the gateway files as the provider's reads as the provider card */
      it("reads the gateway's provider_error as the provider card", () => {
        // The chain the guided-onboarding turn on Bedrock recorded while the
        // gateway wrapped Bedrock's 400 in its own 502.
        const presentation = explainLangyError(
          domain({
            code: "langy_agent_errored",
            httpStatus: 502,
            reasons: [
              {
                kind: "provider_error",
                meta: { http_status: 502, status: 400 },
              },
            ],
          }),
        );

        expect(presentation.kind).toBe("llm_upstream_error");
        expect(presentation.title).toBe("The model provider rejected that");
        expect(presentation.action).toEqual({
          label: "Try again",
          kind: "retry",
        });
      });

      /** @scenario A provider the gateway could not reach reads as the provider being down */
      it("reads the gateway's provider_timeout as an outage", () => {
        const presentation = explainLangyError(
          domain({
            code: "langy_agent_errored",
            reasons: [{ kind: "provider_timeout" }],
          }),
        );

        expect(presentation.kind).toBe("llm_upstream_error");
        expect(presentation.description).toBe(
          "The model provider is temporarily unavailable. Try again shortly, or pick a different model.",
        );
      });

      /** @scenario A provider outage reads as the provider being down */
      it("names an outage as the provider's, and offers another model", () => {
        const presentation = explainLangyError(
          domain({
            code: "langy_agent_errored",
            reasons: [{ kind: "upstream_unavailable" }],
          }),
        );

        expect(presentation.kind).toBe("llm_upstream_error");
        expect(presentation.description).toBe(
          "The model provider is temporarily unavailable. Try again shortly, or pick a different model.",
        );
      });

      /** @scenario A dead codex session still wins over the upstream status */
      it("leaves the more specific codex card alone", () => {
        const presentation = explainLangyError(
          domain({
            code: "langy_agent_errored",
            reasons: [{ kind: "upstream_unauthorized" }, { kind: "codex_session_expired" }],
          }),
        );

        expect(presentation.kind).toBe("langy_codex_session_expired");
      });
    });
  });

  describe("given an agent failure the gateway stopped for an incomplete provider", () => {
    const gatewayReason = (meta: Record<string, unknown>) =>
      domain({
        code: "langy_agent_errored",
        httpStatus: 502,
        reasons: [{ kind: "provider_config_invalid", meta }],
      });

    describe("when the provider has no API key saved", () => {
      /** @scenario A provider with no API key saved reads as a key to add */
      it("says so, and offers the provider settings instead of a retry", () => {
        const presentation = explainLangyError(
          gatewayReason({ problem: "api_key_missing", model: "gpt-5.6-terra" }),
        );

        expect(presentation.kind).toBe("provider_config_invalid");
        expect(presentation.description).toBe(
          "This model provider is enabled with no API key saved, so the request never reached it. Add the API key in Settings → Model Providers.",
        );
        expect(presentation.action).toEqual({
          label: "Open model providers",
          kind: "configure-model",
        });
      });
    });

    describe("when the reason carries more than the client asked for", () => {
      /** @scenario The card never repeats what the gateway or the provider wrote */
      it("keeps only the enumerated problem and a model id", () => {
        const presentation = explainLangyError(
          gatewayReason({
            problem: "api_key_missing",
            model: "gpt-5.6-terra",
            message: "Incorrect API key provided: sk-proj-abc",
            provider: "openai",
            tips: ["anything"],
          }),
        );

        expect(presentation.meta).toEqual({
          problem: "api_key_missing",
          model: "gpt-5.6-terra",
        });
      });

      /** @scenario The card never repeats what the gateway or the provider wrote */
      it("drops a model that does not read as a model id", () => {
        const presentation = explainLangyError(
          gatewayReason({
            problem: "deployment_missing",
            model: "gpt <script>alert(1)</script>",
          }),
        );

        expect(presentation.meta).toEqual({ problem: "deployment_missing" });
        expect(presentation.description).toBe(
          "This model provider has no deployment mapped for that model. Add the deployment mapping in Settings → Model Providers.",
        );
      });
    });

    describe("when the reason sits beneath another one", () => {
      /** @scenario A provider with no API key saved reads as a key to add */
      it("is still found", () => {
        const presentation = explainLangyError(
          domain({
            code: "langy_agent_errored",
            reasons: [
              {
                kind: "chain_exhausted",
                reasons: [
                  {
                    kind: "provider_config_invalid",
                    meta: { problem: "endpoint_missing" },
                  },
                ],
              },
            ],
          }),
        );

        expect(presentation.kind).toBe("provider_config_invalid");
        expect(presentation.description).toContain("no endpoint URL saved");
      });
    });
  });

  describe("given a provider refusal the same request will repeat", () => {
    /** @scenario "A model the endpoint has no deployment of says so" */
    it.each(["DeploymentNotFound", "unsupported_parameter", "unsupported_value"])(
      "offers the model settings and no retry for a %s refusal",
      (kind) => {
        const presentation = explainLangyError(
          domain({
            code: "langy_agent_errored",
            reasons: [{ kind: "llm_upstream_error", reasons: [{ kind }] }],
          }),
        );
        expect(presentation.action).toEqual({
          label: "Configure model",
          kind: "configure-model",
        });
      },
    );
  });
  describe("given an agent failure whose model no provider serves", () => {
    describe("when the failure is explained", () => {
      /** @scenario A model with no provider connected reads as a model to change */
      it("names the model as the thing to change, and offers the settings", () => {
        const presentation = explainLangyError(
          domain({
            code: "langy_agent_errored",
            reasons: [{ kind: "model_provider_not_bound" }],
          }),
        );

        expect(presentation.kind).toBe("langy_model_unavailable");
        expect(presentation.description).toBe(
          "The model chosen for Langy has no provider connected in this project. Pick another model, or connect its provider in model settings.",
        );
        expect(presentation.action).toEqual({
          label: "Configure model",
          kind: "configure-model",
        });
      });

      /** @scenario A disabled provider reads the same way */
      it("reads the same for a provider that is switched off", () => {
        const presentation = explainLangyError(
          domain({
            code: "langy_agent_errored",
            reasons: [{ kind: "model_provider_disabled" }],
          }),
        );

        expect(presentation.kind).toBe("langy_model_unavailable");
        expect(presentation.description).toBe(
          "The model chosen for Langy has no provider connected in this project. Pick another model, or connect its provider in model settings.",
        );
      });
    });
  });

  describe("given an agent failure an AI gateway spending limit refused", () => {
    const budgetReason = {
      kind: "budget_exceeded",
      meta: {
        budget_id: "budget_1",
        budget_scope: "team",
        budget_window: "month",
        http_status: 402,
        message: "The team spending limit (per month) for this request has been reached.",
      },
    };

    describe("when the failure is explained", () => {
      /** @scenario A spending limit reads as the limit, not as a failed reply */
      it("names whose limit ran out, when it resets and who raises it, with no retry", () => {
        const presentation = explainLangyError(
          domain({
            code: "langy_agent_errored",
            httpStatus: 502,
            reasons: [budgetReason],
          }),
        );

        expect(presentation.kind).toBe("budget_exceeded");
        expect(presentation.title).toBe("Your team's monthly AI spending limit is reached");
        expect(presentation.description).toBe(
          "Requests are blocked until its monthly window resets. An admin can raise it in AI Gateway budgets.",
        );
        expect(presentation.action).toEqual({ label: "View budgets", kind: "open-budgets" });
        expect(presentation.meta).toEqual({ budget_scope: "team", budget_window: "month" });
      });

      /** @scenario A spending limit reads as the limit, not as a failed reply */
      it("finds the budget reason at any depth of the chain", () => {
        const presentation = explainLangyError(
          domain({
            code: "langy_agent_errored",
            reasons: [{ kind: "agent_error", reasons: [budgetReason] }],
          }),
        );

        expect(presentation.kind).toBe("budget_exceeded");
        expect(presentation.action?.kind).toBe("open-budgets");
      });

      /** @scenario A spending limit reads as the limit, not as a failed reply */
      it("names a project's daily limit by its own scope and window", () => {
        const presentation = explainLangyError(
          domain({
            code: "langy_agent_errored",
            reasons: [
              { kind: "budget_exceeded", meta: { budget_scope: "project", budget_window: "day" } },
            ],
          }),
        );

        expect(presentation.title).toBe("This project's daily AI spending limit is reached");
        expect(presentation.description).toContain("daily window resets");
      });
    });

    describe("when the budget named no scope or window", () => {
      /** @scenario A spending limit with no named scope still reads as a spending limit */
      it("keeps the plain spending-limit card, still without a retry", () => {
        const presentation = explainLangyError(
          domain({
            code: "langy_agent_errored",
            reasons: [{ kind: "budget_exceeded", meta: { budget_scope: "constructor" } }],
          }),
        );

        expect(presentation.kind).toBe("budget_exceeded");
        expect(presentation.title).toBe("Your AI spending limit is reached");
        expect(presentation.description).toBe(
          "Requests are blocked until the limit is raised. An admin can raise it in AI Gateway budgets.",
        );
        expect(presentation.action?.kind).toBe("open-budgets");
      });
    });
  });

  describe("given an agent failure with unrelated reasons", () => {
    describe("when the failure is explained", () => {
      it("keeps the generic reply-failed card", () => {
        const presentation = explainLangyError(
          domain({
            code: "langy_agent_errored",
            reasons: [{ kind: "rate_limited" }],
          }),
        );
        expect(presentation.kind).toBe("langy_agent_errored");
      });
    });
  });

  describe("given a model outside the project's Langy allowlist", () => {
    describe("when the refusal is explained", () => {
      it("keeps the allowlist refusal on the settings action", () => {
        const presentation = explainLangyError(
          domain({
            code: "langy_model_not_allowed",
            meta: { model: "evil/model" },
          }),
        );

        expect(presentation.title).toBe("That model isn't available here");
        expect(presentation.action).toEqual({
          label: "Configure model",
          kind: "configure-model",
        });
      });
    });
  });

  describe("given an agent failure whose reason chain carries the provider's message", () => {
    describe("when the failure is explained", () => {
      /** @scenario A rejected model call never recites the provider's own message */
      it("keeps the provider's sentence off the card", () => {
        // This test asserted the OPPOSITE until the leak was found, on the reasoning
        // that a provider's error body is written for its caller and is therefore safe
        // to show.
        const providerMessage =
          "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.";
        const presentation = explainLangyError(
          domain({
            code: "langy_agent_errored",
            reasons: [
              {
                kind: "llm_upstream_error",
                meta: { message: providerMessage, http_status: 400 },
              },
            ],
          }),
        );

        // A failure under the proxy's upstream code is the provider's, so it
        // reads as the provider card, in words written here.
        expect(presentation.kind).toBe("llm_upstream_error");
        expect(presentation.title).toBe("The model provider rejected that");
        expect(presentation.description).not.toContain("credit balance");
        expect(presentation.description).toBe("Try again, or pick a different model.");
        expect(presentation.action).toEqual({
          label: "Try again",
          kind: "retry",
        });
      });

      it("keeps a NESTED reason's message off the card too", () => {
        const presentation = explainLangyError(
          domain({
            code: "langy_agent_errored",
            reasons: [
              {
                kind: "provider_error",
                reasons: [
                  {
                    kind: "llm_upstream_error",
                    meta: { message: "model overloaded" },
                  },
                ],
              },
            ],
          }),
        );
        expect(presentation.description).not.toContain("model overloaded");
      });
    });
  });

  describe("given an agent failure whose reason chain names an out-of-allowance provider", () => {
    describe("when the failure is explained", () => {
      /** @scenario An out-of-allowance model call is promoted by reason code, not by message */
      it.each(["insufficient_quota", "billing_hard_limit_reached"])(
        "promotes %s to the plan-limit card",
        (reasonCode) => {
          // The meaning the old relay carried — "you have nothing left to spend" —
          // survives as a discriminant rather than as the provider's sentence.
          const presentation = explainLangyError(
            domain({
              code: "langy_agent_errored",
              reasons: [
                {
                  kind: "llm_upstream_error",
                  reasons: [{ kind: reasonCode }],
                  meta: { message: "You exceeded your current quota." },
                },
              ],
            }),
          );

          expect(presentation.kind).toBe("langy_codex_plan_limit");
          expect(presentation.title).toBe("You've reached your OpenAI plan's limit");
          expect(presentation.description).not.toContain("current quota");
        },
      );
    });
  });

  describe("given an agent failure with no captured cause", () => {
    describe("when the failure is explained", () => {
      it("keeps the stock reply-failed copy", () => {
        const presentation = explainLangyError(domain({ code: "langy_agent_errored" }));
        expect(presentation.description).toBe(
          "Langy hit an error while writing this reply. Your message is safe — try again.",
        );
      });

      /** @scenario "A failed reply with no recorded cause does not claim an upstream rejection" */
      it("offers a retry and claims no upstream rejection", () => {
        const presentation = explainLangyError(
          domain({ code: "langy_agent_errored", httpStatus: 502, retryable: true, reasons: [] }),
        );
        expect(presentation.kind).toBe("langy_agent_errored");
        expect(presentation.action).toEqual({ label: "Try again", kind: "retry" });
        expect(`${presentation.title} ${presentation.description}`).not.toMatch(/upstream/i);
      });
    });
  });

  describe("given the turn stopped because GitHub is not connected", () => {
    /** @scenario "Langy reaches for GitHub and the user has not connected it" */
    /** @scenario "Org without an installation gets a connect card, not an error" */
    it("suppresses the red card and offers the connect-github action", () => {
      // The panel keys on exactly this shape (render suppress + connect-github)
      // to draw the install card in the message flow and re-drive the turn once
      // the app is installed — see LangyPanel's needsGithubConnect.
      const presentation = explainLangyError(
        domain({ code: "langy_github_not_connected", httpStatus: 409 }),
      );

      expect(presentation.render).toBe("suppress");
      expect(presentation.action?.kind).toBe("connect-github");
    });
  });

  describe("given a turn refused because the project is an aggregate", () => {
    /** @scenario "Langy refuses to start on an aggregate with the read-only refusal" */
    it("renders the read-only card with no retry", () => {
      // Refused every time while the project is an aggregate, so a "Try again"
      // could never work; the copy says where the change belongs instead.
      const presentation = explainLangyError(
        domain({ code: "aggregate_project_is_read_only", httpStatus: 403 }),
      );

      expect(presentation.render).toBe("card");
      expect(presentation.title).toBe("Data can't be added to this project");
      expect(presentation.action).toBeUndefined();
    });
  });

  describe("given the app installation does not cover the repository", () => {
    it("renders a card pointing at granting the app access, with no retry", () => {
      // Deterministic 404 — retrying is useless until a human grants access, so
      // there is deliberately NO action; the description says where to fix it.
      const presentation = explainLangyError(
        domain({ code: "langy_github_repo_not_accessible", httpStatus: 409 }),
      );

      expect(presentation.render).toBe("card");
      expect(presentation.action).toBeUndefined();
      expect(presentation.description).toContain("Integrations");
    });
  });

  describe("given a turn that failed because every Langy slot was taken", () => {
    it("says Langy is busy and offers a retry", () => {
      const presentation = explainLangyError(
        domain({ code: "langy_agent_at_capacity", httpStatus: 429 }),
      );

      expect(presentation.title).toBe("Langy is busy right now");
      expect(presentation.description).toContain("try again");
      expect(presentation.render).toBe("card");
      expect(presentation.action).toEqual({
        label: "Try again",
        kind: "retry",
      });
    });
  });

  describe("given a turn that ran out of time", () => {
    it("says the work so far is kept and asks for a follow-up instead of a rerun", () => {
      const presentation = explainLangyError(
        domain({
          code: "langy_turn_timeout",
          httpStatus: 504,
          meta: { timeoutMs: 120_000 },
        }),
      );

      expect(presentation.title).toBe("Langy hit its time limit");
      expect(presentation.description).toContain("kept");
      expect(presentation.description).toContain("follow-up");
      expect(presentation.description).not.toContain("time range");
      expect(presentation.action).toBeUndefined();
      expect(presentation.meta).toEqual({ timeoutMs: 120_000 });
    });
  });

  describe("given a turn the idle watchdog stopped", () => {
    it("says the reply went quiet, keeps the work so far and asks for a follow-up", () => {
      const presentation = explainLangyError(domain({ code: "langy_turn_idle", httpStatus: 504 }));

      expect(presentation.title).toBe("Langy stopped responding");
      expect(presentation.description).toContain("kept");
      expect(presentation.description).toContain("follow-up");
      expect(presentation.action).toBeUndefined();
    });
  });

  describe("given the agent could not be reached", () => {
    it("says Langy is unavailable and carries the status through as meta", () => {
      const presentation = explainLangyError(
        domain({
          code: "langy_agent_unavailable",
          httpStatus: 503,
          meta: { status: 503 },
        }),
      );

      expect(presentation.title).toBe("Langy is unavailable");
      expect(presentation.description).toContain("safe");
      expect(presentation.meta).toEqual({ status: 503 });
      expect(presentation.action?.kind).toBe("retry");
    });
  });

  describe("given the worker restarted mid-turn", () => {
    it("says Langy restarted and asks the user to send it again", () => {
      const presentation = explainLangyError(
        domain({ code: "langy_worker_restarting", httpStatus: 503 }),
      );

      expect(presentation.title).toBe("Langy restarted");
      expect(presentation.description).toContain("send your message again");
      expect(presentation.action?.kind).toBe("retry");
    });
  });

  describe("given the worker stopped mid-reply", () => {
    /** @scenario "The worker stops mid-reply and Langy shows a final, specific error" */
    it("names the stop specifically and offers a manual retry", () => {
      const presentation = explainLangyError(
        domain({ code: "langy_worker_stopped", httpStatus: 503 }),
      );

      expect(presentation.title).toBe("Langy stopped mid-reply");
      expect(presentation.description).toContain("safe");
      expect(presentation.render).toBe("card");
      expect(presentation.action).toEqual({
        label: "Try again",
        kind: "retry",
      });
    });
  });

  describe("given the agent's session vanished", () => {
    it("explains the conversation dropped and asks the user to resend", () => {
      const presentation = explainLangyError(
        domain({ code: "langy_agent_session_lost", httpStatus: 410 }),
      );

      expect(presentation.title).toBe("Langy lost its place");
      expect(presentation.action?.kind).toBe("retry");
    });
  });

  describe("given the project has no model configured for Langy", () => {
    it("offers the configure-model action instead of a dead retry", () => {
      const presentation = explainLangyError(
        domain({ code: "langy_model_not_configured", httpStatus: 409 }),
      );

      expect(presentation.title).toBe("Choose a model for Langy");
      expect(presentation.action?.kind).toBe("configure-model");
      expect(presentation.render).toBe("card");
    });
  });

  describe("given a turn is already streaming for the conversation", () => {
    it("tells the user to wait, offers no retry, and rides above the composer", () => {
      const presentation = explainLangyError(
        domain({ code: "langy_turn_in_progress", httpStatus: 409 }),
      );

      expect(presentation.title).toBe("Langy is still replying");
      expect(presentation.action).toBeUndefined();
      // A wait, not a turn failure: a dismissable notice attached above the
      // composer that keeps the user's draft — not a red history card (ADR-078).
      expect(presentation.render).toBe("composer-notice");
    });
  });

  describe("given the sender tripped the per-user message limit", () => {
    describe("when the refusal is explained", () => {
      it("asks for patience without a retry, and never claims Langy is broken", () => {
        const generic = explainLangyError(domain({ code: "some_new_kind" }));
        const presentation = explainLangyError(
          domain({
            code: "langy_rate_limited",
            httpStatus: 429,
            // The server puts its sentence here because `serialize()` drops the
            // HandledError message; before this kind had copy, that sentence
            // was the ONLY correct thing on an otherwise wrong card.
            meta: { message: "Too many messages. Please slow down." },
          }),
        );

        // The copy has to name THROTTLING, not just differ from the generic
        // card: "Something went wrong" is exactly the wrong story for a
        // message that was refused because it arrived too fast.
        expect(presentation.title).toBe("You're sending messages too quickly");
        expect(presentation.description).toContain("in a few seconds");
        // ...and it has to say the draft survived, because it does — the notice
        // rides above the composer with the message still in the box.
        expect(presentation.description).toContain("still in the box");
        expect(presentation.title).not.toBe(generic.title);
        // A retry is the one action that makes throttling worse — it spends
        // another request against the limit that just refused this one.
        expect(presentation.action).toBeUndefined();
        // A wait, not a turn failure: it rides above the composer and keeps the
        // user's draft, rather than a red card in the transcript.
        expect(presentation.render).toBe("composer-notice");
      });
    });
  });

  describe("given a genuinely unexpected failure", () => {
    it("keeps the calm generic copy and the trace id", () => {
      const presentation = explainLangyError(domain({ code: "unknown", traceId: "abc123" }));

      expect(presentation.title).toBe("Something went wrong");
      expect(presentation.traceId).toBe("abc123");
      expect(presentation.action?.kind).toBe("retry");
      expect(presentation.description).toContain("share the id below");
    });

    it("never prints `unknown` as if it were a domain code", () => {
      // The card renders `code` ungated, so setting it here put the literal
      // word "unknown" under the message — a mono line that names nothing,
      // offered to the reader as the thing to quote to support.
      const presentation = explainLangyError(domain({ code: "unknown" }));

      expect(presentation.code).toBeUndefined();
    });

    describe("when the failure carries no trace id", () => {
      it("stops at 'Try again' instead of promising details it has none of", () => {
        // An untyped browser failure (`Error("Failed to fetch")`) resolves to
        // `unknown` with no trace id, so there is nothing below the message at
        // all — and the card was still telling the reader to share it.
        const presentation = explainLangyError(domain({ code: "unknown" }));

        expect(presentation.description).not.toContain("below");
        expect(presentation.description).toContain("Try again.");
      });
    });
  });
});

describe("isStaleLangyHistoryRead", () => {
  /**
   * The panel demotes a failed history read to a one-line footnote whenever there is
   * content on screen, so a 3s poll blip mid-turn cannot wipe an answer that is still
   * streaming.
   */
  const readFailedWith = (code: string) => explainLangyError(domain({ code, httpStatus: 404 }));

  describe("given the transcript is still on screen", () => {
    describe("when the failure is one the next poll might clear", () => {
      it("demotes it to the quiet line", () => {
        expect(
          isStaleLangyHistoryRead({
            presentation: readFailedWith("clickhouse_unavailable"),
            hasContentOnScreen: true,
          }),
        ).toBe(true);
      });
    });

    describe("when the conversation is gone", () => {
      it("refuses to demote it", () => {
        // Deleted from another tab: every poll from here on answers the same
        // thing, and the engine still holds the messages. Demoted, the reader
        // goes on reading a conversation that no longer exists, with no retry
        // and no next step, forever.
        expect(
          isStaleLangyHistoryRead({
            presentation: readFailedWith("langy_conversation_not_found"),
            hasContentOnScreen: true,
          }),
        ).toBe(false);
      });
    });

    describe("when the conversation is someone else's", () => {
      it("refuses to demote it", () => {
        expect(
          isStaleLangyHistoryRead({
            presentation: readFailedWith("langy_conversation_not_owned"),
            hasContentOnScreen: true,
          }),
        ).toBe(false);
      });
    });
  });

  describe("given nothing is on screen to protect", () => {
    describe("when even a transient failure arrives", () => {
      it("lets it own the column", () => {
        expect(
          isStaleLangyHistoryRead({
            presentation: readFailedWith("clickhouse_unavailable"),
            hasContentOnScreen: false,
          }),
        ).toBe(false);
      });
    });
  });

  describe("given the read succeeded", () => {
    describe("when there is no failure to explain at all", () => {
      it("has nothing to say", () => {
        expect(
          isStaleLangyHistoryRead({
            presentation: null,
            hasContentOnScreen: true,
          }),
        ).toBe(false);
      });
    });
  });
});

describe("readLangyStreamError", () => {
  describe("given the classified error the worker writes onto the stream", () => {
    it("parses kind, meta, status and trace id", () => {
      const parsed = readLangyStreamError(
        JSON.stringify({
          code: "langy_agent_at_capacity",
          meta: {},
          traceId: "t-1",
          spanId: "s-1",
          httpStatus: 429,
          reasons: [],
        }),
      );

      expect(parsed).toEqual({
        code: "langy_agent_at_capacity",
        httpStatus: 429,
        meta: {},
        traceId: "t-1",
        reasons: undefined,
        retryable: false,
      });
    });
  });

  describe("given a legacy plain-string error", () => {
    it("returns null so the caller can fall back", () => {
      expect(readLangyStreamError("manager responded 503")).toBeNull();
    });
  });
});

describe("resolveLiveTurnError", () => {
  const typedStreamError = JSON.stringify({
    code: "langy_agent_errored",
    httpStatus: 502,
    meta: {},
    reasons: [
      {
        kind: "llm_upstream_error",
        meta: { http_status: 429, message: "The usage limit has been reached" },
        reasons: [{ kind: "usage_limit_reached" }],
      },
    ],
  });

  describe("given the failure rode the stream's terminal entry", () => {
    describe("when the live message carries the typed payload", () => {
      it("resolves the typed domain error from it", () => {
        const domain = resolveLiveTurnError({
          error: new Error(typedStreamError),
          durableLastError: null,
        });

        expect(domain.code).toBe("langy_agent_errored");
      });
    });
  });

  describe("given a budget refusal rode the stream's terminal entry", () => {
    describe("when the live message carries the typed payload", () => {
      /** @scenario A spending limit on the live stream reads the same as after a refresh */
      it("explains it as the spending limit before any refresh", () => {
        const streamError = JSON.stringify({
          code: "langy_agent_errored",
          httpStatus: 502,
          meta: {},
          retryable: false,
          reasons: [
            {
              code: "budget_exceeded",
              kind: "budget_exceeded",
              meta: { budget_scope: "team", budget_window: "month", http_status: 402 },
            },
          ],
        });

        const domain = resolveLiveTurnError({
          error: new Error(streamError),
          durableLastError: null,
        });

        expect(explainLangyError(domain).kind).toBe("budget_exceeded");
        expect(explainLangyError(domain).action?.kind).toBe("open-budgets");
      });
    });
  });

  describe("given the live stream died with no typed payload", () => {
    describe("when the turn's failure is already on the durable record", () => {
      /** @scenario "A genuinely dead stream still names the durable failure" */
      it("reads the durable record instead of settling for unknown", () => {
        const domain = resolveLiveTurnError({
          error: new Error("SSE Error"),
          durableLastError: typedStreamError,
        });

        expect(domain.code).toBe("langy_agent_errored");
        expect(explainLangyError(domain).kind).toBe("langy_codex_plan_limit");
      });
    });

    describe("when the live message is only the code the durable record explains", () => {
      /** @scenario "A bare failure code still reads the reasons on the durable record" */
      it("reads the durable record's reasons", () => {
        const domain = resolveLiveTurnError({
          error: new Error("langy_agent_errored"),
          durableLastError: typedStreamError,
        });

        expect(explainLangyError(domain).kind).toBe("langy_codex_plan_limit");
      });
    });

    describe("when a turn-start refusal arrives over an older durable failure", () => {
      /** @scenario "A bare failure code still reads the reasons on the durable record" */
      it("keeps the live refusal", () => {
        const domain = resolveLiveTurnError({
          error: new Error("langy_agent_not_configured"),
          durableLastError: typedStreamError,
        });

        expect(domain.code).toBe("langy_agent_not_configured");
      });
    });

    describe("when the durable record is empty too", () => {
      it("falls back to unknown", () => {
        const domain = resolveLiveTurnError({
          error: new Error("SSE Error"),
          durableLastError: null,
        });

        expect(domain.code).toBe("unknown");
        // `meta` is the contract for what the card renders, not a scratchpad:
        // the raw transport message is logged by the caller instead.
        expect(domain.meta).toEqual({});
      });
    });
  });
});

describe("given the platform could not read the conversation back", () => {
  /** @scenario "A platform failure to read the conversation is never told as Langy being slow" */
  it("says the read failed in the shared words, with a retry, and never blames Langy", () => {
    const presentation = explainLangyError(
      domain({ code: "clickhouse_unavailable", httpStatus: 500 }),
    );

    expect(presentation.title).toBe("This could not be loaded right now");
    expect(presentation.description).toContain("Try again in a moment");
    expect(presentation.render).toBe("card");
    expect(presentation.action).toEqual({ label: "Try again", kind: "retry" });
    expect(`${presentation.title} ${presentation.description}`).not.toContain("Langy");
  });
});

describe("isLangyConversationPending", () => {
  /** @scenario "A conversation that was never created stops reading as one on its way" */
  it("counts a fresh not-found as the record lagging, until the grace runs out", () => {
    expect(
      isLangyConversationPending({
        code: "langy_conversation_not_found",
        unconfirmed: true,
        graceIsOver: false,
      }),
    ).toBe(true);
    expect(
      isLangyConversationPending({
        code: "langy_conversation_not_found",
        unconfirmed: true,
        graceIsOver: true,
      }),
    ).toBe(false);
  });

  it("never reads a confirmed conversation, or another failure, as lagging", () => {
    expect(
      isLangyConversationPending({
        code: "langy_conversation_not_found",
        unconfirmed: false,
        graceIsOver: false,
      }),
    ).toBe(false);
    expect(
      isLangyConversationPending({
        code: "langy_conversation_not_owned",
        unconfirmed: true,
        graceIsOver: false,
      }),
    ).toBe(false);
    expect(
      isLangyConversationPending({
        code: undefined,
        unconfirmed: true,
        graceIsOver: false,
      }),
    ).toBe(false);
  });

  it("waits twenty seconds before a missing conversation stops reading as lagging", () => {
    expect(LANGY_CONVERSATION_PENDING_GRACE_MS).toBe(20_000);
  });
});

describe("refusals no retry can change", () => {
  /** @scenario A deployment with no Langy agent says so instead of an unexpected error */
  it("names a deployment without a Langy agent and offers no retry", () => {
    const card = explainLangyError(domain({ code: "langy_agent_not_configured", httpStatus: 503 }));
    expect(card.title).toBe("Langy isn't set up on this deployment");
    expect(card.description).toContain("haven up +langy");
    expect(card.render).toBe("card");
    expect(card.action).toBeUndefined();
  });

  /** @scenario A deployment with no Langy agent says so instead of an unexpected error */
  it("reads the code off a refusal whose tRPC envelope was dropped", () => {
    const resolved = resolveLiveTurnError({
      error: new Error("langy_agent_not_configured"),
      durableLastError: null,
    });
    expect(resolved.code).toBe("langy_agent_not_configured");
  });

  /** @scenario Refusals that answer the same way every time offer no retry */
  it.each(["langy_not_enabled", "langy_skill_not_available", "langy_dispatch_rejected"])(
    "offers no retry for %s",
    (code) => {
      const card = explainLangyError(domain({ code }));
      expect(card.render).toBe("card");
      expect(card.action).toBeUndefined();
      expect(card.title).not.toBe("Langy couldn't finish that");
    },
  );
});
