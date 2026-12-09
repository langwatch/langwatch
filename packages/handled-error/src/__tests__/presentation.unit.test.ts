import { APP_ERROR_CODES } from "@langwatch/handled-error/app-codes";
import {
  explainHandledError,
  explainSerializedError,
  PROVIDER_CONFIG_PROBLEMS,
  UNKNOWN_ERROR_PRESENTATION,
} from "@langwatch/handled-error/presentation";
import type { HandledErrorShape } from "@langwatch/handled-error/read-handled-error";
import { describe, expect, it } from "vitest";
import { z } from "zod";

/**
 * The contract these pin is narrow but load-bearing: whatever comes off the
 * wire, a customer never reads a code slug, a server message, or a raw meta
 * dump (ADR-045 + #5984).
 */
import { goErrorCodes, nodeErrorCodes } from "../codes.generated.ts";

/** Every code the registry must cover — app + generated Go + generated node. */
const ALL_CODES = [
  ...APP_ERROR_CODES,
  ...Object.keys(goErrorCodes),
  ...Object.keys(nodeErrorCodes),
];

const shape = (overrides: Partial<HandledErrorShape> = {}): HandledErrorShape => ({
  code: "trace_not_found",
  meta: {},
  httpStatus: 404,
  fault: "customer",
  retryable: false,
  tips: [],
  docsUrl: undefined,
  traceId: undefined,
  reasons: [],
  ...overrides,
});

describe("ALL_CODES", () => {
  /**
   * `codes.generated.ts` is written by `cmd/herrgen`.
   */
  it("covers the generated code sets, not just the hand-written one", () => {
    expect(
      Object.keys(goErrorCodes).length,
      "goErrorCodes is empty — codes.generated.ts looks stale or truncated. Run `make herrgen`.",
    ).toBeGreaterThan(0);
    expect(
      Object.keys(nodeErrorCodes).length,
      "nodeErrorCodes is empty — codes.generated.ts looks stale or truncated. Run `make herrgen`.",
    ).toBeGreaterThan(0);
  });
});

