/** @see modules/staff-access/specs/staff-access-functions-traces.feature */
import { describe, expect, it } from "vitest";

import { traceQlProgramOf } from "../../../../app/__tests__/support/fake-traceql.ts";
import { belongsToTenant, isBrowserSpan, tenantConditionOf } from "../trace-tenancy.rules.ts";

const ACME = {
  organizationId: "org_acme",
  projectIds: ["project_acme"],
  projectSlugs: ["acme"],
  isWholeOrganization: true,
};
const BROWSER = "langwatch-app-browser";
const SERVER = "langwatch-app";

type Attributes = Readonly<Record<string, string>>;

/** The same span through the check on the result and through the condition Tempo evaluates. */
function decisionsOf({
  service,
  attributes,
  tenant = ACME,
}: {
  service: string;
  attributes: Attributes;
  tenant?: typeof ACME;
}) {
  const span = {
    service,
    tenancy: {
      values: new Map(Object.entries(attributes).map(([key, value]) => [key, [value]])),
      notText: new Set<string>(),
    },
  };
  const stored = { traceId: "1", spanId: "1", name: "boot", service, startMs: 0, attributes };
  return {
    check: belongsToTenant({ span, tenant }),
    condition: traceQlProgramOf(`{ ${tenantConditionOf(tenant)} }`).groupsOf([stored]).length > 0,
  };
}
const both = { check: true, condition: true };
const neither = { check: false, condition: false };

