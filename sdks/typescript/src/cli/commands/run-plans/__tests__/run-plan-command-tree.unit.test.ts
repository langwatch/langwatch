/**
 * Where the run plan and test suite commands sit in the command tree, and
 * the surface header every one of their requests carries.
 * Specs: specs/features/{run-plan-cli,test-suite-cli}.feature
 */
import { describe, expect, it, vi } from "vitest";

const useSpy = vi.hoisted(() => vi.fn());

vi.mock("@/internal/api/client", () => ({
  createLangWatchApiClient: vi.fn(() => ({ use: useSpy })),
}));

import { CLI_SURFACE_HEADER, CLI_SURFACE_VALUE } from "@/internal/surface";

import { buildProgram } from "../../../program.ts";
import { createCliTestSuitesService } from "../../test-suites/cli-test-suites-service.ts";
import { createCliRunPlansService } from "../cli-run-plans-service.ts";

// buildProgram() reads the tsup-injected __CLI_VERSION__ build constant, which
// no test runner defines (see help-topic.unit.test.ts).
(globalThis as Record<string, unknown>).__CLI_VERSION__ ??= "0.0.0-test";

/** The header the one registered middleware puts on a request. */
const surfaceHeaderOf = (call: unknown): string | null => {
  const middleware = call as {
    onRequest: (arg: { request: Request }) => Request;
  };
  const request = new Request("https://app.langwatch.ai/api/v1/run-plans", {
    method: "GET",
  });
  return middleware.onRequest({ request }).headers.get(CLI_SURFACE_HEADER);
};

describe("the run plan and test suite commands, given the CLI command tree", () => {
  const program = buildProgram();
  const groupNamed = (name: string) => program.commands.find((command) => command.name() === name);

  /** @scenario "List run plans" */
  it("registers the run-plan group with run, list, get and archive", () => {
    const runPlan = groupNamed("run-plan");

    expect(runPlan).toBeDefined();
    expect(runPlan!.commands.map((command) => command.name())).toEqual([
      "run",
      "list",
      "get",
      "archive",
    ]);
  });

  /** @scenario "The old --suite flag is still accepted" */
  it("keeps --suite on run-plan run, read but not listed", () => {
    const run = groupNamed("run-plan")!.commands.find((command) => command.name() === "run")!;
    const longFlags = run.options.map((option) => option.long);

    expect(longFlags).toContain("--test-suite");
    expect(longFlags).toContain("--suite");
    expect(run.helpInformation()).toContain("--test-suite");
    expect(run.helpInformation()).not.toContain("--suite ");
  });

  /** @scenario "Run at most a few scenarios at once" */
  it("reads --max-parallel on run-plan run as a value and lists it in the help", () => {
    const run = groupNamed("run-plan")!.commands.find((command) => command.name() === "run")!;

    expect(run.helpInformation()).toContain("--max-parallel <n>");
    run.parseOptions(["--max-parallel", "2"]);
    expect(run.opts().maxParallel).toBe("2");
  });

  /** @scenario "Run one scenario at a time" */
  it("reads --one-at-a-time on run-plan run as a switch, described as --max-parallel 1", () => {
    const run = groupNamed("run-plan")!.commands.find((command) => command.name() === "run")!;

    expect(run.helpInformation()).toContain("--one-at-a-time");
    const flag = run.options.find((option) => option.long === "--one-at-a-time");
    expect(flag?.description).toContain("--max-parallel 1");
    run.parseOptions(["--one-at-a-time"]);
    expect(run.opts().oneAtATime).toBe(true);
  });

  /** @scenario "The test suite group holds no nested group" */
  it("registers the test-suite group with no nested group", () => {
    const testSuite = groupNamed("test-suite");

    expect(testSuite).toBeDefined();
    const subcommands = testSuite!.commands.map((command) => command.name());
    expect(subcommands).toEqual([
      "list",
      "create",
      "update",
      "get",
      "rename",
      "archive",
      "templates",
      "apply-template",
      "run",
    ]);
    expect(
      subcommands
        .filter((name) => name !== "run")
        .flatMap((name) =>
          testSuite!.commands
            .find((command) => command.name() === name)!
            .commands.map((child) => child.name()),
        ),
    ).toEqual([]);
  });

  /** @scenario "The old suite name still runs" */
  it("keeps suite as an alias of the test-suite group", () => {
    const testSuite = groupNamed("test-suite");

    expect(testSuite!.aliases()).toContain("suite");
    expect(program.commands.map((command) => command.name())).not.toContain("suite");
  });

  /** @scenario "Every run plan request declares the command line as its surface" */
  it("declares the command line as the surface on every run plan request", () => {
    useSpy.mockClear();

    createCliRunPlansService();

    expect(useSpy).toHaveBeenCalledTimes(1);
    expect(surfaceHeaderOf(useSpy.mock.calls[0]![0])).toBe(CLI_SURFACE_VALUE);
  });

  /** @scenario "Every test suite request declares the command line as its surface" */
  it("declares the command line as the surface on every test suite request", () => {
    useSpy.mockClear();

    createCliTestSuitesService();

    expect(useSpy).toHaveBeenCalledTimes(1);
    expect(surfaceHeaderOf(useSpy.mock.calls[0]![0])).toBe(CLI_SURFACE_VALUE);
  });
});