describe("explainHandledError", () => {
  describe("given a code the registry knows", () => {
    /** @scenario "A recognised code is described by the registry, never by the wire" */
    it("uses the registry copy rather than anything off the wire", () => {
      const { title, description } = explainHandledError(shape({ code: "query_timeout" }));

      expect(title).toBe("This search took too long");
      expect(description).toContain("Narrow the time range");
    });

    /** @scenario "meta is read only where the client knows its shape" */
    it("reads meta only where the registry declares the shape", () => {
      const { description } = explainHandledError(
        shape({
          code: "filter_field_unknown",
          meta: { field: "trace.durationn" },
        }),
      );

      expect(description).toBe('There\'s no field called "trace.durationn".');
    });

    it("adds the hint the trace filter gave for an unknown field", () => {
      const { description } = explainHandledError(
        shape({
          code: "filter_field_unknown",
          meta: { field: "metadata.labels", hint: "Did you mean @label?" },
        }),
      );

      expect(description).toBe('There\'s no field called "metadata.labels". Did you mean @label?');
    });

    /** @scenario "meta is read only where the client knows its shape" */
    it("titles a refused test fire as not sent, its reason naming the fix", () => {
      const { title, description } = explainHandledError(
        shape({
          code: "test_fire_unavailable",
          meta: { channel: "slack", reason: "Slack no longer accepts this webhook." },
        }),
      );

      expect(title).toBe("Test message not sent");
      expect(description).toBe("Slack no longer accepts this webhook.");
    });

    /** @scenario "The refusal names the Developer seats and the minimum" */
    it("names Developer seats when a Developer seat change is refused", () => {
      const { title, description } = explainHandledError(
        shape({
          code: "seat_quantity_below_in_use",
          meta: { seat: "developer", requested: 1, minimum: 2 },
        }),
      );

      expect(title).toBe("That's too few seats");
      expect(description).toBe("Nothing changed. Choose at least 2 developer seats.");
    });

    it("keeps the full-seat wording when the refusal names no seat kind", () => {
      const { description } = explainHandledError(
        shape({ code: "seat_quantity_below_in_use", meta: { requested: 0, minimum: 1 } }),
      );

      expect(description).toBe("Nothing changed. Choose at least 1 seat.");
    });

    /** @scenario "meta is read only where the client knows its shape" */
    it("falls back cleanly when the declared meta is absent", () => {
      const { title, description } = explainHandledError(
        shape({ code: "filter_field_unknown", meta: {} }),
      );

      expect(title).toBe("Unknown filter field");
      expect(description).toBe("");
    });

    /** @scenario "The refusal names the reserved parameter the caller actually supplied" */
    it("names the granularity step when that is the parameter supplied", () => {
      const { description } = explainHandledError(
        shape({
          code: "lwql_reserved_parameter_supplied",
          meta: { parameters: ["dashboard_context_granularity_seconds"] },
        }),
      );

      expect(description).toContain("dashboard_context_granularity_seconds");
      // The bug this pins: the copy named the window pair unconditionally, so
      // a caller that sent only the step was told to remove two parameters it
      // had never sent.
      expect(description).not.toContain("dashboard_context_period_start");
      expect(description).not.toContain("dashboard_context_period_end");
    });

    /** @scenario "The refusal names the reserved parameter the caller actually supplied" */
    it("names every supplied reserved parameter, and agrees in number", () => {
      const { description } = explainHandledError(
        shape({
          code: "lwql_reserved_parameter_supplied",
          meta: {
            parameters: ["dashboard_context_period_start", "dashboard_context_period_end"],
          },
        }),
      );

      expect(description).toContain(
        "dashboard_context_period_start and dashboard_context_period_end",
      );
      expect(description).toContain("come from");
      expect(description).toContain("Remove them");
    });

    /** @scenario "The refusal names the reserved parameter the caller actually supplied" */
    it("points a supplied sources or projects name at the request field", () => {
      const { description } = explainHandledError(
        shape({
          code: "lwql_reserved_parameter_supplied",
          meta: { parameters: ["dashboard_context_sources", "dashboard_context_projects"] },
        }),
      );

      expect(description).toContain("`sources` and `projects` fields");
    });

    /** @scenario "TZ17 The wrong-type refusal says how to declare each mistyped name" */
    it("points a supplied time zone at the request's timeZone field", () => {
      const { description } = explainHandledError(
        shape({
          code: "lwql_reserved_parameter_supplied",
          meta: { parameters: ["dashboard_context_timezone"] },
        }),
      );

      expect(description).toContain("dashboard_context_timezone comes from");
      expect(description).toContain("Send the `timeZone` field of the request instead.");
    });

    /** @scenario "TZ17 The wrong-type refusal says how to declare each mistyped name" */
    it("tells a mistyped time zone alone to be a String, and nothing else", () => {
      const { description } = explainHandledError(
        shape({
          code: "lwql_reserved_parameter_type",
          meta: { parameters: ["dashboard_context_timezone"] },
        }),
      );

      expect(description).toBe(
        "Declare the time zone as String: {dashboard_context_timezone:String}, and run the query again.",
      );
    });

    /** @scenario "TZ17 The wrong-type refusal says how to declare each mistyped name" */
    it("gives a rule for each kind when a list, the time zone and a period name are mistyped", () => {
      const { description } = explainHandledError(
        shape({
          code: "lwql_reserved_parameter_type",
          meta: {
            parameters: [
              "dashboard_context_period_start",
              "dashboard_context_sources",
              "dashboard_context_timezone",
            ],
          },
        }),
      );

      expect(description).toBe(
        "Declare dashboard_context_sources as Array(String), for example " +
          "{dashboard_context_sources:Array(String)}. Declare the time zone as String: " +
          "{dashboard_context_timezone:String}. Declare period_start and period_end as DateTime, " +
          "for example {period_start:DateTime}. Then run the query again.",
      );
    });

    /** @scenario "TZ17 The wrong-type refusal says how to declare each mistyped name" */
    it("leaves the period rule out when only a list and the time zone are mistyped", () => {
      const { description } = explainHandledError(
        shape({
          code: "lwql_reserved_parameter_type",
          meta: { parameters: ["dashboard_context_projects", "dashboard_context_timezone"] },
        }),
      );

      expect(description).toContain("{dashboard_context_timezone:String}");
      expect(description).toContain("Array(String)");
      expect(description).not.toContain("period_start");
    });

    it("does not promise that a reload brings a missing project back", () => {
      const { description } = explainHandledError(shape({ code: "project_not_found" }));

      expect(description).not.toContain("Reload");
    });

    /** @scenario "meta is read only where the client knows its shape" */
    it("still says something useful when the supplied names are absent", () => {
      const { title, description } = explainHandledError(
        shape({ code: "lwql_reserved_parameter_supplied", meta: {} }),
      );

      expect(title.length).toBeGreaterThan(0);
      expect(description).toContain("Remove them from your parameters");
    });

    /** @scenario "meta is read only where the client knows its shape" */
    it("names a retention plan's numeric maximum, and falls back without it", () => {
      const named = explainHandledError(
        shape({ code: "data_retention_length_above_plan_maximum", meta: { maximumDays: 371 } }),
      );
      const bare = explainHandledError(
        shape({ code: "data_retention_length_above_plan_maximum", meta: {} }),
      );

      expect(named.description).toContain("371 days");
      expect(bare.description).toContain("Pick a shorter retention length");
    });

    /** @scenario "meta is read only where the client knows its shape" */
    it("ignores meta of the wrong type rather than rendering it", () => {
      const { description } = explainHandledError(
        shape({ code: "filter_field_unknown", meta: { field: { nope: 1 } } }),
      );

      expect(description).toBe("");
    });

    /** @scenario "A missing-model rejection is explained per the surface that raised it" */
    it.each([
      ["chat", "POST /v1/chat/completions"],
      ["messages", "POST /v1/messages"],
      ["responses", "POST /v1/responses"],
      ["embeddings", "POST /v1/embeddings"],
      ["speech", "POST /v1/audio/speech"],
      ["transcription", "multipart form"],
      ["passthrough", "Gemini request URL"],
    ])("explains where a %s request expects its model", (requestType, expected) => {
      const { description } = explainHandledError(
        shape({ code: "missing_model", meta: { request_type: requestType } }),
      );

      expect(description).toContain(expected);
    });

    /** @scenario "A missing-model rejection is explained per the surface that raised it" */
    it("uses surface-neutral missing-model copy for an unknown request type", () => {
      const { description } = explainHandledError(
        shape({
          code: "missing_model",
          meta: { request_type: "future_surface" },
        }),
      );

      expect(description).toBe("Set the model where this endpoint expects it, then try again.");
    });
  });

  describe("when a seat allowance is what ran out", () => {
    /** @scenario Running out of Lite Member seats names that allowance */
    it("names which seats ran out and the reversible way to free one", () => {
      const { description } = explainHandledError(
        shape({
          code: "resource_limit_exceeded",
          httpStatus: 403,
          meta: { limitType: "membersLite", current: 3, max: 3 },
        }),
      );

      // An admin reaching this is reconciling down to their plan, so "upgrade"
      // on its own is the one answer they came here to avoid.
      expect(description).toContain("Lite Member seats");
      expect(description).toContain("disable a membership");
      expect(description).toContain("reversible");
    });

    /** @scenario Running out of Lite Member seats names that allowance */
    it("names the full member seats when those are the ones in use", () => {
      const { description } = explainHandledError(
        shape({
          code: "resource_limit_exceeded",
          httpStatus: 403,
          meta: { limitType: "members", current: 15, max: 15 },
        }),
      );

      expect(description).toContain("full member seats");
    });

    /** @scenario The refusal copy names the cap and keeps existing items */
    it("names the cloud Free creation cap and keeps what was already created", () => {
      const { description } = explainHandledError(
        shape({
          code: "resource_limit_exceeded",
          httpStatus: 403,
          meta: { limitType: "evaluators", current: 3, max: 3 },
        }),
      );

      expect(description).toBe(
        "Your plan includes 3 custom evaluators. Upgrade to create more. Everything you already have keeps working.",
      );
    });

    /** @scenario "The run refusal tells the caller how to upgrade" */
    it("names the monthly run allowance and the upgrade for a scenario run refusal", () => {
      const { description } = explainHandledError(
        shape({
          code: "resource_limit_exceeded",
          httpStatus: 403,
          meta: { limitType: "scenarioRuns", current: 100, max: 100 },
        }),
      );

      expect(description).toContain("100 scenario runs a month");
      expect(description).toContain("Upgrade your plan");
    });

    /** @scenario The suite cap refusal names suites */
    it("names suites when the suite cap refused a template apply", () => {
      const { description } = explainHandledError(
        shape({
          code: "resource_limit_exceeded",
          httpStatus: 403,
          meta: { limitType: "scenarioSets", current: 3, max: 3, countedAs: "testSuites" },
        }),
      );

      expect(description).toBe(
        "Your plan includes 3 suites. Upgrade to create more. Everything you already have keeps working.",
      );
    });

    it("keeps the generic plan-limit line for every other allowance", () => {
      const { description } = explainHandledError(
        shape({
          code: "resource_limit_exceeded",
          httpStatus: 403,
          meta: { limitType: "messagesPerMonth" },
        }),
      );

      expect(description).toBe("Upgrade your plan to raise it.");
    });
  });

  describe("when a team would be left without an admin", () => {
    /** @scenario Refusing to leave a team without an admin names the team */
    it("names the team and the one step that clears it", () => {
      const { description } = explainHandledError(
        shape({
          code: "team_last_admin_required",
          httpStatus: 409,
          meta: { teamName: "developers" },
        }),
      );

      expect(description).toContain('"developers"');
      expect(description).toContain("Admin role");
    });

    /** @scenario Refusing to leave a team without an admin names the team */
    it("still says something useful when the team has no name to give", () => {
      const { description } = explainHandledError(
        shape({ code: "team_last_admin_required", httpStatus: 409, meta: {} }),
      );

      expect(description).toContain("This team");
      expect(description).not.toContain("undefined");
    });

    /** @scenario Being the last admin oneself is a different sentence */
    it("tells the last admin of a team to promote somebody before leaving it", () => {
      const { description } = explainHandledError(
        shape({
          code: "cannot_remove_self_as_last_admin",
          httpStatus: 409,
          meta: { teamName: "developers" },
        }),
      );

      expect(description).toContain('"developers"');
      expect(description).toContain("first");
      // Nobody can do this for them, so copy that points at somebody else is
      // pointing at the reader.
      expect(description).not.toMatch(/ask|contact|support/i);
    });

    /** @scenario A Lite Member seat that only allows Viewer says so as itself */
    it("explains that the seat is what limits the team role", () => {
      const { description } = explainHandledError(
        shape({
          code: "lite_member_viewer_only",
          httpStatus: 409,
          meta: { teamName: "developers" },
        }),
      );

      expect(description).toContain("Viewer");
      expect(description).toContain("full member seat");
    });

    /** @scenario None of these refusals reach the customer as check-your-input */
    it.each([
      "team_last_admin_required",
      "cannot_remove_self_as_last_admin",
      "lite_member_viewer_only",
    ])("does not present %s as a bad input", (code) => {
      const { title, description } = explainHandledError(
        shape({ code, httpStatus: 409, meta: {} }),
      );

      // What each of these used to read as, before they carried a code of their
      // own: the sentence the server wrote was dropped on the wire and the
      // registry had only `validation_error` left to go on.
      expect(title).not.toBe("Check your input");
      expect(description).not.toContain("Some of the values aren't valid");
    });
  });

  describe("given a cap above the contract maximum", () => {
    it("names the maximum the server sent", () => {
      const { description } = explainHandledError(
        shape({
          code: "connect_budget_above_contract_maximum",
          httpStatus: 400,
          meta: { maximumUsd: 5000 },
        }),
      );

      expect(description).toContain("The highest cap you can set is 5000.00 USD");
    });

    it("still points at LangWatch when the server sent no maximum", () => {
      const { description } = explainHandledError(
        shape({ code: "connect_budget_above_contract_maximum", httpStatus: 400 }),
      );

      expect(description).toBe("Contact LangWatch to raise the maximum.");
    });
  });

  describe("given a deployment whose dataset storage is not writable", () => {
    /** @scenario The customer reads copy written for the code */
    it("says nothing was saved and that an administrator has to act", () => {
      const { title, description } = explainHandledError(
        shape({ code: "storage_not_writable", httpStatus: 500 }),
      );

      expect(title).not.toContain("storage_not_writable");
      expect(description).toContain("Nothing was saved");
      expect(description).toContain("administrator");
      expect(description).not.toContain("S3_BUCKET_NAME");
      expect(description).not.toContain("LANGWATCH_LOCAL_STORAGE_PATH");
    });
  });

  describe("given a permission card that was already answered", () => {
    /** @scenario "A card that was already answered says which answer closed it" */
    it("names the answer that closed it, and never says Langy gave up", () => {
      const { description } = explainHandledError(
        shape({
          code: "langy_wait_expired",
          httpStatus: 410,
          meta: {
            waitId: "lwait_1",
            outcome: "answered",
            decision: "allow_pattern",
          },
        }),
      );

      expect(description).toContain("allowed this pattern for the session");
      expect(description).not.toContain("stopped waiting");
    });

    describe("when nobody answered in time", () => {
      it("still says Langy stopped waiting", () => {
        const { description } = explainHandledError(
          shape({
            code: "langy_wait_expired",
            httpStatus: 410,
            meta: { waitId: "lwait_1", outcome: "expired" },
          }),
        );

        expect(description).toContain("stopped waiting");
      });
    });
  });

  describe("given a code the registry has never seen", () => {
    /**
     * The fallback used to be `FAULT_TITLES[fault]`, which is a guess dressed
     * as a fact: `fault` defaults to `customer` server-side, so a platform
     * failure on a payload that predates the field told the customer to "check
     * your input", and a `provider` fault told them "a connected service
     * didn't respond" about their own Python error. The code is the one thing
     * we actually know, and a customer can quote it to support.
     */
    /** @scenario "An unrecognised code degrades to the code itself, not to a guess at the fault" */
    it("degrades to the code itself rather than a guess at whose fault it is", () => {
      const { title, isRegistered } = explainHandledError(
        shape({ code: "dataset_import_stalled" }),
      );

      expect(title).toBe("Dataset import stalled");
      expect(isRegistered).toBe(false);
    });

    /** @scenario "An unrecognised code degrades to the code itself, not to a guess at the fault" */
    it("says the same thing whatever the fault claims", () => {
      const titleFor = (fault: HandledErrorShape["fault"] | undefined) =>
        explainHandledError(shape({ code: "dataset_import_stalled", fault: fault ?? "customer" }))
          .title;

      expect(titleFor("provider")).toBe("Dataset import stalled");
      expect(titleFor("platform")).toBe("Dataset import stalled");
      // An older payload with no fault at all: the reader defaults it to
      // `customer`, which is exactly the case that used to read "Check your
      // input" for a failure the customer had no part in.
      expect(titleFor(undefined)).toBe("Dataset import stalled");
    });

    /** @scenario "An unrecognised code renders no prose at all" */
    it("renders nothing from meta.message for a code it has no entry for", () => {
      // The inverse of what this asserted before.
      const { description, isRegistered } = explainHandledError(
        shape({
          code: "some_future_code",
          meta: { message: "The widget is out of stock." },
        }),
      );

      expect(isRegistered).toBe(false);
      expect(description).toBe("");
    });
  });

  describe("given a failure with no code at all", () => {
    /** @scenario "An unrecognised code degrades to the code itself, not to a guess at the fault" */
    it("falls back on fault, which is then the only thing known about it", () => {
      const { title, isRegistered } = explainHandledError(shape({ code: "", fault: "platform" }));

      expect(title).toBe("Something went wrong on our end");
      expect(isRegistered).toBe(false);
    });

    it("titles a presumed platform fault as ours", () => {
      const { title } = explainHandledError(shape({ code: "", fault: "presumed_platform" }));

      expect(title).toBe("Something went wrong on our end");
    });
  });

  describe("given a mediated LLM call the gateway forwarded from a provider", () => {
    // `retryable` is stated because the serialized shape requires it: a reason
    // that omitted it would be a shape the wire never carries.
    const reason = (code: string) => ({ code, kind: code, retryable: false });

    /** @scenario "A provider-refused credential gets its own remediation copy" */
    it.each(["upstream_unauthorized", "upstream_forbidden"])(
      "explains a %s reason as a rejected credential",
      (code) => {
        const { description } = explainHandledError(
          shape({ code: "llm_upstream_error", reasons: [reason(code)] }),
        );

        expect(description).toContain("key or its permissions");
      },
    );

    /** @scenario "A provider's own access code reads as a refused credential" */
    it.each([
      "access_denied",
      "permission_denied_error",
      "authentication_error",
      "permission_error",
      "invalid_api_key",
      "AccessDeniedException",
    ])("explains the provider's own %s code as a refused credential", (code) => {
      const { description } = explainHandledError(
        shape({ code: "llm_upstream_error", reasons: [reason(code)] }),
      );

      expect(description).toBe(
        "The model provider refused this key or its permissions for this model. Check the credential configured for it and that it has access to the model, or pick a different model.",
      );
    });

    /** @scenario "A model the endpoint has no deployment of says so" */
    it("says a missing Azure deployment is not deployed on the endpoint, and names the model as the thing to change", () => {
      const presentation = explainHandledError(
        shape({ code: "llm_upstream_error", reasons: [reason("DeploymentNotFound")] }),
      );
      expect(presentation.title).toBe("This model isn't available on this provider");
      expect(presentation.description).toBe(
        "This model isn't deployed on your provider's endpoint. Pick a model you have deployed, or deploy this one and list it as a custom model in Settings, then Model Providers.",
      );
    });
    /** @scenario "A model the endpoint has no deployment of says so" */
    it.each(["upstream_not_found", "model_not_found", "not_found_error"])(
      "gives a %s reason the specific title but keeps its own description",
      (code) => {
        const presentation = explainHandledError(
          shape({ code: "llm_upstream_error", reasons: [reason(code)] }),
        );
        expect(presentation.title).toBe("This model isn't available on this provider");
        expect(presentation.description).not.toContain("deployed");
      },
    );
    /** @scenario "A setting the model does not take is not blamed on the customer's model choice" */
    it.each(["unsupported_parameter", "unsupported_value"])(
      "does not blame the customer's model choice for a %s refusal",
      (code) => {
        const presentation = explainHandledError(
          shape({ code: "llm_upstream_error", reasons: [reason(code)] }),
        );
        expect(presentation.title).toBe("This model can't take a setting Langy sent");
        expect(presentation.description).toContain("not your choice of model");
        expect(presentation.description).toContain("share the trace with support");
      },
    );
    it("keeps the generic headline for a malformed request that names no setting", () => {
      const presentation = explainHandledError(
        shape({ code: "llm_upstream_error", reasons: [reason("invalid_request_error")] }),
      );
      expect(presentation.title).toBe("The model provider rejected that");
    });
    /** @scenario "A provider that does not know the model gets its own remediation copy" */
    it.each([
      "upstream_not_found",
      "model_not_found",
      "not_found_error",
      "ResourceNotFoundException",
    ])("explains a %s reason as a model the provider does not serve", (code) => {
      const { description } = explainHandledError(
        shape({ code: "llm_upstream_error", reasons: [reason(code)] }),
      );

      expect(description).toBe(
        "The model provider does not serve this model to this key. Check the model name, or pick a different model.",
      );
    });

    /** @scenario "A provider's own access code reads as a refused credential" */
    it.each([
      "access_denied",
      "permission_denied_error",
      "authentication_error",
      "permission_error",
      "invalid_api_key",
      "AccessDeniedException",
      "InvalidSignatureException",
      "UnrecognizedClientException",
      "ExpiredTokenException",
      "InvalidClientTokenId",
      "SignatureDoesNotMatch",
      "UNAUTHENTICATED",
      "PERMISSION_DENIED",
    ])("explains the provider's own %s code as a refused credential", (code) => {
      const { title, description } = explainHandledError(
        shape({ code: "llm_upstream_error", reasons: [reason(code)] }),
      );

      expect(title).toBe("This provider rejected the API key");

      expect(description).toBe(
        "The model provider refused this key or its permissions for this model. Check the credential configured for it and that it has access to the model, or pick a different model.",
      );
    });

    /** @scenario "A plan or quota limit that resets reads as no allowance left" */
    it.each([
      "usage_limit_reached",
      "codex_plan_limit",
      "insufficient_quota",
      "billing_hard_limit_reached",
    ])("headlines the provider's %s code as no allowance left", (code) => {
      const { title } = explainHandledError(
        shape({ code: "llm_upstream_error", reasons: [reason(code)] }),
      );

      expect(title).toBe("This provider account has no allowance left");
      expect(title).not.toContain("out of credit");
    });

    /** @scenario "A plan or quota limit that resets reads as no allowance left" */
    it("keeps the allowance headline when the proxy files its out-of-credit reason beside the code", () => {
      const { title } = explainHandledError(
        shape({
          code: "llm_upstream_error",
          reasons: [reason("insufficient_quota"), reason("llm_provider_out_of_credit")],
        }),
      );

      expect(title).toBe("This provider account has no allowance left");
    });

    /** @scenario "A provider that does not know the model gets its own remediation copy" */
    it.each([
      "upstream_not_found",
      "model_not_found",
      "not_found_error",
      "ResourceNotFoundException",
    ])("explains a %s reason as a model the provider does not serve", (code) => {
      const { description } = explainHandledError(
        shape({ code: "llm_upstream_error", reasons: [reason(code)] }),
      );

      expect(description).toBe(
        "The model provider does not serve this model to this key. Check the model name, or pick a different model.",
      );
    });

    it("says a model the provider retired was retired, not that the key lacks it", () => {
      const { title, description } = explainHandledError(
        shape({
          code: "llm_upstream_error",
          reasons: [
            reason("provider_error"),
            reason("upstream_not_found"),
            reason("llm_provider_model_retired"),
          ],
        }),
      );

      expect(title).toBe("The model provider retired this model");
      expect(description).toBe(
        "The model provider has retired this model and no longer serves it. Pick another model.",
      );
    });

    it("gives a refused key one diagnosis, title and body alike, whatever else the chain holds", () => {
      const { title, description } = explainHandledError(
        shape({
          code: "llm_upstream_error",
          reasons: [reason("upstream_unauthorized"), reason("llm_provider_model_retired")],
        }),
      );

      expect(title).toBe("This provider rejected the API key");
      expect(description).toMatch(/^The model provider refused this key/);
    });

    /** @scenario "A provider rate limit gets its own remediation copy" */
    it("explains an upstream_rate_limited reason as a wait-and-retry", () => {
      const { description } = explainHandledError(
        shape({
          code: "llm_upstream_error",
          reasons: [reason("upstream_rate_limited")],
        }),
      );

      expect(description).toContain("rate-limiting");
    });

    /** @scenario "A provider rate limit gets its own remediation copy" */
    it.each(["rate_limit_exceeded", "rate_limit_error", "RESOURCE_EXHAUSTED"])(
      "explains the provider's own %s code as the same wait-and-retry",
      (code) => {
        const { description } = explainHandledError(
          shape({ code: "llm_upstream_error", reasons: [reason(code)] }),
        );

        expect(description).toContain("rate-limiting");
        expect(description).toContain("pick a model with more room");
      },
    );

    /** @scenario "A provider outage gets its own remediation copy" */
    it.each(["upstream_unavailable", "upstream_timeout"])(
      "explains a %s reason as a provider outage",
      (code) => {
        const { description } = explainHandledError(
          shape({ code: "llm_upstream_error", reasons: [reason(code)] }),
        );

        expect(description).toContain("temporarily unavailable");
      },
    );

    /** @scenario "An unrecognised upstream reason falls back to the generic retry line" */
    it("falls back to the generic line for a reason it does not classify", () => {
      const { description } = explainHandledError(
        shape({
          code: "llm_upstream_error",
          reasons: [reason("some_new_provider_code")],
        }),
      );

      expect(description).toBe("Try again, or pick a different model.");
    });
  });

  describe("given a validation error naming fields", () => {
    it("never names a field the customer can't see", () => {
      // zod flattens to the INPUT SCHEMA's keys, so every procedure's
      // `projectId` shows up. Naming it is the same leak as a code slug.
      const { description } = explainHandledError(
        shape({
          code: "validation_error",
          httpStatus: 422,
          meta: {
            fieldErrors: { projectId: ["Required"], checkId: ["Required"] },
          },
        }),
      );

      expect(description).not.toContain("projectId");
      expect(description).not.toContain("checkId");
      expect(description).toBe("Some of the values aren't valid.");
    });

    /**
     * `fieldErrors` keys come off the wire, so they reach a bare index lookup as
     * untrusted input.
     */
    it.each(["constructor", "toString", "__proto__", "hasOwnProperty"])(
      "declines %s as a field name rather than resolving it on the prototype",
      (field) => {
        const { description } = explainHandledError(
          shape({
            code: "validation_error",
            httpStatus: 422,
            meta: { fieldErrors: { [field]: ["Required"] } },
          }),
        );

        expect(description).toBe("Some of the values aren't valid.");
      },
    );

    it("declines a prototype key on the single-field code too", () => {
      const { description } = explainHandledError(
        shape({ code: "schema_failure", meta: { field: "constructor" } }),
      );

      expect(description).toBe("Some of the values aren't valid.");
    });

    it("declines a prototype key where the evaluator names its field", () => {
      const { description } = explainHandledError(
        shape({ code: "evaluator_missing_field", meta: { field: "toString" } }),
      );

      expect(description).toBe("Map all of its required fields before running it.");
    });

    it("names the model when the rejected field is the per-send modelOverride", () => {
      // The Langy composer sends the picked model as `modelOverride`; the
      // customer is looking at a model picker, so the card says "the model".
      const { title, description } = explainHandledError(
        shape({
          code: "validation_error",
          httpStatus: 422,
          meta: {
            fieldErrors: {
              modelOverride: ["modelOverride must be in 'provider/model' shape"],
            },
          },
        }),
      );

      expect(title).toBe("Check your input");
      expect(description).toBe("There's a problem with the model.");
    });

    it("names them the way the screen does, not the way the schema does", () => {
      // `slug` is the wire key; the field the user is looking at is labelled
      // "URL slug". Quoting the key back reads as a different thing entirely.
      const { title, description } = explainHandledError(
        shape({
          code: "validation_error",
          httpStatus: 422,
          meta: { fieldErrors: { name: ["Required"], slug: ["Taken"] } },
        }),
      );

      expect(title).toBe("Check your input");
      expect(description).toBe("There's a problem with the name and the URL slug.");
    });
  });

  describe("given a validation error with no field to attach", () => {
    /**
     * `unrecognized_keys` messages come from the schema, not customer input,
     * and file under `formErrors` with empty `path`.
     */
    const unrecognizedKeysMeta = () => {
      const parsed = z
        .object({ triggerId: z.string() })
        .strict()
        .safeParse({ triggerId: "trigger-1", action: "SEND_EMAIL", triggerKind: "REPORT" });
      if (parsed.success) throw new Error("Expected the strict parse to fail");
      const flat = parsed.error.flatten();
      return { fieldErrors: flat.fieldErrors, formErrors: flat.formErrors };
    };

    it("is the shape this case actually arrives in: no fields, one form-level sentence", () => {
      const meta = unrecognizedKeysMeta();

      expect(Object.keys(meta.fieldErrors)).toEqual([]);
      expect(meta.formErrors).toHaveLength(1);
    });

    /** @scenario "An unlisted key is refused without naming it to the customer" */
    it("never quotes a schema key the customer never typed", () => {
      const meta = unrecognizedKeysMeta();

      const { title, description } = explainHandledError(
        shape({ code: "validation_error", httpStatus: 422, meta }),
      );

      expect(title).toBe("Check your input");
      expect(description).toBe("Some of the values aren't valid.");
      for (const key of ["action", "triggerKind", "triggerId"]) {
        expect(description, `named the wire key ${key}`).not.toContain(key);
      }
    });

    /**
     * The blunt version of that fix — drop `formErrors` altogether — would
     * take the governance services' own complaints with it. They put the whole
     * sentence there deliberately, and it is copy LangWatch wrote.
     */
    /** @scenario "An unlisted key is refused without naming it to the customer" */
    it("still renders a form-level complaint the platform authored", () => {
      const { description } = explainHandledError(
        shape({
          code: "validation_error",
          httpStatus: 422,
          meta: { fieldErrors: {}, formErrors: ["Pick which custom role to use."] },
        }),
      );

      expect(description).toBe("Pick which custom role to use.");
    });
  });

  describe("given a node failure carrying the upstream's status", () => {
    /**
     * The engine attaches `meta.upstreamStatus` for every node code that can have one.
     * Without reading it, an expired key, a rate limit and a provider outage all read
     * identically — and only one of the three is something the customer can act on.
     */
    it.each([
      ["llm_error", 401, /API key/i],
      ["llm_error", 429, /rate limiting/i],
      ["llm_error", 402, /no credit or budget left.*gateway budget/i],
      ["llm_error", 503, /trouble/i],
      ["evaluator_error", 403, /API key/i],
      ["agent_workflow_error", 429, /rate limiting/i],
      ["custom_workflow_error", 500, /trouble/i],
    ])("tells %s at %i what to do about it", (code, status, expected) => {
      const { description } = explainHandledError(
        shape({ code, meta: { upstreamStatus: status } }),
      );

      expect(description).toMatch(expected);
    });

    it("keeps the general advice when no status came with it", () => {
      const { description } = explainHandledError(shape({ code: "llm_error" }));

      expect(description).toBe("Try again, or check the node's model configuration.");
    });
  });

  describe("given an evaluator that failed on a rejected key", () => {
    /**
     * Two producers, two spellings: the experiments-v3 mapper sets `reason:
     * "auth_failed"`, the langevals HTTP client attaches only `meta.httpStatus`.
     */
    it.each([
      ["the mapper's reason", { reason: "auth_failed" }],
      ["the HTTP client's 401", { httpStatus: 401 }],
      ["the HTTP client's 403", { httpStatus: 403 }],
    ])("points at the key for %s", (_label, meta) => {
      const { description } = explainHandledError(
        shape({ code: "evaluator_execution_error", meta }),
      );

      expect(description).toBe("Check the API key for this evaluator's model provider.");
    });

    it("says to retry for a failure that isn't about credentials", () => {
      const { description } = explainHandledError(
        shape({ code: "evaluator_execution_error", meta: { httpStatus: 502 } }),
      );

      expect(description).toBe("Try running it again.");
    });
  });

  describe("given a coded failure serialised on an event payload", () => {
    /** @scenario "A workflow node failure reaches the customer as a code, not a Go string" */
    it("explains it from the registry, not from its raw message", () => {
      // A target_result.domainError, as the engine's http_error arrives.
      const { title } = explainSerializedError({
        code: "http_error",
        kind: "http_error",
        meta: {},
        traceId: undefined,
        spanId: undefined,
        httpStatus: 502,
        fault: "provider",
        retryable: false,
        reasons: [],
      });

      expect(title).toBe("Couldn't reach the agent");
    });
  });

  describe("when checking every registered code", () => {
    it("never renders the code itself as the title", () => {
      for (const code of ALL_CODES) {
        const { title, description } = explainHandledError(shape({ code }));

        expect(title, `${code} title`).not.toContain(code);
        expect(title, `${code} title`).not.toMatch(/^[a-z0-9]+(_[a-z0-9]+)+$/);
        expect(description, `${code} description`).not.toContain(code);
      }
    });

    /** @scenario "Technical detail stops at the trace id" */
    it("never renders a value the server put in meta", () => {
      // The leak this module exists to stop can re-enter through `meta` just
      // as easily as through `message`: a machine sub-classifier
      // ("auth_failed"), a wire identifier ("projectId"), a connection string.
      // Feed every code a poisoned meta and assert none of it reaches the copy.
      const poison = {
        reason: "auth_failed",
        message: "connect ECONNREFUSED 10.0.0.4:5432",
        field: "projectId",
        query: "SELECT * FROM traces",
        syntaxError: "at line 4: unexpected token",
        recipient: "ops-oncall@internal.example",
        channel: "#platform-alerts-internal",
        upstreamHost: "clickhouse-0.internal",
        fieldErrors: { projectId: ["Required"], organizationId: ["Required"] },
      };

      /**
       * Codes allowed to echo one specific meta field, with the reason.
       */
      const ALLOWED_PER_CODE: Record<string, Set<string>> = {
        // `reason` is the sentence parameter-spec.ts wrote for this exact
        // declaration ("it is a turn field the platform sends on every
        // call"), authored here and never relayed from the SDK. The shape
        // check picks its sentence from the rule that failed rather than
        // repeating the schema's own message, which names the parameter.
        agent_parameter_invalid: new Set(["reason"]),
        // The provider's own reason for rejecting delivery is the entire
        // value of this error — "invite the bot with /invite @LangWatch".
        // Authored server-side by `explainSlackPostError`, never relayed.
        notification_delivery_error: new Set(["message"]),
        // Here `reason` is not a machine sub-classifier: it is the sentence
        // the service wrote for this exact case ("This automation has no email
        // recipients to test-fire to."), and it names WHICH piece is missing.
        // Authored by the automation service, never relayed.
        test_fire_unavailable: new Set(["reason"]),
        // Same shape: `reason` is the sentence naming WHICH piece of the alert
        // is missing ("State the severity this alert fires at."), which the
        // generic line cannot do. Authored in the automation contract's
        // errors, never relayed.
        graph_alert_incomplete: new Set(["reason"]),
        // The filter parser's own line about the author's query ("Invalid
        // filter syntax", "Too many filter conditions"). It names WHERE the
        // query went wrong, which the generic sentence cannot. Ours, and
        // clamped by `safeProse` like every other server-authored sentence
        // in the registry.
        automation_trace_filter_invalid: new Set(["reason"]),
        // `reason` is the sentence the agent test prefetch or the type check
        // wrote for this exact agent ("Only HTTP, code, workflow and connected
        // agents can be tested"). Authored in `agent-test-run.ts` and
        // `agent-test-prefetch.ts`, never relayed from an SDK or a customer.
        agent_test_refused: new Set(["reason"]),
        // The service's own line about the pattern the reader just typed
        // ("Custom secret pattern ".*" also matches ordinary text"). Ours,
        // and the pattern inside it is the reader's own input.
        data_privacy_config_invalid: new Set(["reason"]),
        // `reason` is the fixture validator's own line ("must be a list of objects", "is required
        // and has no default"), authored in the agent contract's `fillFixture`, never relayed.
        scenario_parameter_fixture_schema_invalid: new Set(["reason"]),
      };

      /**
       * Values ANY registry entry may echo, each with its reason.
       */
      const ALLOWED_ECHOES: Record<string, string> = {
        // The user typed this filter field themselves; naming it back is the
        // whole point of `filter_field_unknown`.
        field: "echoed by filter_field_unknown, and it is the user's own input",
        // The user pasted the template/config being validated, so the parser's
        // position is the only thing that makes the error actionable.
        syntaxError: "echoed by template_validation_error, from user input",
        // The user chose the destination; naming it is how they know which
        // one to fix.
        recipient: "echoed by the notification codes, chosen by the user",
        channel: "echoed by the notification codes, chosen by the user",
      };

      for (const code of ALL_CODES) {
        const { title, description } = explainHandledError(shape({ code, meta: poison }));
        const rendered = `${title} ${description}`;

        for (const [key, value] of Object.entries(poison)) {
          if (typeof value !== "string") continue;
          if (key in ALLOWED_ECHOES) continue;
          if (ALLOWED_PER_CODE[code]?.has(key)) continue;

          expect(
            rendered,
            `${code} rendered meta.${key} ("${value}") to the customer. If that ` +
              `is deliberate, add it to ALLOWED_ECHOES with the reason.`,
          ).not.toContain(value);
        }
      }
    });

    it("declines a code that resolves to an inherited property", () => {
      // `code` is untrusted. A bare index lookup finds Object.prototype
      // members, which are truthy — that reported itself as registered copy
      // and rendered a blank headline.
      for (const code of ["toString", "constructor", "hasOwnProperty"]) {
        const { title, isRegistered } = explainHandledError(shape({ code, fault: "platform" }));

        expect(isRegistered, code).toBe(false);
        expect(title.length, code).toBeGreaterThan(0);
      }
    });

    it("writes a non-empty, sentence-cased title", () => {
      for (const code of ALL_CODES) {
        const { title } = explainHandledError(shape({ code }));

        expect(title.length, `${code} title`).toBeGreaterThan(0);
        expect(title[0], `${code} title`).toBe(title[0]?.toUpperCase());
        expect(title.endsWith("."), `${code} title`).toBe(false);
      }
    });
  });
});

