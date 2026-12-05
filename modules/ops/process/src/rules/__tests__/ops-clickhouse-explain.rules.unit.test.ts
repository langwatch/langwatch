/**
 * The guardrail pass in front of the operator EXPLAIN: which queries may be
 * wrapped at all, and what may be written down about one that ran.
 */
import { describe, expect, it } from "vitest";

import {
  buildExplainQuery,
  findOpsConnection,
  redactQueryForAudit,
  stripCommentsAndStrings,
} from "../ops-clickhouse-explain.rules.ts";

const TENANT_OK = "SELECT count() FROM stored_spans WHERE TenantId = 'p_x'";

describe("buildExplainQuery", () => {
  it("wraps a tenant-scoped SELECT with EXPLAIN PLAN by default", () => {
    const r = buildExplainQuery(TENANT_OK);
    expect(r.wrapped).toBeDefined();
    expect(r.type).toBe("PLAN");
    expect(r.wrapped).toBe(`EXPLAIN PLAN ${TENANT_OK}`);
  });

  it("respects an explicit type", () => {
    const r = buildExplainQuery(TENANT_OK, "PIPELINE");
    expect(r.wrapped).toBe(`EXPLAIN PIPELINE ${TENANT_OK}`);
  });

  it("accepts every allowed type", () => {
    for (const t of ["PLAN", "SYNTAX", "PIPELINE", "AST", "INDEXES"] as const) {
      const r = buildExplainQuery(TENANT_OK, t);
      expect(r.wrapped, `type ${t} should be allowed`).toBeDefined();
    }
  });

  it("expands INDEXES to `EXPLAIN PLAN indexes = 1, actions = 1` (CH parser quirk)", () => {
    const r = buildExplainQuery(TENANT_OK, "INDEXES");
    expect(r.wrapped).toBeDefined();
    expect(r.wrapped).toBe(`EXPLAIN PLAN indexes = 1, actions = 1 ${TENANT_OK}`);
  });

  it("rejects an empty / whitespace-only query", () => {
    expect(buildExplainQuery("").reason).toBeDefined();
    expect(buildExplainQuery("   ").reason).toBeDefined();
  });

  it("rejects a query that already starts with EXPLAIN - pick `type` instead", () => {
    const r = buildExplainQuery(`EXPLAIN PLAN ${TENANT_OK}`);
    expect(r.reason).toBeDefined();
    expect(r.reason).toMatch(/already starts with EXPLAIN/i);
  });

  it("rejects multi-statement queries (semicolon)", () => {
    const r = buildExplainQuery(`${TENANT_OK}; DROP TABLE stored_spans`);
    expect(r.reason).toBeDefined();
    expect(r.reason).toMatch(/single statement/i);
  });

  it("rejects forbidden mutation keywords", () => {
    const cases = [
      "INSERT INTO foo VALUES (1)",
      "ALTER TABLE foo ADD COLUMN x Int",
      "SYSTEM RELOAD CONFIG",
      "OPTIMIZE TABLE foo FINAL",
      `ANALYZE ${TENANT_OK}`,
    ];
    for (const q of cases) {
      const r = buildExplainQuery(q);
      expect(r.reason, `should reject: ${q}`).toBeDefined();
      expect(r.reason).toMatch(/forbidden keyword/i);
    }
  });

  it("does not reject a forbidden keyword that only appears inside a string literal", () => {
    const q = "SELECT * FROM foo WHERE bar = 'DELETE' AND TenantId = 'p_x'";
    expect(buildExplainQuery(q).wrapped).toBeDefined();
  });

  it("accepts realistic agent shapes (arrayJoin, WHERE, GROUP BY)", () => {
    const realistic = `
      SELECT arrayJoin(SpanAttributes.keys) AS key, count() AS n
      FROM stored_spans
      WHERE TenantId = 'p_x' AND OccurredAt > now() - INTERVAL 1 DAY
      GROUP BY key ORDER BY n DESC LIMIT 50
    `.trim();
    expect(buildExplainQuery(realistic).wrapped).toBeDefined();
  });

  it("rejects ClickHouse table functions (SSRF surface)", () => {
    const cases = [
      `SELECT * FROM url('http://evil.example/x', CSV, 'a String')`,
      `SELECT * FROM s3('s3://bucket/x', 'k', 's', 'CSV')`,
      `SELECT * FROM remote('other-host:9000', default.stored_spans)`,
      `SELECT * FROM postgresql('host:5432', 'db', 'tab', 'u', 'p')`,
      `SELECT * FROM file('/etc/passwd', CSV, 'l String')`,
      `SELECT * FROM mysql('host:3306', 'db', 'tab', 'u', 'p')`,
      `SELECT * FROM cluster('ch', default.stored_spans)`,
      `SELECT * FROM redis('host:6379', 0, 'key UInt64, val String')`,
    ];
    for (const q of cases) {
      const r = buildExplainQuery(q);
      expect(r.reason, `should reject: ${q}`).toBeDefined();
      expect(r.reason).toMatch(/table function/i);
    }
  });

  it("accepts a cross-tenant query - operator endpoint by design", () => {
    expect(buildExplainQuery("SELECT count() FROM stored_spans").wrapped).toBeDefined();
  });

  it("rejects references to the system.* schema", () => {
    const r = buildExplainQuery("SELECT * FROM system.users");
    expect(r.reason).toBeDefined();
    expect(r.reason).toMatch(/system/i);
  });

  describe("given a comment or string-literal bypass attempt", () => {
    it("rejects table functions hidden behind a block comment", () => {
      const r = buildExplainQuery(`SELECT * FROM url/**/('http://127.0.0.1:9/', CSV)`);
      expect(r.reason).toBeDefined();
      expect(r.reason).toMatch(/table function/i);
    });

    it("rejects a string-opener-inside-string bypass", () => {
      const q = `SELECT * FROM stored_spans WHERE '/*' = 'literal' OR SpanId IN (SELECT SpanId FROM url('http://127.0.0.1:9/', CSV)) /* trailing */`;
      const r = buildExplainQuery(q);
      expect(r.reason).toBeDefined();
      expect(r.reason).toMatch(/table function/i);
    });

    it("rejects DROP split by a block comment", () => {
      const r = buildExplainQuery(`DROP/**/TABLE stored_spans`);
      expect(r.reason).toBeDefined();
      expect(r.reason).toMatch(/forbidden keyword/i);
    });

    it("does not treat `;` inside a string as multi-statement", () => {
      expect(
        buildExplainQuery(`SELECT name FROM stored_spans WHERE name = 'a;b'`).wrapped,
      ).toBeDefined();
    });

    it("treats a quoted block-comment marker as data", () => {
      expect(
        buildExplainQuery(`SELECT count() FROM stored_spans WHERE name = '/* not a comment */'`)
          .wrapped,
      ).toBeDefined();
    });
  });

  describe("when the query would read rows while EXPLAIN analyses it", () => {
    /** @scenario "The operator EXPLAIN refuses a query that reads rows while it is analysed" */
    it("refuses every nested SELECT, data-reading function and table read at analysis", () => {
      const cases = [
        `SELECT (SELECT any(Input) FROM stored_spans WHERE TenantId = 'victim')`,
        `SELECT count() FROM stored_spans WHERE TenantId = (SELECT any(TenantId) FROM stored_spans)`,
        `SELECT count() FROM stored_spans WHERE SpanId IN (SELECT SpanId FROM stored_spans)`,
        `SELECT count() FROM stored_spans WHERE SpanId NOT IN (select SpanId FROM stored_spans)`,
        `SELECT count() FROM stored_spans WHERE SpanId IN/**/(SELECT SpanId FROM stored_spans)`,
        `SELECT count() FROM stored_spans WHERE EXISTS (SELECT 1 FROM stored_spans)`,
        `WITH (SELECT any(Input) FROM stored_spans) AS leaked SELECT leaked`,
        `WITH spans AS (SELECT * FROM stored_spans) SELECT count() FROM spans`,
        `SELECT 1 UNION ALL SELECT any(Input) FROM stored_spans`,
        `SELECT count() FROM (SELECT * FROM stored_spans)`,
        `SELECT count() FROM stored_spans AS a JOIN (SELECT SpanId FROM stored_spans) AS b USING SpanId`,
        `SELECT dictGet('tenants', 'name', toUInt64(1))`,
        `SELECT dictGetString('tenants', 'name', toUInt64(1))`,
        `SELECT joinGet('lookup', 'value', 'key')`,
        `SELECT * FROM dictionary('tenants')`,
        `SELECT * FROM mergeTreeIndex(default, stored_spans)`,
        `SELECT 'secret' IN stored_spans`,
        `SELECT count() FROM stored_spans WHERE SpanId GLOBAL IN \`stored_spans\``,
        `DESCRIBE TABLE stored_spans`,
        `(SELECT count() FROM numbers_mt_alias(10))`,
        `SELECT count() FROM stored_spans AS a JOIN (trace_summaries) AS b USING TraceId`,
        `SELECT count() FROM mergeTreeIndex (default, stored_spans)`,
        "SELECT 1 AS `a\\`b`, (SELECT any(Input) FROM stored_spans) AS `c`",
      ];
      for (const q of cases) {
        const r = buildExplainQuery(q, "SYNTAX");
        expect(r.wrapped, `should refuse: ${q}`).toBeUndefined();
        expect(r.reason, `should name why: ${q}`).toBeDefined();
      }
    });

    it("still wraps a single SELECT with joins on tables, IN lists and a WITH alias", () => {
      const cases = [
        `SELECT count() FROM stored_spans AS a JOIN trace_summaries AS b ON a.TraceId = b.TraceId`,
        `SELECT count() FROM stored_spans WHERE SpanType IN ('llm', 'tool')`,
        `WITH 1 AS one SELECT one + count() FROM stored_spans`,
        `SELECT count() FROM stored_spans WHERE Name = '(SELECT 1)'`,
        `SELECT EXTRACT(YEAR FROM toDateTime(OccurredAt)) FROM stored_spans`,
        `SELECT trim(BOTH ' ' FROM Name) FROM stored_spans`,
        "SELECT count() AS `select` FROM stored_spans",
        `SELECT count() FROM stored_spans AS a JOIN trace_summaries AS b ON (a.TraceId = b.TraceId)`,
        `SELECT fromUnixTimestamp(0), joinedName(1) FROM stored_spans`,
      ];
      for (const q of cases) expect(buildExplainQuery(q).wrapped, q).toBeDefined();
    });
  });
});

