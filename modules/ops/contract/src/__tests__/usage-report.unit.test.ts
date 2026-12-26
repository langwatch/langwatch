/**
 * The dictionary is the one list: what it declares, what the sender puts on
 * the wire and what the receiver accepts must agree.
 * @see specs/self-hosting/connected-services/usage-report.feature
 */

import { describe, expect, it } from "vitest";

import {
  USAGE_FIELD_CATEGORIES,
  USAGE_FIELDS,
  USAGE_NEVER_COLLECTED,
  USAGE_REPORT_SCHEMA_VERSION,
  getUsageField,
  usageFieldsOfCategory,
  countUnknownUsageFields,
  optionalUsageReportKeys,
  usageReportBodySchema,
} from "../usage-report.ts";

const RECEIVED = new Set(Object.keys(usageReportBodySchema.shape));

describe("given the dictionary", () => {
  describe("when every field is read", () => {
    /** @scenario "Every field the report carries declares a category and a reason" */
    it("declares a category, a window, a reason and a source", () => {
      for (const field of USAGE_FIELDS) {
        expect(USAGE_FIELD_CATEGORIES, `${field.key} has an unknown category`).toContain(
          field.category,
        );
        expect(field.why.length, `${field.key} has no reason`).toBeGreaterThan(20);
        expect(field.source.length, `${field.key} has no source`).toBeGreaterThan(2);
      }
    });

    it("names each field once", () => {
      const keys = USAGE_FIELDS.map((field) => field.key);
      expect(new Set(keys).size).toBe(keys.length);
    });

    it("puts the license channel's own fields on no report", () => {
      // `subscription` is the license channel, which is a separate post with a
      // separate schema. A field of that category appearing here would be the
      // two channels merging, which is the one thing they must not do.
      expect(usageFieldsOfCategory("subscription")).toEqual([]);
    });

    it("gives hostname a switch of its own and nothing else", () => {
      const ownSwitch = USAGE_FIELDS.filter((field) => field.ownSwitch);
      expect(ownSwitch.map((field) => field.key)).toEqual(["hostname"]);
    });

    it("declares exactly the fields the schema version stands for", () => {
      // A field added or removed is a schema version bump, and this is the
      // number that makes somebody notice they owe one.
      expect(USAGE_FIELDS).toHaveLength(114);
      expect(USAGE_REPORT_SCHEMA_VERSION).toBe(7);
    });
  });

  describe("when a figure is counted over time", () => {
    /** @scenario "Counts are reported lifetime and over two windows" */
    it("declares each of the newer families lifetime, over seven days and over twenty-eight", () => {
      const families: [string, string][] = [
        ["spans", "spans"],
        ["gateway_requests", "gateway_requests"],
        ["gateway_spend_usd", "gateway_spend_usd"],
        ["instant_eval_runs", "instant_eval_runs"],
        ["instant_eval_judgments", "instant_eval_judgments"],
        ["instant_eval_judged_results", "instant_eval_judged_results"],
        ["langy_turns", "langy_turns"],
        ["langy_active_users", "langy_users"],
        ["coding_agent_sessions", "coding_agent_sessions"],
        ["pull_requests", "pull_requests"],
      ];

      for (const [key, lifetimeKey] of families) {
        expect(getUsageField(lifetimeKey).window, lifetimeKey).toBe("lifetime");
        expect(getUsageField(`${key}_7d`).window, `${key}_7d`).toBe("7d");
        expect(getUsageField(`${key}_28d`).window, `${key}_28d`).toBe("28d");
        for (const field of [lifetimeKey, `${key}_7d`, `${key}_28d`]) {
          expect(getUsageField(field).category).toBe("optional");
        }
      }
    });
  });

  describe("when the ladder is read", () => {
    it("has a rung for the first gateway request, Instant Eval run, Langy turn and coding agent session", () => {
      for (const rung of [
        "first_gateway_request_at",
        "first_instant_eval_run_at",
        "first_langy_turn_at",
        "first_coding_agent_session_at",
      ]) {
        expect(getUsageField(rung), rung).toMatchObject({
          category: "optional",
          window: "point_in_time",
        });
      }
    });
  });
});