describe("provider_config_invalid", () => {
  const explain = (meta: Record<string, unknown>) =>
    explainHandledError(shape({ code: "provider_config_invalid", meta })).description;
  const headline = (meta: Record<string, unknown>) =>
    explainHandledError(shape({ code: "provider_config_invalid", meta })).title;

  /** @scenario "Each provider setup gap gets its own instruction" */
  it("gives each gap a headline that names the same gap as its body", () => {
    expect(headline({ problem: "api_key_missing" })).toBe("This provider has no API key saved");
    expect(headline({ problem: "endpoint_missing" })).toBe(
      "This provider has no endpoint URL saved",
    );
    expect(headline({ problem: "deployment_missing" })).toBe(
      "This provider has no deployment for that model",
    );
    expect(headline({ problem: "operation_unsupported" })).toBe(
      "This provider does not support this kind of request",
    );
  });

  it("keeps the model headline when no gap is named or the model is not served", () => {
    expect(headline({})).toBe("This provider is not set up to serve that model");
    expect(headline({ problem: "model_not_served" })).toBe(
      "This provider is not set up to serve that model",
    );
    expect(headline({ problem: "sk-not-a-problem" })).toBe(
      "This provider is not set up to serve that model",
    );
  });

  /** @scenario "Each provider setup gap gets its own instruction" */
  it("tells a provider with no API key to add the key", () => {
    expect(explain({ problem: "api_key_missing", model: "gpt-5.6-terra" })).toBe(
      "This model provider is enabled with no API key saved, so the request never reached it. Add the API key in Settings → Model Providers.",
    );
  });

  /** @scenario "Each provider setup gap gets its own instruction" */
  it("tells a provider with no endpoint to add the endpoint", () => {
    expect(explain({ problem: "endpoint_missing" })).toBe(
      "This model provider has no endpoint URL saved, so there was nowhere to send the request. Add the endpoint in Settings → Model Providers.",
    );
  });

  /** @scenario "Each provider setup gap gets its own instruction" */
  it("names the model that has no deployment", () => {
    expect(explain({ problem: "deployment_missing", model: "gpt-5.6-terra" })).toBe(
      "This model provider has no deployment mapped for gpt-5.6-terra. Add the deployment mapping in Settings → Model Providers.",
    );
  });

  /** @scenario "Each provider setup gap gets its own instruction" */
  it("says when the provider has no API for the request", () => {
    expect(explain({ problem: "operation_unsupported" })).toBe(
      "This model provider does not support this kind of request. Pick a model from a provider that does.",
    );
  });

  /** @scenario "Each provider setup gap gets its own instruction" */
  it("keeps the model sentence for the remainder and for an unknown problem", () => {
    const remainder =
      "No provider on this project is configured for gpt-5.6-terra. Add it to one in Settings → Model Providers.";

    expect(explain({ problem: "model_not_served", model: "gpt-5.6-terra" })).toBe(remainder);
    expect(explain({ problem: "something_new", model: "gpt-5.6-terra" })).toBe(remainder);
    expect(explain({ model: "gpt-5.6-terra" })).toBe(remainder);
  });

  it("lists every problem the gateway can name", () => {
    expect([...PROVIDER_CONFIG_PROBLEMS].toSorted()).toEqual([
      "api_key_missing",
      "deployment_missing",
      "endpoint_missing",
      "model_not_served",
      "operation_unsupported",
    ]);
  });
});

