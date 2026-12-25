// The upgrade lab's dashboard section from the cell's report.json (tools/upgradelab/cell/report.go)
// and exit code (cell/command.go). Spec: specs/ci/nightly-suite.feature
//   node --experimental-strip-types .github/scripts/nightly-upgrade-lab.ts --cell <name> \
//     --run-dir "$RUNNER_TEMP/cell" --exit-code 1 --markdown upgrade-lab.md
//     [--evaluators-dir "$RUNNER_TEMP/evaluators"]   adds the saved evaluators' section
//   ... --verdict --known-failing B1,N4,I5:inconclusive   exits 1 when the night is red

import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export interface CellReport {
  cell?: string;
  release?: string;
  headCommit?: string;
  error?: string;
  verdicts?: { id: string; name: string; result: string; detail?: string }[];
  /** One line per evaluator type, in an evaluators run's report only. */
  evaluators?: { type: string; state: string; detail?: string }[];
}

const VERDICT: Record<number, string> = {
  0: "every invariant passed",
  1: "an invariant did not pass",
  2: "a step stopped the cell before it could judge the upgrade",
};

/** A report with an error, or without a single verdict, judged nothing whatever its exit code was. */
const judgedNothing = (report: CellReport | null): boolean =>
  report === null || Boolean(report.error) || (report.verdicts ?? []).length === 0;

const tableRow = (cells: string[]): string =>
  `| ${cells.map((cell) => cell.replaceAll("|", "\\|").replaceAll("\n", " ")).join(" | ")} |`;

/** One cell: what it upgraded, its verdict, and every invariant that did not pass. */
export const renderUpgradeCell = ({
  cell,
  exitCode,
  report,
}: {
  cell: string;
  exitCode: number;
  report: CellReport | null;
}): string => {
  const out = [`### ${cell}`, ""];
  if (report === null) {
    out.push(
      `No report.json (exit ${exitCode}): the cell did not get far enough to write one. The job log says why.`,
      "",
    );
    return out.join("\n");
  }
  out.push(
    `From \`${report.release ?? "?"}\` to head \`${(report.headCommit ?? "?").slice(0, 10)}\`: ${VERDICT[judgedNothing(report) ? 2 : exitCode] ?? `exit ${exitCode}`}.`,
    "",
  );
  if (report.error) out.push(`Stopped: ${report.error}`, "");
  const verdicts = report.verdicts ?? [];
  const failing = verdicts.filter((verdict) => verdict.result !== "pass");
  out.push(`${verdicts.length - failing.length} of ${verdicts.length} invariants passed.`, "");
  if (failing.length > 0) {
    out.push("| invariant | result | detail |", "| --- | --- | --- |");
    for (const verdict of failing)
      out.push(tableRow([`${verdict.id} ${verdict.name}`, verdict.result, verdict.detail ?? ""]));
    out.push("");
  }
  return out.join("\n");
};

/** The evaluators run: its checks, how many types ended in each state, and each type that is not the same. */
export const renderEvaluators = ({ report }: { report: CellReport | null }): string => {
  const out = ["### Saved evaluators", ""];
  if (report === null) {
    out.push("No report.json: the job log says why.", "");
    return out.join("\n");
  }
  if (judgedNothing(report)) out.push(`Not judged: ${report.error ?? "no verdict"}`, "");
  const failed = (report.verdicts ?? []).filter((verdict) => verdict.result !== "pass");
  if (failed.length > 0) {
    out.push("| check | result | detail |", "| --- | --- | --- |");
    for (const { id, name, result, detail } of failed)
      out.push(tableRow([`${id} ${name}`, result, detail ?? ""]));
    out.push("");
  }
  const types = report.evaluators ?? [];
  const states = [...new Set(types.map(({ state }) => state))].sort();
  for (const state of states)
    out.push(`- ${state}: ${types.filter((each) => each.state === state).length}`);
  if (states.length > 0) out.push("");
  const other = types.filter(({ state }) => state !== "same");
  if (other.length > 0) {
    out.push("| type | state | detail |", "| --- | --- | --- |");
    for (const { type, state, detail } of other) out.push(tableRow([type, state, detail ?? ""]));
    out.push("");
  }
  return out.join("\n");
};

/**
 * Why the job goes red, or undefined when it stays green. `knownFailing` names what cannot pass
 * on a hosted runner yet (dev/docs/nightly-suite.md): `B1` excuses any result, `I5:inconclusive`
 * only that one. Any other result that is not `pass`, or a cell that could not judge, is red.
 */
export const upgradeLabFailure = ({
  exitCode,
  report,
  knownFailing,
}: {
  exitCode: number;
  report: CellReport | null;
  knownFailing: readonly string[];
}): string | undefined => {
  if (report === null || judgedNothing(report) || exitCode > 1) return VERDICT[2];
  if (exitCode === 0) return undefined;
  const excused = ({ id, result }: { id: string; result: string }) =>
    knownFailing.includes(id) || knownFailing.includes(`${id}:${result}`);
  const failed = (report.verdicts ?? [])
    .filter((verdict) => verdict.result !== "pass" && !excused(verdict))
    .map((verdict) => verdict.id);
  return failed.length > 0 ? `${failed.join(", ")} did not pass` : undefined;
};

const option = (args: string[], name: string): string | undefined => {
  const at = args.indexOf(`--${name}`);
  return at === -1 ? undefined : args[at + 1];
};

const isEntrypoint = (): boolean =>
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

const readReport = (runDir: string): CellReport | null => {
  const path = join(runDir, "report.json");
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as CellReport) : null;
};

if (isEntrypoint()) {
  const args = process.argv.slice(2);
  const report = readReport(option(args, "run-dir") ?? ".");
  const evaluatorsDir = option(args, "evaluators-dir");
  const exitCode = Number(option(args, "exit-code") ?? "2");
  if (args.includes("--verdict")) {
    const knownFailing = (option(args, "known-failing") ?? "").split(",").filter(Boolean);
    const failure = upgradeLabFailure({ exitCode, report, knownFailing });
    console.log(failure ?? `green; known to fail on a hosted runner: ${knownFailing.join(", ")}`);
    process.exit(failure === undefined ? 0 : 1);
  }
  const section = [
    "## Upgrade lab",
    "",
    "A seeded deployment upgraded from the last release to head under traffic, judged on its invariants. Report, screenshots and logs are the run's `upgrade-lab-*` artifact.",
    "",
    renderUpgradeCell({
      cell: option(args, "cell") ?? "cell",
      exitCode,
      report,
    }),
    ...(evaluatorsDir ? [renderEvaluators({ report: readReport(evaluatorsDir) })] : []),
  ].join("\n");
  writeFileSync(option(args, "markdown") ?? "upgrade-lab.md", section);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, section);
}