describe("stripCommentsAndStrings", () => {
  it("drops block comments", () => {
    expect(stripCommentsAndStrings("SELECT /* x */ 1")).toMatch(/SELECT\s+\s+1/);
  });
  it("drops line comments", () => {
    expect(stripCommentsAndStrings("SELECT 1 -- trailing\nFROM x")).not.toMatch(/trailing/);
  });
  it("collapses string literals", () => {
    expect(stripCommentsAndStrings("SELECT 'abc', \"def\" FROM x")).toMatch(/SELECT '', "" FROM x/);
  });
  it("handles nested block comments", () => {
    const out = stripCommentsAndStrings("WHERE 1=1 /* outer /* inner */ TenantId = 'p_fake' */");
    expect(out).not.toMatch(/TenantId/i);
    expect(out).not.toMatch(/p_fake/);
  });
  it("does NOT open a block comment for /* inside a string literal", () => {
    const out = stripCommentsAndStrings(
      `SELECT * FROM x WHERE '/*' = 'y' OR id IN (SELECT id FROM url('http://h/', CSV))`,
    );
    expect(out).toMatch(/url\s*\(/i);
  });
  it("consumes to EOF on an unbalanced opener", () => {
    const out = stripCommentsAndStrings("SELECT 1 /* unterminated TenantId = 'p_x'");
    expect(out).toMatch(/SELECT 1/);
    expect(out).not.toMatch(/TenantId/i);
  });
});

describe("redactQueryForAudit", () => {
  it("strips quoted string literals", () => {
    const { shape } = redactQueryForAudit(
      "SELECT * FROM events WHERE TenantId = 'p_acme' AND email = 'alice@example.com'",
    );
    expect(shape).toContain("TenantId = '?'");
    expect(shape).not.toContain("p_acme");
    expect(shape).not.toContain("alice");
  });
  it("strips numeric literals", () => {
    const { shape } = redactQueryForAudit("SELECT * FROM x WHERE id = 12345");
    expect(shape).not.toMatch(/\b12345\b/);
  });
  it("returns a stable 16-char sha256 prefix", () => {
    const a = redactQueryForAudit("SELECT 1 FROM x");
    const b = redactQueryForAudit("SELECT 1 FROM x");
    expect(a.sha256).toBe(b.sha256);
    expect(a.sha256).toMatch(/^[0-9a-f]{16}$/);
  });
});

describe("findOpsConnection", () => {
  it("splits scheme/host from userinfo/database", () => {
    const r = findOpsConnection("http://langwatch_ops:secret@ch.example:8123/langwatch");
    expect(r).toEqual({
      url: "http://ch.example:8123",
      username: "langwatch_ops",
      password: "secret",
      database: "langwatch",
    });
  });

  it("percent-decodes a password Terraform urlencode()'d (the prod failure mode)", () => {
    // random_password override_special = "_%@" -> a real prod value would
    // look like this once urlencode() wraps the '@' and '%' chars for the
    // URL to parse at all. URL.password returns the encoded string, so the
    // client used to authenticate with the literal "%40" instead of "@" —
    // that's the "Authentication failed" we saw against prod CH.
    const r = findOpsConnection(
      "http://langwatch_ops:_1a4ZZx_kpR%40%25efk_lL%40fm%25WSwa5C%40AN@ch.example:8123/langwatch",
    );
    expect(r?.username).toBe("langwatch_ops");
    expect(r?.password).toBe("_1a4ZZx_kpR@%efk_lL@fm%WSwa5C@AN");
  });

  it("returns empty strings when userinfo is absent", () => {
    const r = findOpsConnection("http://ch.example:8123/langwatch");
    expect(r?.username).toBe("");
    expect(r?.password).toBe("");
    expect(r?.database).toBe("langwatch");
  });

  it("returns undefined database when path is empty or '/'", () => {
    expect(findOpsConnection("http://u:p@ch:8123")?.database).toBeUndefined();
    expect(findOpsConnection("http://u:p@ch:8123/")?.database).toBeUndefined();
  });

  it("returns null on a non-URL string", () => {
    expect(findOpsConnection("not a url at all")).toBeNull();
  });
});