describe("agent_payload_too_large", () => {
  describe("when the session is what broke the cap", () => {
    /** @scenario "A session above the cap is refused with a typed error" */
    it("tells the reader to return a small session value", () => {
      const { description } = explainHandledError(
        shape({
          code: "agent_payload_too_large",
          httpStatus: 413,
          meta: { what: "session", sizeBytes: 70002, limitBytes: 65536 },
        }),
      );

      expect(description).toContain("session");
      expect(description).toContain("conversation id");
      expect(description).not.toContain("attachments");
    });
  });

  describe("when the result is what broke the cap", () => {
    it("names the result and keeps the trimming advice", () => {
      const { description } = explainHandledError(
        shape({
          code: "agent_payload_too_large",
          httpStatus: 413,
          meta: { what: "result" },
        }),
      );

      expect(description).toContain("The result is above the size limit");
    });
  });
});

describe("instant_eval_opt_in_not_offered", () => {
  describe("when a self-hosted install is refused the switch", () => {
    it("says the license, or the operator of an install with its own judge key, is what adds Instant Evals", () => {
      const { description } = explainHandledError(
        shape({
          code: "instant_eval_opt_in_not_offered",
          httpStatus: 403,
          meta: { deployment: "self_hosted" },
        }),
      );

      expect(description).toBe(
        "A self-hosted install gets Instant Evals from its license, or from whoever runs it when it has its own judge key, never from this switch. Contact us to add them to your license.",
      );
    });
  });

  describe("when an enterprise organization is refused the switch", () => {
    it("says LangWatch switches them on for the plan", () => {
      const { description } = explainHandledError(
        shape({
          code: "instant_eval_opt_in_not_offered",
          httpStatus: 403,
          meta: { deployment: "enterprise" },
        }),
      );

      expect(description).toBe(
        "LangWatch switches Instant Evals on for an enterprise plan. Contact us to get them.",
      );
    });
  });

  describe("when LangWatch's hosted model is switched off for the organization", () => {
    /** @scenario "A hosted-off refusal never sends the reader to the enterprise plan" */
    it("says the hosted model is off and names the own decision model, never the plan", () => {
      const { title, description } = explainHandledError(
        shape({
          code: "instant_eval_opt_in_not_offered",
          httpStatus: 403,
          meta: { deployment: "hosted_off" },
        }),
      );

      expect(title).toBe("LangWatch's hosted model is off for this organization");
      expect(description).toBe(
        "Run Instant Evals on your own decision model: pick one in the Instant Evals column of Default models.",
      );
      expect(description).not.toMatch(/enterprise/i);
    });
  });
});