describe("given the receiver on the other end", () => {
  describe("when the dictionary names a field", () => {
    /** @scenario "The receiver names every field the dictionary declares" */
    it("names it too, so a declared field is never dropped on arrival", () => {
      const missing = USAGE_FIELDS.filter((field) => !RECEIVED.has(field.key)).map(
        (field) => field.key,
      );

      expect(missing).toEqual([]);
    });
  });
});

describe("given the list of what is never collected", () => {
  describe("when a security review reads it", () => {
    /** @scenario "The docs page states what is never collected" */
    it("names trace content, prompts, addresses, addresses of machines and keys", () => {
      const stated = USAGE_NEVER_COLLECTED.join(" ").toLowerCase();

      for (const subject of [
        "trace",
        "prompt",
        "dataset",
        "evaluation",
        "project names",
        "user names",
        "email addresses",
        "ip addresses",
        "keys",
      ]) {
        expect(stated, `${subject} is not stated`).toContain(subject);
      }
    });

    it("declares no field whose name promises one of them", () => {
      // The two allowed near-misses, both counts rather than contents:
      // `user_email_domains` is the part after the @ with a number beside it,
      // and `email_configured` is whether a mail gateway exists at all.
      const allowed = new Set(["user_email_domains", "email_configured"]);
      const forbidden = ["email", "prompt_text", "content", "api_key"];
      const offenders = USAGE_FIELDS.filter(
        (field) => !allowed.has(field.key) && forbidden.some((word) => field.key.includes(word)),
      );

      expect(offenders.map((field) => field.key)).toEqual([]);
    });
  });
});

describe("given a field a reader looks up by name", () => {
  describe("when it is one the dictionary declares", () => {
    it("comes back with its category and its reason", () => {
      expect(getUsageField("user_email_domains")).toMatchObject({
        category: "optional",
        window: "point_in_time",
      });
      expect(() => getUsageField("nothing_named_this")).toThrow(
        "declares no field named nothing_named_this",
      );
    });
  });
});

describe("given the schema version", () => {
  describe("when a stored report is read back", () => {
    it("is a whole number the report carries", () => {
      expect(Number.isInteger(USAGE_REPORT_SCHEMA_VERSION)).toBe(true);
      expect(getUsageField("report_schema_version").category).toBe("standard");
    });
  });
});

describe("given a report from a newer or older install", () => {
  const report = { event: "daily_usage_stats", instance_id: "install-1", version: "3.1.0" };

  /** @scenario "The receiver accepts a report carrying a field it has never heard of" */
  it("accepts a field it has never heard of, strips it and counts it", () => {
    const sent = { ...report, a_field_from_the_future: 1 };

    const parsed = usageReportBodySchema.safeParse(sent);

    expect(parsed.success).toBe(true);
    expect(parsed.data).not.toHaveProperty("a_field_from_the_future");
    expect(countUnknownUsageFields(sent)).toBe(1);
  });

  /** @scenario "The receiver accepts a report missing fields it expects" */
  it("accepts a report carrying only the event and the instance", () => {
    expect(usageReportBodySchema.validate(report)).toBe(true);
    expect(usageReportBodySchema.validate({ event: "daily_usage_stats" })).toBe(false);
  });

  it("names the optional category's keys for the switch that turns them off", () => {
    expect(optionalUsageReportKeys()).toContain("traces_7d");
    expect(optionalUsageReportKeys()).not.toContain("instance_id");
  });
});

