// What a lint run reads against what its Nx key hashes, bound to
// specs/tooling/nx-reruns.feature: a rule that reads more than the key holds is a stale hit.

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, matchesGlob, relative } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { changesLintGlobal, lintGlobals } from "../lint.mjs";
import { reads } from "../test-reads-plugin.mjs";
import { isReadThroughDist, UNREAD_MANIFEST_FIELDS } from "../typecheck-plugin.mjs";
import { memberRoots } from "../workspace-members.mjs";

const root = fileURLToPath(new URL("../../..", import.meta.url)).replace(/\/$/, "");
const nx = JSON.parse(readFileSync(join(root, "nx.json"), "utf8"));
const scratch = mkdtempSync(join(tmpdir(), "lint-inputs-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

const jsonInputs = nx.namedInputs.lintGlobals.filter((input) => input.json);
const routes = nx.namedInputs.lintGlobals.find((input) => input.runtime)?.runtime;
const UNREAD = ["dependencies", "devDependencies", "scripts", "description"];
const FIELDS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"];
// One project of each kind the rules tell apart, each linted alone so a read has one owner;
// the last two import the SDK, which lint:types hashes by its declarations.
const PROJECTS = [
  "modules/annotation/process",
  "modules/annotation/browser",
  "modules/annotation/contract",
  "packages/group-queue",
  "apps/worker",
  "packages/observability",
  "modules/metric/process",
];

const manifests = new Map(
  memberRoots(root).map((member) => {
    const manifest = JSON.parse(readFileSync(join(root, member, "package.json"), "utf8"));
    return [manifest.name, { member, manifest }];
  }),
);

/** The project and every workspace package it reaches, as `default` and `^typeReads` hash. */
function closureOf(project) {
  const seen = new Set();
  const visit = ({ member, manifest }) => {
    if (seen.has(member)) return;
    seen.add(member);
    for (const name of FIELDS.flatMap((field) => Object.keys(manifest[field] ?? {}))) {
      if (manifests.has(name)) visit(manifests.get(name));
    }
  };
  visit([...manifests.values()].find(({ member }) => member === project));

  return [...seen];
}

/** One traced oxlint run; a run killed from outside (memory pressure) gets a second try. */
async function trace({ project, index }) {
  const run = await tracedRun({ project, index });
  const { trace: traced, failure } = run.killed ? await tracedRun({ project, index }) : run;
  assert.ok(traced, `oxlint left no trace for ${project}: ${failure}`);

  return traced;
}

function tracedRun({ project, index }) {
  const out = join(scratch, `${index}.json`);
  const preload = new URL("./fs-trace.mjs", import.meta.url).href;
  const bin = join(root, "node_modules/oxlint/bin/oxlint");
  const args = ["--import", preload, bin, "--quiet", "-c", ".oxlintrc.plugin.jsonc", project];
  const env = { ...process.env, LINT_TRACE_OUT: out };
  const child = spawn(process.execPath, args, {
    cwd: root,
    env,
    stdio: ["ignore", "ignore", "pipe"],
  });
  let err = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => (err += chunk));

  return new Promise((resolve) => {
    child.on("error", (error) => resolve({ killed: false, failure: String(error) }));
    child.on("close", (status, signal) => {
      const failure = `exit ${status}, signal ${signal}\n${err}`;
      const trace = existsSync(out) ? JSON.parse(readFileSync(out, "utf8")) : undefined;
      resolve({ trace, killed: trace === undefined, failure });
    });
  });
}

const isInside = (path, dir) => path === dir || path.startsWith(`${dir}/`);
const isFile = (path) => statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
const inWorkspace = (path) =>
  isInside(path, root) && !path.includes("/node_modules/") && isFile(path);

void describe("lint inputs", () => {
  /** @scenario "A module's dependency edit relints that module and its dependants only" */
  void it("hashes every module manifest without the fields no other project's lint reads", () => {
    assert.deepEqual(jsonInputs, [
      { json: "{workspaceRoot}/modules/*/*/package.json", excludeFields: UNREAD },
      { json: "{workspaceRoot}/enterprise/modules/*/*/package.json", excludeFields: UNREAD },
    ]);
  });

  for (const [index, project] of PROJECTS.entries()) {
    /** @scenario "No lint rule reads what its key does not hash" */
    void it(`reads nothing unhashed while linting ${project}`, async () => {
      const { paths, fields } = await trace({ project, index });
      const closure = closureOf(project);
      const built = closure.filter((dir) => dir !== project && isReadThroughDist(root, dir));
      const globals = lintGlobals();
      const unhashed = paths
        .filter(inWorkspace)
        .map((path) => relative(root, path))
        .filter((path) => {
          const owner = closure.find((dir) => isInside(path, dir));
          return owner === undefined || (built.includes(owner) && path !== `${owner}/package.json`);
        })
        .filter((path) => !changesLintGlobal({ files: [path], globals }));
      assert.deepEqual(unhashed, []);

      const foreign = fields
        .map(([path, field]) => ({ path: relative(root, path), field }))
        .filter(({ path }) => !isInside(path, project));
      const read = new Set(foreign.map(({ field }) => field));
      assert.ok(read.has("exports"), "the trace sees what the rules read of another module");
      assert.deepEqual(
        foreign.filter(({ field }) => UNREAD.includes(field)),
        [],
      );
      const ofBuilt = foreign.filter(({ path }) => built.some((dir) => isInside(path, dir)));
      assert.deepEqual(
        ofBuilt.filter(({ field }) => UNREAD_MANIFEST_FIELDS.includes(field)),
        [],
      );
    });
  }

  /** @scenario "An OpenAPI edit relints only when it changes the published routes" */
  void it("prints the published routes, whatever the rest of the document says", () => {
    const wire = "docs/api-reference/openapiLangWatch.json";
    mkdirSync(join(scratch, dirname(wire)), { recursive: true });
    cpSync(join(root, "dev/nx/published-routes.mjs"), join(scratch, "dev/nx/published-routes.mjs"));
    symlinkSync(join(root, "packages"), join(scratch, "packages"));
    const run = (document) => {
      writeFileSync(join(scratch, wire), document);
      return execFileSync("sh", ["-c", routes], { cwd: scratch, encoding: "utf8", stdio: "pipe" });
    };
    const document = { info: {}, paths: { "/api/a": { get: {} } } };
    const base = run(JSON.stringify(document));

    assert.equal(base, "GET /api/a\n");
    assert.equal(run(JSON.stringify({ ...document, info: { description: "new" } })), base);
    assert.notEqual(run(JSON.stringify({ paths: { "/api/a": { put: {} } } })), base);
    // A reader that fails never hashes alike twice, so nothing replays from it.
    assert.notEqual(run("{"), run("{"));
  });

  /** @scenario "A suite that reads a narrowed lint input declares it" */
  void it("keeps the suites that read a manifest or the OpenAPI document affected by it", () => {
    const hashes = ({ name, path }) => reads[name].some((glob) => matchesGlob(path, glob));
    for (const path of [
      "modules/annotation/browser/package.json",
      "enterprise/modules/billing/browser/package.json",
    ]) {
      assert.ok(hashes({ name: "@langwatch/ui", path }), path);
    }
    for (const name of ["langwatch", "@langwatch/mcp-server", "@langwatch/handled-error"]) {
      assert.ok(hashes({ name, path: "docs/api-reference/openapiLangWatch.json" }), name);
    }
  });

  /** @scenario "A changed lint global relints the whole tree" */
  void it("counts a hashed-in-part file as a lint global when a working tree is linted", () => {
    const globals = lintGlobals();
    for (const file of [
      "modules/annotation/process/package.json",
      "enterprise/modules/billing/contract/package.json",
      "docs/api-reference/openapiLangWatch.json",
      "modules/catalogue.json",
    ]) {
      assert.ok(changesLintGlobal({ files: [file], globals }), file);
      assert.ok(
        globals.some((glob) => matchesGlob(file, glob)),
        file,
      );
    }
    assert.ok(!changesLintGlobal({ files: ["apps/api/src/main.ts"], globals }));
  });
});