describe("agent_test_refused", () => {
  describe("when the reason is longer than a sentence", () => {
    /** @scenario "Technical detail stops at the trace id" */
    it("clamps it, the way every server-supplied sentence here is clamped", () => {
      const { description } = explainHandledError(
        shape({
          code: "agent_test_refused",
          httpStatus: 400,
          meta: { reason: "a".repeat(400) },
        }),
      );

      expect(description).toContain("\u2026");
      expect(description.length).toBeLessThan(300);
    });
  });
});

describe("UNKNOWN_ERROR_PRESENTATION", () => {
  /** @scenario "An unhandled failure says nothing, but stays traceable" */
  it("says nothing about what actually failed", () => {
    expect(UNKNOWN_ERROR_PRESENTATION.title).toBe("Something went wrong");
    expect(UNKNOWN_ERROR_PRESENTATION.description).not.toMatch(
      /prisma|sql|postgres|clickhouse|undefined|null/i,
    );
  });
});

describe("model_provider_invalid", () => {
  /** @scenario "A refused endpoint on save says why" */
  it("names the base URL when the endpoint was refused", () => {
    const { description } = explainHandledError(
      shape({ code: "model_provider_invalid", meta: { reason: "endpoint_not_allowed" } }),
    );

    expect(description).toContain("base URL");
  });

  /** @scenario "A refused endpoint on save says why" */
  it("still says something specific without a reason", () => {
    const { title } = explainHandledError(shape({ code: "model_provider_invalid" }));

    expect(title).toBe("That provider can't be saved");
  });
});

