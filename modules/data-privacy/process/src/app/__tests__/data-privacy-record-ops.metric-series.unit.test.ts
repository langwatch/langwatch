/**
 * How metric series stay apart once the text that told them apart is dropped.
 * Spec: modules/data-privacy/specs/record-content-drop.feature
 */
import { describe, expect, it } from "vitest";

import {
  attributesOf,
  bootApp,
  dropping,
  projectId,
  setProjectRule,
  valueOf,
} from "./data-privacy-record-ops.fixture.ts";

/**
 * One metric's point attributes after a drop of input and `app.internal.*`; `later` are
 * sent as a second entry of the metric.
 */
async function pointsAfterDrop(
  points: readonly Record<string, unknown>[],
  scopeName: string,
  later: readonly Record<string, unknown>[] = [],
) {
  const app = await bootApp();
  await setProjectRule(app, dropping(["input"], ["app.internal.*"]));
  const entries = structuredClone([points, later]) as { attributes: { key: string }[] }[][];
  const metrics = entries.map((dataPoints) => ({ name: "failures", sum: { dataPoints } }));
  await app.dropMetricContent({
    resourceMetrics: [{ scopeMetrics: [{ scope: { name: scopeName }, metrics }] }],
    projectId,
  });

  return entries.flat().map(({ attributes }) => attributes);
}

describe("given metric points that only a dropped attribute told apart", () => {
  const point = (note: string) => ({
    asInt: 1,
    timeUnixNano: "1700000000000000000",
    attributes: attributesOf({ model: "m", "app.internal.note": note }),
  });

  /** @scenario "Points that only dropped text told apart stay separate" */
  it("numbers the later ones, and leaves a point sent twice alone", async () => {
    const points = await pointsAfterDrop([point("a"), point("b"), point("a")], "checkout");

    const model = attributesOf({ model: "m" });
    expect(points).toEqual([
      model,
      [...model, ...attributesOf({ "langwatch.privacy.point": "2" })],
      model,
    ]);
  });

  /** @scenario "Points that only dropped text told apart stay separate" */
  it("gives a series one number at every time and in every entry of its metric", async () => {
    const noted = (note: string, time: string) => ({ ...point(note), timeUnixNano: time });
    const points = await pointsAfterDrop(
      [noted("a", "1"), noted("b", "2"), noted("a", "3"), noted("b", "4")],
      "checkout",
      [noted("b", "5"), noted("a", "6")],
    );

    const model = attributesOf({ model: "m" });
    const second = [...model, ...attributesOf({ "langwatch.privacy.point": "2" })];
    expect(points).toEqual([model, second, model, second, second, model]);
  });

  /** @scenario "Points that only dropped text told apart stay separate" */
  it("takes the same attributes written in another order for one series", async () => {
    const { attributes, ...rest } = point("a");
    const reordered = attributes.toReversed().map(({ key, value }) => ({ value, key }));
    const points = await pointsAfterDrop(
      [point("a"), { ...rest, attributes: reordered }],
      "checkout",
    );

    expect(points).toEqual([attributesOf({ model: "m" }), [reordered[1]]]);
  });

  /** @scenario "Points that only dropped text told apart stay separate" */
  it("leaves metrics of one name alone when their unit tells them apart", async () => {
    const app = await bootApp();
    await setProjectRule(app, dropping([], ["app.internal.*"]));
    const inUnit = (unit: string, note: string) => ({
      name: "duration",
      unit,
      gauge: { dataPoints: [point(note)] },
    });
    const metrics = [inUnit("s", "a"), inUnit("ms", "b")];
    await app.dropMetricContent({
      resourceMetrics: [{ scopeMetrics: [{ scope: { name: "checkout" }, metrics }] }],
      projectId,
    });

    const kept = metrics.map(({ gauge }) => gauge.dataPoints[0]?.attributes);
    expect(kept).toEqual([attributesOf({ model: "m" }), attributesOf({ model: "m" })]);
  });

  /** @scenario "Points that only dropped text told apart stay separate" */
  it("takes a field left out and an empty one for the same metric", async () => {
    const app = await bootApp();
    await setProjectRule(app, dropping([], ["app.internal.*"]));
    const sum = (note: string, more: object) => ({ dataPoints: [point(note)], ...more });
    const metrics = [
      { name: "duration", sum: sum("a", {}) },
      { name: "duration", unit: "", sum: sum("b", { isMonotonic: false }) },
    ];
    await app.dropMetricContent({
      resourceMetrics: [
        { scopeMetrics: [{ metrics: metrics.slice(0, 1) }] },
        { schemaUrl: "", scopeMetrics: [{ scope: { name: "" }, metrics: metrics.slice(1) }] },
      ],
      projectId,
    });

    const number = attributesOf({ "langwatch.privacy.point": "2" });
    expect(metrics[1]?.sum.dataPoints[0]?.attributes).toEqual([
      ...attributesOf({ model: "m" }),
      ...number,
    ]);
  });

  /** @scenario "Points that only dropped text told apart stay separate" */
  it("replaces a number the sender wrote itself", async () => {
    const { attributes, ...rest } = point("c");
    const numbered = attributes.concat(attributesOf({ "langwatch.privacy.point": "2" }));
    const points = await pointsAfterDrop(
      [point("a"), point("b"), { ...rest, attributes: numbered }],
      "checkout",
    );

    const numbers = points.map((kept) =>
      valueOf({ attributes: kept as never }, "langwatch.privacy.point"),
    );
    expect(numbers).toEqual([undefined, "2", "3"]);
  });

  /** @scenario "Points that only dropped text told apart stay separate" */
  it("numbers a series whose resource or scope alone told it apart", async () => {
    const app = await bootApp();
    await setProjectRule(app, dropping([], ["host.name", "app.internal.*"]));
    const model = attributesOf({ model: "m" });
    const metric = () => ({
      name: "failures",
      sum: { dataPoints: [{ asInt: 1, attributes: model }] },
    });
    const from = (host: string, note: string) => ({
      resource: { attributes: attributesOf({ "host.name": host }) },
      scopeMetrics: [
        {
          scope: { name: "checkout", attributes: attributesOf({ "app.internal.note": note }) },
          metrics: [metric()],
        },
      ],
    });
    const resourceMetrics = [from("a", "x"), from("b", "x"), from("a", "y"), from("a", "x")];
    await app.dropMetricContent({ resourceMetrics, projectId });

    const numbered = (number: string) => [
      ...model,
      ...attributesOf({ "langwatch.privacy.point": number }),
    ];
    const kept = resourceMetrics.map(
      ({ scopeMetrics }) => scopeMetrics[0]?.metrics[0]?.sum.dataPoints[0]?.attributes,
    );
    expect(kept).toEqual([model, numbered("2"), numbered("3"), model]);
  });

  /** @scenario "A logger named after an AI library is not a coding agent" */
  it("keeps an application metric's own error and input attributes", async () => {
    const attributes = attributesOf({ "error.message": "timeout", input: "queue" });
    const points = await pointsAfterDrop([{ asInt: 1, attributes }], "app.services.gemini_client");

    expect(points).toEqual([attributes]);
  });
});
