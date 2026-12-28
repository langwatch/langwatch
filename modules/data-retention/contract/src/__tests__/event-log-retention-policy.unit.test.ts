import { describe, expect, it } from "vitest";

import {
  classifyEventLogRowRetention,
  type EventLogRetentionClass,
} from "../event-log-retention-policy.ts";

/**
 * `event_log` cannot be classified table-wide: one row is a trace event, the
 * next is durable identity/authorization history that must never expire. See
 * specs/data-retention/ingestion-stamping.feature.
 */
describe("classifyEventLogRowRetention", () => {
  describe("given a row on a security aggregate", () => {
    /** @scenario "Security events are retained indefinitely" */
    it.each([
      ["authz_grant", "lw.authz.grant.attached"],
      ["user_identity", "lw.identity.user.created"],
      ["sso_connection", "lw.identity.sso_connection.configured"],
      ["join_request", "lw.identity.join_request.submitted"],
      ["scim_sync", "lw.identity.record_scim_user_push"],
    ] as const)("classifies %s as indefinite", (aggregateType, eventType) => {
      expect(
        classifyEventLogRowRetention({ AggregateType: aggregateType, EventType: eventType }),
      ).toBe("indefinite");
    });
  });

  describe("given a row whose event type carries a security prefix", () => {
    /** @scenario "Security events are retained indefinitely" */
    it.each([
      ["lw.identity.mfa.enrolled", "trace"],
      ["lw.identity.passkey.registered", "unknown_future_aggregate"],
      ["lw.authz.role.defined", "trace"],
      ["lw.authz.grant.revoked", "unknown_future_aggregate"],
    ])(
      "classifies %s as indefinite even off an unexpected or ordinary aggregate (%s)",
      (eventType, aggregateType) => {
        expect(
          classifyEventLogRowRetention({ AggregateType: aggregateType, EventType: eventType }),
        ).toBe("indefinite");
      },
    );

    // The safety net exists precisely for a malformed or historical row whose
    // aggregate is wrong or missing — the prefix still protects it.
    it("classifies a row with an empty aggregate type as indefinite off the prefix alone", () => {
      expect(
        classifyEventLogRowRetention({ AggregateType: "", EventType: "lw.authz.role.defined" }),
      ).toBe("indefinite");
    });
  });

  /** @scenario "Security events are retained indefinitely" */
  it("classifies the virtual-key lifecycle event as indefinite on the shared governance_subject aggregate", () => {
    expect(
      classifyEventLogRowRetention({
        AggregateType: "governance_subject",
        EventType: "lw.governance.vk_lifecycle",
      }),
    ).toBe("indefinite");
  });

  describe("given a row of customer telemetry", () => {
    /** @scenario "Customer telemetry event families remain policy-bound" */
    it.each([
      ["trace", "traces"],
      ["log", "traces"],
      ["metric", "traces"],
      ["evaluation", "traces"],
      ["trace_collector_evaluation", "traces"],
      ["langy_conversation", "traces"],
      ["topic_clustering", "traces"],
      ["gateway_request", "traces"],
      ["coding_agent_session", "traces"],
      ["trigger", "traces"],
      ["trace_project_milestone", "traces"],
      ["evaluation_lifecycle", "traces"],
      ["instant_eval_run", "traces"],
      ["pulled_usage", "traces"],
      ["webhook_spend_delivery", "traces"],
      ["ingestion_pull", "traces"],
    ] as [string, EventLogRetentionClass][])(
      "classifies %s under its own workload category (%s)",
      (aggregateType, expected) => {
        expect(
          classifyEventLogRowRetention({
            AggregateType: aggregateType,
            EventType: "some.ordinary.event",
          }),
        ).toBe(expected);
      },
    );
  });

  describe("given a row that is not customer telemetry", () => {
    /** @scenario "Every other event family is retained indefinitely" */
    it.each([
      ["organization", "lw.organization.signed_up"],
      ["project", "lw.project.created"],
      ["user_account", "lw.user.created"],
      ["prompt", "lw.prompt.created"],
      ["workflow", "lw.workflow.version_saved"],
      ["billing_lifecycle", "lw.billing.subscription_started"],
      ["entitlement_organization", "lw.entitlement.month_counted"],
      ["governance_subject", "lw.governance.budget_crossing"],
      ["ingestion_pull", "lw.obs.ingestion_pull.configured"],
      ["ingestion_pull", "lw.obs.ingestion_pull.disabled"],
      ["trace_project_milestone", "lw.trace.first_trace_recorded"],
      ["trace_project_milestone", "lw.trace.project_traced"],
      ["evaluation_lifecycle", "lw.evaluation.ran"],
      ["instant_eval_judge_spend", "lw.instant_eval_judge.spend_priced"],
      ["annotation", "lw.annotation.created"],
      ["authz_aggregate_read", "lw.authz.aggregate_read"],
      ["billing_report", "some.ordinary.event"],
      ["trigger", "lw.automation.report_schedule.configured"],
      ["insight_daily_schedule", "lw.insight.daily_schedule.configured"],
      ["insight_daily_schedule", "lw.insight.daily_schedule.turned_off"],
    ])("classifies %s (%s) as indefinite", (aggregateType, eventType) => {
      expect(
        classifyEventLogRowRetention({ AggregateType: aggregateType, EventType: eventType }),
      ).toBe("indefinite");
    });

    /** @scenario "Customer telemetry event families remain policy-bound" */
    it.each([
      ["trigger", "lw.automation.trigger.match_recorded"],
      ["trace_project_milestone", "lw.trace.trace_received"],
      ["evaluation_lifecycle", "lw.evaluation.lifecycle_completed"],
      ["ingestion_pull", "lw.obs.ingestion_pull.run_completed"],
      ["ingestion_pull", "lw.obs.ingestion_pull.people_listed"],
      ["insight_daily_schedule", "lw.insight.daily_schedule.run_settled"],
      ["insight_daily_schedule", "lw.insight.daily_schedule.rearm_requested"],
    ])("ages %s's per-run row (%s) with the traces category", (aggregateType, eventType) => {
      expect(
        classifyEventLogRowRetention({ AggregateType: aggregateType, EventType: eventType }),
      ).toBe("traces");
    });
  });

  describe("given a row on a scenario or experiment aggregate", () => {
    /** @scenario "Event log rows use the workload's retention category" */
    it.each([
      ["simulation_run", "scenarios"],
      ["simulation_set", "scenarios"],
      ["suite_run", "scenarios"],
      ["experiment_run", "experiments"],
    ] as [string, EventLogRetentionClass][])(
      "classifies %s under %s",
      (aggregateType, expected) => {
        expect(
          classifyEventLogRowRetention({
            AggregateType: aggregateType,
            EventType: "some.ordinary.event",
          }),
        ).toBe(expected);
      },
    );
  });

  describe("given an owner's erased and failed facts of traces deleted forever", () => {
    /** @scenario "An erasure's facts outlive the project's retention, whichever module recorded them" */
    it.each([
      ["trace_erasure", "lw.trace_erasure.traces_erased", "lw.trace_erasure.failed"],
      [
        "evaluation_lifecycle",
        "lw.evaluation.trace_rows_erased",
        "lw.evaluation.trace_rows_erase_failed",
      ],
      [
        "experiment_trace_erasure",
        "lw.experiment.trace_rows_erased",
        "lw.experiment.trace_rows_erase_failed",
      ],
      ["annotation", "lw.annotation.trace_rows_erased", "lw.annotation.trace_rows_erase_failed"],
      [
        "data_retention_project",
        "lw.data_retention.trace_rows_erased",
        "lw.data_retention.trace_rows_erase_failed",
      ],
      [
        "analytics_trace_erasure",
        "lw.analytics.trace_rows_erased",
        "lw.analytics.trace_rows_erase_failed",
      ],
      [
        "instant_eval_trace_erasure",
        "lw.instant_eval.trace_rows_erased",
        "lw.instant_eval.trace_rows_erase_failed",
      ],
      ["log_trace_erasure", "lw.log.trace_rows_erased", "lw.log.trace_rows_erase_failed"],
      [
        "coding_agent_trace_erasure",
        "lw.coding_agent.trace_rows_erased",
        "lw.coding_agent.trace_rows_erase_failed",
      ],
      [
        "scenario_trace_erasure",
        "lw.scenario.trace_rows_erased",
        "lw.scenario.trace_rows_erase_failed",
      ],
      [
        "governance_trace_erasure",
        "lw.governance.trace_rows_erased",
        "lw.governance.trace_rows_erase_failed",
      ],
      [
        "automation_trace_erasure",
        "lw.automation.trace_rows_erased",
        "lw.automation.trace_rows_erase_failed",
      ],
      [
        "gateway_trace_erasure",
        "lw.gateway.trace_rows_erased",
        "lw.gateway.trace_rows_erase_failed",
      ],
      [
        "webhook_trace_erasure",
        "lw.webhook.trace_rows_erased",
        "lw.webhook.trace_rows_erase_failed",
      ],
    ])("keeps both of %s forever", (aggregateType, erased, failed) => {
      for (const eventType of [erased, failed]) {
        expect(
          classifyEventLogRowRetention({ AggregateType: aggregateType, EventType: eventType }),
          eventType,
        ).toBe("indefinite");
      }
    });
  });

  /** @scenario "Customer telemetry event families remain policy-bound" */
  it.each([
    ["experiment_trace_erasure", "lw.experiment.trace_runs_found", "experiments"],
    ["coding_agent_trace_erasure", "lw.coding_agent.trace_sessions_found", "traces"],
    ["scenario_trace_erasure", "lw.scenario.trace_runs_found", "scenarios"],
  ])("ages what an erasure found on %s with its category", (aggregateType, eventType, category) => {
    expect(
      classifyEventLogRowRetention({ AggregateType: aggregateType, EventType: eventType }),
    ).toBe(category);
  });

  /** @scenario "A card's events expire from the event log with the cards, after 90 days" */
  it("ages sign-up card events by the days their own pipeline names, never forever", () => {
    expect(
      classifyEventLogRowRetention({
        AggregateType: "signup_card",
        EventType: "lw.organization.sign_up_card_event_recorded",
      }),
    ).toBe("traces");
  });

  /** @scenario "An aggregate type the policy does not list is retained indefinitely" */
  it("keeps an aggregate type it does not recognise forever", () => {
    expect(
      classifyEventLogRowRetention({
        AggregateType: "some_future_aggregate_nobody_registered_yet",
        EventType: "some.future.event",
      }),
    ).toBe("indefinite");
  });
});