describe("model_provider_credentials_required", () => {
  /** @scenario "A save refused for a missing key asks for it in the form" */
  it("asks a key-based provider for its API key", () => {
    const { description } = explainHandledError(
      shape({ code: "model_provider_credentials_required", meta: { provider: "openai" } }),
    );

    expect(description).toContain("Add the API key");
  });

  /** @scenario "A save refused for a missing key asks for it in the form" */
  it("asks Codex to sign in, since it takes no key", () => {
    const { description } = explainHandledError(
      shape({ code: "model_provider_credentials_required", meta: { provider: "openai_codex" } }),
    );

    expect(description).toContain("Sign in");
    expect(description).not.toContain("API key");
  });
});

describe("provider_endpoint_refused", () => {
  const explain = (meta: Record<string, string>) =>
    explainHandledError(
      shape({ code: "provider_endpoint_refused", meta: { provider: "openai", ...meta } }),
    );

  /** @scenario "A base URL refused by the outbound policy is reported as refused, not as unreachable" */
  it("says the outbound policy refused it and that a DNS name of your own works", () => {
    const { title, description } = explain({});

    expect(title).toBe("This instance doesn't send requests to that base URL");
    expect(description).toContain("outbound policy");
    expect(description).toContain("DNS name of your own");
    expect(`${title} ${description}`).not.toMatch(
      /couldn't reach|network connection|nothing answered/i,
    );
  });

  /** @scenario "A refused base URL reads the same whatever the policy's reason" */
  /** @scenario "A provider base URL refusal does not say why" */
  it("names ALLOWED_PROXY_HOSTS and says the same thing whatever reason a caller sends", () => {
    const copies = ["private_address", "unresolvable_host", "cloud_internal_domain"].map(
      (refusal) => explain({ refusal }),
    );

    expect(copies[0]!.description).toContain("ALLOWED_PROXY_HOSTS");
    expect(new Set(copies.map((copy) => `${copy.title} ${copy.description}`)).size).toBe(1);
    expect(copies[0]!.description).not.toMatch(/resolve|spelled/i);
  });
});