describe("given ops health from an install older or newer than the upgrade summary", () => {
  const health = {
    snapshot_at: null,
    failed_jobs_total: null,
    queues: null,
    pipelines: null,
    migrations: null,
  };
  const upgrade = {
    state: "current",
    release: "3.21.0",
    failed_steps: 0,
    failed_targets: 0,
    held_tenants: null,
  };
  const report = (opsHealth: object) => ({
    event: "daily_usage_stats",
    instance_id: "install-1",
    ops_health: opsHealth,
  });

  /** @scenario "A report with or without the upgrade summary is accepted" */
  it("accepts both, and keeps the summary where it was sent", () => {
    const older = usageReportBodySchema.safeParse(report(health));
    const newer = usageReportBodySchema.safeParse(report({ ...health, upgrade }));

    expect(older.success).toBe(true);
    expect(older.data?.ops_health).not.toHaveProperty("upgrade");
    expect(newer.success).toBe(true);
    expect(newer.data?.ops_health?.upgrade).toEqual(upgrade);
  });
});

describe("given online evaluation counts from an install older or newer than this receiver", () => {
  const report = { event: "daily_usage_stats", instance_id: "install-1" };
  const counts = {
    online_evaluation_runs_7d: 12,
    online_evaluation_errors_7d: 5,
    online_evaluations_skipped_7d: 3,
    online_evaluations_by_engine_7d: {
      llm_judge: { runs: 10, errors: 5, skipped: 3 },
      an_engine_from_the_future: { runs: 2, errors: 0, skipped: 0 },
    },
  };

  /** @scenario "A report with or without the online evaluation counts is accepted" */
  it("accepts both, and keeps the counts where they were sent", () => {
    const older = usageReportBodySchema.safeParse(report);
    const newer = usageReportBodySchema.safeParse({ ...report, ...counts });

    expect(older.success).toBe(true);
    expect(older.data).not.toHaveProperty("online_evaluation_runs_7d");
    expect(newer.data).toMatchObject(counts);
  });

  /** @scenario "Text in the online evaluation counts never leaves the receiver" */
  it("keeps an engine's counts and drops any text sent beside them", () => {
    const parsed = usageReportBodySchema.safeParse({
      ...report,
      online_evaluations_by_engine_7d: {
        llm_judge: { runs: 1, errors: 1, skipped: 0, error: "the judge said: secret" },
      },
    });

    expect(parsed.data?.online_evaluations_by_engine_7d).toEqual({
      llm_judge: { runs: 1, errors: 1, skipped: 0 },
    });
  });
});

describe("given a report carrying text that is not well-formed", () => {
  // A high surrogate with no low surrogate after it: JSON can spell it, storage cannot hold it.
  const LONE_SURROGATE = "\ud800";
  const report = { event: "daily_usage_stats", instance_id: "install-1" };

  describe("when a known field, at any depth, holds a lone surrogate", () => {
    /** @scenario "A report carrying malformed text is refused before the receiver runs" */
    it.each([
      ["the install id", { instance_id: `install-${LONE_SURROGATE}` }],
      ["a top-level text field", { hostname: `host-${LONE_SURROGATE}` }],
      ["an item of a list", { model_providers: ["openai", LONE_SURROGATE] }],
      ["the key of a record", { user_email_domains: { [`acme${LONE_SURROGATE}.com`]: 3 } }],
    ])("refuses %s", (_where, field) => {
      expect(usageReportBodySchema.validate({ ...report, ...field })).toBe(false);
    });
  });

  describe("when an unknown field nests lists far deeper than the call stack", () => {
    /** @scenario "A report carrying malformed text is refused before the receiver runs" */
    it("answers without overflowing, refusing a lone surrogate at the bottom", () => {
      const nested = (leaf: string): unknown => {
        let value: unknown = leaf;
        for (let depth = 0; depth < 100_000; depth++) value = [value];
        return value;
      };

      // The doors read the report loose, unknown fields kept, so this one reaches the check.
      const door = usageReportBodySchema.loose();

      expect(door.validate({ ...report, extra: nested("fine") })).toBe(true);
      expect(door.validate({ ...report, extra: nested(LONE_SURROGATE) })).toBe(false);
    });
  });

  describe("when the text holds a whole surrogate pair", () => {
    it("accepts it, since an emoji is well-formed text", () => {
      expect(usageReportBodySchema.validate({ ...report, hostname: "host-🚀" })).toBe(true);
    });
  });
});