describe("which spans belong to an organization", () => {
  it.each([
    [{ "organization.id": "org_acme" }],
    [{ "tenant.id": "project_acme" }],
    [{ "tenant.id": "org_acme" }],
    [{ "langwatch.tenant_id": "project_acme" }],
    [{ "langwatch.project.id": "project_acme", "organization.id": "org_acme" }],
  ])("keeps a server span with %j", (attributes) => {
    expect(decisionsOf({ service: SERVER, attributes })).toEqual(both);
  });

  it.each([
    [{}],
    [{ "organization.id": "org_globex" }],
    [{ "organization.id": "project_acme" }],
    [{ "tenant.id": "project_acme_two" }],
    [{ "payload.organization.id": "org_acme" }],
    [{ "url.path": "/acme/traces" }],
  ])("drops a server span with %j", (attributes: Attributes) => {
    expect(decisionsOf({ service: SERVER, attributes })).toEqual(neither);
  });

  it.each(["/acme", "/acme/", "/acme/traces/123"])("keeps a browser span on %j", (path) => {
    expect(decisionsOf({ service: BROWSER, attributes: { "url.path": path } })).toEqual(both);
  });

  /** @scenario "A project slug that is a prefix of another does not match it" */
  it.each([
    "/acme-two/traces",
    "/acmee",
    "/Acme/traces",
    "/globex/acme/traces",
    "acme/traces",
    "//acme",
    "/",
    "",
    "/acme%2Ftwo/traces",
    "/settings/acme",
  ])("drops a browser span on %j", (path) => {
    expect(decisionsOf({ service: BROWSER, attributes: { "url.path": path } })).toEqual(neither);
  });

  it("reads a slug that holds expression characters as plain text", () => {
    const tenant = { ...ACME, projectSlugs: ['a.c"|.*'] };
    const on = (path: string) =>
      decisionsOf({ service: BROWSER, attributes: { "url.path": path }, tenant });

    expect(on('/a.c"|.*/traces')).toEqual(both);
    expect(on("/abc/traces")).toEqual(neither);
    expect(on("/globex/traces")).toEqual(neither);
  });

  it("keeps no browser span by its ids alone", () => {
    const attributes = { "organization.id": "org_acme", "url.path": "/globex/traces" };

    expect(decisionsOf({ service: BROWSER, attributes })).toEqual(neither);
  });

  /** @scenario "A span with ids of two organizations belongs to neither" */
  it.each([
    [{ "organization.id": "org_acme", "tenant.id": "project_globex" }],
    [{ "organization.id": "org_globex", "tenant.id": "project_acme" }],
    [{ "tenant.id": "project_acme", "langwatch.tenant_id": "project_globex" }],
  ])("drops a span with %j on the check", (attributes) => {
    expect(decisionsOf({ service: SERVER, attributes }).check).toBe(false);
  });

  /** @scenario "A tenant id that is not exactly one text belongs to no organization" */
  it("drops a span whose path or id was found twice, or is not text", () => {
    const check = ({
      service = SERVER,
      values,
      notText = [],
    }: {
      service?: string | null;
      values: Record<string, string[]>;
      notText?: string[];
    }) =>
      belongsToTenant({
        span: {
          service,
          tenancy: { values: new Map(Object.entries(values)), notText: new Set(notText) },
        },
        tenant: ACME,
      });
    const own = { "organization.id": ["org_acme"] };

    expect(check({ values: own })).toBe(true);
    expect(check({ service: BROWSER, values: { "url.path": ["/acme", "/globex"] } })).toBe(false);
    expect(check({ service: BROWSER, values: { "url.path": ["/acme", "/acme"] } })).toBe(false);
    expect(
      check({ service: BROWSER, values: { "url.path": ["/acme"] }, notText: ["url.path"] }),
    ).toBe(false);
    expect(check({ values: { "tenant.id": ["project_acme", "other"] } })).toBe(false);
    expect(check({ values: { "tenant.id": ["project_acme", "project_acme"] } })).toBe(false);
    expect(check({ values: own, notText: ["tenant.id"] })).toBe(false);
    expect(check({ service: null, values: own })).toBe(false);
  });

  /** @scenario "A browser span that names another organization is not answered" */
  it.each([
    [{ "organization.id": "org_globex" }],
    [{ "tenant.id": "project_globex" }],
    [{ "langwatch.project.id": "project_globex" }],
  ])("drops a browser span on ACME's page with %j", (ids: Attributes) => {
    const attributes = { "url.path": "/acme/traces", ...ids };

    expect(decisionsOf({ service: BROWSER, attributes }).check).toBe(false);
  });

  /** @scenario "A page path that moves to another place is not answered" */
  it.each([
    "/acme/../globex/traces",
    "/acme/./traces",
    "/acme/%2e%2e/globex",
    "/acme/%2E./globex",
    "/acme/%252e%252e/globex",
    "/acme/..%2fglobex",
    "/acme/x%5c..",
    "/acme/%zz",
  ])("drops a browser span on %j", (path) => {
    expect(decisionsOf({ service: BROWSER, attributes: { "url.path": path } }).check).toBe(false);
  });

  /** @scenario "A span is a browser's when any of its attributes says so" */
  it.each([
    [{ "langwatch.navigation.type": "resolved" }],
    [{ "langwatch.boot.outcome": "drawn" }],
    [{ "browser.language": "en" }],
    [{ "telemetry.sdk.language": "webjs" }],
    [{ "service.name": BROWSER }],
  ])("reads a span of a server's service with %j as a page's", (attributes: Attributes) => {
    const ids = { "organization.id": "org_acme", ...attributes };

    expect(decisionsOf({ service: SERVER, attributes: ids }).check).toBe(false);
    expect(
      decisionsOf({ service: SERVER, attributes: { ...ids, "url.path": "/acme" } }).check,
    ).toBe(true);
  });

  it("reads a span with the deployment's own mark as a page's", () => {
    const mark = { key: "langwatch.receiver", value: "rum" };
    const span = (value: string) => ({
      service: SERVER,
      tenancy: { values: new Map([[mark.key, [value]]]), notText: new Set<string>() },
    });

    expect(isBrowserSpan({ span: span("rum"), mark })).toBe(true);
    expect(isBrowserSpan({ span: span("otlp"), mark })).toBe(false);
    expect(isBrowserSpan({ span: span("rum") })).toBe(false);
  });

  it("keeps only one project's spans when one was asked for", () => {
    const tenant = { ...ACME, isWholeOrganization: false };
    const on = (attributes: Attributes) => decisionsOf({ service: SERVER, attributes, tenant });

    expect(on({ "tenant.id": "project_acme", "organization.id": "org_acme" })).toEqual(both);
    expect(on({ "organization.id": "org_acme" })).toEqual(neither);
    expect(on({ "tenant.id": "project_other" })).toEqual(neither);
  });

  it("matches nothing for a project asked for that has neither id nor page", () => {
    const tenant = { ...ACME, projectIds: [], projectSlugs: [], isWholeOrganization: false };

    expect(tenantConditionOf(tenant)).toBe("false");
  });
});