describe("model_provider_invalid with a policy refusal", () => {
  /** @scenario "A save refused for its base URL says why in the form" */
  it("explains the refusal the same way the probe does, and that nothing was saved", () => {
    const { description } = explainHandledError(
      shape({ code: "model_provider_invalid", meta: { reason: "endpoint_not_allowed" } }),
    );

    expect(description).toContain("nothing was saved");
    expect(description).toContain("DNS name of your own");
  });
});

describe("a base URL that is not an http or https address", () => {
  /** @scenario "A base URL that is not an http or https address says so" */
  it("asks for a full http or https address on the probe and on save, without blaming the policy", () => {
    const probe = explainHandledError(
      shape({
        code: "provider_endpoint_refused",
        meta: { provider: "openai", refusal: "invalid_url" },
      }),
    );
    const save = explainHandledError(
      shape({ code: "model_provider_invalid", meta: { reason: "endpoint_invalid_url" } }),
    );

    expect(probe.title).toBe("That base URL can't be used");
    for (const { description } of [probe, save]) {
      expect(description).toContain("full http or https address");
      expect(description).not.toContain("outbound policy");
    }
    expect(save.description).toContain("nothing was saved");
  });
});

describe("gateway_a2a_target_destination_refused", () => {
  /** @scenario "An A2A target URL refusal does not say why" */
  it("says the same thing whatever reason a caller sends", () => {
    const copies = ["private_address", "unresolvable_host", "metadata_endpoint"].map((refusal) =>
      explainHandledError(
        shape({
          code: "gateway_a2a_target_destination_refused",
          meta: { field: "upstreamUrl", refusal },
        }),
      ),
    );

    expect(new Set(copies.map((copy) => copy.description)).size).toBe(1);
    expect(copies[0]!.description).toContain("ALLOWED_PROXY_HOSTS");
  });
});

describe("webhook_endpoint_invalid", () => {
  /** @scenario "A refused cloud metadata destination says why on save" */
  it("says the address is reserved when it is a metadata address", () => {
    const { description } = explainHandledError(
      shape({ code: "webhook_endpoint_invalid", meta: { reason: "metadata_address" } }),
    );

    expect(description).toContain("reserved");
  });
});

describe("codex_auth_failed", () => {
  const codex = (kind: string) =>
    explainHandledError(shape({ code: "codex_auth_failed", httpStatus: 401, meta: { kind } }));

  describe("when the OpenAI session ran out", () => {
    it("says to sign in to Codex again, never to check a key", () => {
      const { title, description } = codex("refresh_rejected");

      expect(title).toBe("Your OpenAI session expired");
      expect(description).toContain("Sign in to Codex again");
      expect(description).not.toContain("key");
    });
  });

  describe("when the device code expired before approval", () => {
    it("says the code expired and offers a new one", () => {
      const { title, description } = codex("sign_in_expired");

      expect(title).toBe("The sign-in code expired");
      expect(description).toContain("Start the sign-in again");
    });
  });

  describe("when the failure is OpenAI's own", () => {
    it("keeps the generic sign-in line", () => {
      const { title, description } = codex("http");

      expect(title).toBe("OpenAI sign-in didn't go through");
      expect(description).toContain("Connect it again");
    });
  });
});

describe("provider_usage_limit_reached", () => {
  it("explains the plan's allowance, never the key", () => {
    const { title, description } = explainSerializedError({
      code: "provider_usage_limit_reached",
      kind: "provider_usage_limit_reached",
      retryable: false,
      meta: { provider: "openai_codex" },
      httpStatus: 429,
      fault: "customer",
      reasons: [],
    });

    expect(title).toBe("That plan is over its usage limit");
    expect(description).toContain("allowance resets");
    expect(description).not.toContain("copied the whole key");
  });
});

describe("budget_exceeded", () => {
  const budget = (meta: Record<string, unknown>) =>
    explainHandledError(shape({ code: "budget_exceeded", httpStatus: 402, meta }));

  describe("when the gateway names the scope and the window", () => {
    it("names whose limit ran out and when it resets", () => {
      const copy = budget({ budget_scope: "team", budget_window: "month" });

      expect(copy.title).toBe("Your team's monthly AI spending limit is reached");
      expect(copy.description).toBe(
        "Requests are blocked until its monthly window resets. An admin can raise it in AI Gateway budgets.",
      );
    });

    it("drops the period word for a limit that never resets", () => {
      const copy = budget({ budget_scope: "virtual_key", budget_window: "total" });

      expect(copy.title).toBe("This key's AI spending limit is reached");
      expect(copy.description).toContain("never resets");
    });
  });

  describe("when the meta names nothing the registry knows", () => {
    it("keeps the plain headline and never echoes the value", () => {
      const copy = budget({ budget_scope: "toString", budget_window: "<b>" });

      expect(copy.title).toBe("Your AI spending limit is reached");
      expect(copy.description).toBe(
        "Requests are blocked until the limit is raised. An admin can raise it in AI Gateway budgets.",
      );
    });
  });
});

describe("instant_eval_gateway_budget_exceeded", () => {
  const stopped = (meta: Record<string, unknown>) =>
    explainHandledError(
      shape({ code: "instant_eval_gateway_budget_exceeded", httpStatus: 402, meta }),
    );

  describe("when the refusal names a known scope", () => {
    it("names whose budget stopped the run", () => {
      expect(stopped({ scope: "team" }).title).toBe(
        "Your team's gateway budget stopped Instant Evals",
      );
    });
  });

  describe("when the scope is one the registry does not name", () => {
    it("keeps the plain headline and never echoes the value", () => {
      expect(stopped({ scope: "toString" }).title).toBe("A gateway budget stopped Instant Evals");
    });
  });
});

describe("provider_refused", () => {
  const refused = (status: number) =>
    explainHandledError(
      shape({ code: "provider_refused", fault: "provider", meta: { provider: "azure", status } }),
    );

  describe("when the provider answered 404", () => {
    it("points at the address instead of calling it temporary", () => {
      const copy = refused(404);

      expect(copy.title).toBe("Nothing answers at that address");
      expect(copy.description).toContain("Check the endpoint");
      expect(copy.description).not.toContain("temporary");
    });
  });

  describe("when the provider refused with any other status", () => {
    it("keeps the try-again copy", () => {
      const copy = refused(503);

      expect(copy.title).toBe("The provider refused the check");
      expect(copy.description).toContain("try again");
    });
  });
});

describe("activation_code_already_redeemed", () => {
  const describeUsed = (meta: Record<string, unknown>) =>
    explainHandledError(shape({ code: "activation_code_already_redeemed", meta, httpStatus: 403 }))
      .description;

  /** @scenario "A used code is explained in words that match where it was used" */
  it("says where the code was used, or that it was used when the host does not say", () => {
    expect(describeUsed({ sameInstall: true })).toBe(
      "This code was already used on this install. Ask LangWatch for a new one.",
    );
    expect(describeUsed({ sameInstall: false })).toBe(
      "This code was already used on another install. Ask LangWatch for a new one.",
    );
    expect(describeUsed({})).toBe("This code was already used. Ask LangWatch for a new one.");
  });
});

describe("connect_unreachable", () => {
  const describeUnreachable = (meta: Record<string, unknown>) =>
    explainHandledError(shape({ code: "connect_unreachable", meta, httpStatus: 503 })).description;

  /** @scenario "A refresh that cannot reach LangWatch names the host and port to allow" */
  it("names the host and port the install could not reach", () => {
    expect(describeUnreachable({ host: "connect.langwatch.ai", port: 443 })).toBe(
      "LangWatch-hosted services could not be reached. Allow outbound access to connect.langwatch.ai on port 443.",
    );
    expect(describeUnreachable({})).toBe(
      "LangWatch-hosted services could not be reached. Allow outbound access from this install to LangWatch.",
    );
  });
});
