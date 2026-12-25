/**
 * @vitest-environment node
 * Worker-pool and memory sizing checks for evaluations service. File-content assertions
 * against chart values; worker count computation verified separately in langevals-sizing.sh.
 * @see specs/setup/helm-langevals-memory.feature
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { loadAll } from "js-yaml";
import { describe, expect, it } from "vitest";

// The repo root that holds `charts/`. Walked up to from this file rather than
// counted with `..` from `process.cwd()`, which was right for exactly one
// package directory and silently wrong the moment the suite moved.
const REPO_ROOT = (() => {
  let directory = path.dirname(fileURLToPath(import.meta.url));
  while (!existsSync(path.join(directory, "charts", "langwatch"))) {
    const parent = path.dirname(directory);
    if (parent === directory) {
      throw new Error("could not find the repository root holding charts/langwatch");
    }
    directory = parent;
  }
  return directory;
})();

/** Resting footprint once the evaluator stack is imported: 543 MiB measured. */
const RESTING_MIB = 543;

/**
 * One worker with every local model resident: 2571 MiB measured. This stays
 * the relevant figure only because the chart pins the pool size — left alone,
 * the service scales it with the node's core count, multiplying the footprint.
 */
const SINGLE_WORKER_LOADED_MIB = 2571;

/**
 * Every shipped profile that sizes the evaluations service down from the chart
 * default. The default itself is asserted separately.
 */
const SMALL_PROFILES = [
  "charts/langwatch/examples/values-local.yaml",
  "charts/langwatch/examples/values-test.yaml",
  "charts/langwatch/examples/overlays/size-dev.yaml",
  "charts/langwatch/examples/overlays/size-minimal.yaml",
];

const CHART_DEFAULTS = "charts/langwatch/values.yaml";
const MEBIBYTES: Record<string, number> = { Mi: 1, Gi: 1024, M: 1, G: 1024 };

function readRepoFile(relativePath: string): string {
  return readFileSync(path.join(REPO_ROOT, relativePath), "utf8");
}

function toMebibytes(quantity: string): number {
  const match = /^(\d+(?:\.\d+)?)\s*(Mi|Gi|M|G)$/.exec(quantity.trim());
  if (!match) {
    throw new Error(`Unparseable memory quantity: ${quantity}`);
  }
  return Number(match[1]) * MEBIBYTES[match[2]!]!;
}

/**
 * Pulls the memory request and limit out of a values file's `langevals:` block.
 * Scoped to that block so a neighbouring service's numbers can never be read by
 * mistake: the scan stops at the next top-level key.
 */
function langevalsMemory(relativePath: string): {
  request: number;
  limit: number;
} {
  const contents = readRepoFile(relativePath);
  const block = /^langevals:\n((?:[ \t#].*\n|\n)*)/m.exec(contents);
  if (!block) {
    throw new Error(`No langevals block in ${relativePath}`);
  }

  const read = (key: "requests" | "limits"): number => {
    const line = new RegExp(`^\\s+${key}:.*memory:\\s*([^,}\\s]+)`, "m").exec(block[1]!);
    if (!line) {
      throw new Error(`No ${key}.memory for langevals in ${relativePath}`);
    }
    return toMebibytes(line[1]!);
  };

  return { request: read("requests"), limit: read("limits") };
}

const SIZING_DOC = "docs/self-hosting/configuration/sizing-and-scaling.mdx";
const HELM_DOC = "docs/self-hosting/deployment/kubernetes-helm.mdx";
const OVERVIEW_DOC = "docs/self-hosting/overview.mdx";
const CHART_DIR = "charts/langwatch";
const OVERLAYS = "charts/langwatch/examples/overlays";

/** Each profile the sizing page describes, by the heading its bullets sit under. */
const DOCUMENTED_PROFILES = [
  { heading: "### Development (`size-dev.yaml`)", file: "size-dev.yaml" },
  { heading: "### Minimal (`size-minimal.yaml`)", file: "size-minimal.yaml" },
  { heading: "### Production (`size-prod.yaml`)", file: "size-prod.yaml" },
  { heading: "### High Availability (`size-ha.yaml`)", file: "size-ha.yaml" },
] as const;

/** The rendered workload each bullet or table row names, by its release-prefixed name. */
const WORKLOAD_LABELS: Record<string, string> = {
  "lw-app": "LangWatch App",
  "lw-workers": "LangWatch Workers",
  "lw-langwatch-nlp": "LangWatch NLP",
  "lw-langevals": "LangEvals",
  "lw-gateway": "AI Gateway",
  "lw-langyagent": "Langy",
  "lw-pii-redaction-model": "PII redaction model",
  "lw-clickhouse": "ClickHouse",
  "lw-clickhouse-keeper": "ClickHouse Keeper",
  "lw-postgresql": "PostgreSQL",
  "lw-redis-master": "Redis",
  "lw-prometheus-server": "Prometheus",
};

type Quantities = { cpu: number; memory: number };
type Workload = {
  label: string;
  replicas: number;
  maxReplicas?: number;
  requests: Quantities;
  limits: Quantities;
  storage?: number;
};

// json: the rendered chart repeats a label key in one place, which Kubernetes accepts and so do we.
const parseYaml = (text: string): unknown[] => loadAll(text, null, { json: true }).filter(Boolean);

function hasHelm(): boolean {
  try {
    execFileSync("helm", ["version", "--short"], { stdio: "pipe" });
    return true;
  } catch {
    return false;
  }
}

/**
 * Copied from stored-object-helm-azure-identity.integration.test.ts: every dependency built,
 * or built now.
 */
function chartDepsReady(): boolean {
  const chart = path.join(REPO_ROOT, CHART_DIR);
  const declared = (
    readRepoFile(`${CHART_DIR}/Chart.yaml`).match(/^\s*-\s*name:\s*(\S+)/gm) ?? []
  ).map((line) => line.replace(/^\s*-\s*name:\s*/, "").trim());
  const builtDir = path.join(chart, "charts");
  const built = existsSync(builtDir) ? readdirSync(builtDir) : [];
  const allBuilt = declared.every((dep) =>
    built.some((f) => f.startsWith(`${dep}-`) && f.endsWith(".tgz")),
  );
  if (allBuilt) return true;
  try {
    execFileSync("helm", ["dependency", "build", chart], { stdio: "pipe", timeout: 180_000 });
    return true;
  } catch {
    return false;
  }
}

const canRenderChart = hasHelm() && chartDepsReady();
if (process.env.REQUIRE_HELM_TESTS === "1" && !canRenderChart) {
  throw new Error("REQUIRE_HELM_TESTS=1 but helm or the chart dependencies are missing here");
}
const describeHelm = canRenderChart ? describe : describe.skip;

type Quantity = string | number | undefined;

function toCores(quantity: Quantity): number {
  const text = String(quantity ?? "0");
  return text.endsWith("m") ? Number(text.slice(0, -1)) / 1000 : Number(text);
}

const toMiB = (quantity: Quantity): number =>
  quantity === undefined ? 0 : toMebibytes(String(quantity));

type Manifest = {
  kind?: string;
  metadata?: { name?: string };
  spec?: {
    replicas?: number;
    minReplicas?: number;
    maxReplicas?: number;
    scaleTargetRef?: { name?: string };
    resources?: { requests?: { storage?: string } };
    volumeClaimTemplates?: { spec?: { resources?: { requests?: { storage?: string } } } }[];
    template?: {
      spec?: {
        containers?: {
          resources?: { requests?: Record<string, Quantity>; limits?: Record<string, Quantity> };
        }[];
      };
    };
  };
};

function sumContainers(manifest: Manifest): { requests: Quantities; limits: Quantities } {
  const sum = { requests: { cpu: 0, memory: 0 }, limits: { cpu: 0, memory: 0 } };
  for (const container of manifest.spec?.template?.spec?.containers ?? []) {
    for (const side of ["requests", "limits"] as const) {
      sum[side].cpu += toCores(container.resources?.[side]?.cpu);
      sum[side].memory += toMiB(container.resources?.[side]?.memory);
    }
  }
  return sum;
}

/** Every manifest the chart renders with these values. */
function renderManifests(values: string[]): Manifest[] {
  const args = ["template", "lw", path.join(REPO_ROOT, CHART_DIR), "--set", "autogen.enabled=true"];
  for (const value of values) {
    // A temporary directory can have "=" in its path.
    const isAssignment = value.includes("=") && !path.isAbsolute(value);
    args.push(...(isAssignment ? ["--set", value] : ["-f", path.resolve(REPO_ROOT, value)]));
  }
  return parseYaml(
    execFileSync("helm", args, {
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
      maxBuffer: 64 * 1024 * 1024,
    }),
  ) as Manifest[];
}

/** The requested size of the PersistentVolumeClaim called name, in MiB. */
function claimSize(values: string[], name: string): number | undefined {
  const claim = renderManifests(values).find(
    (m) => m.kind === "PersistentVolumeClaim" && m.metadata?.name === name,
  );
  const storage = claim?.spec?.resources?.requests?.storage;
  return storage === undefined ? undefined : toMiB(storage);
}

/** Every Deployment and StatefulSet the chart renders with these values, as the pages count. */
function renderWorkloads(values: string[]): Workload[] {
  const manifests = renderManifests(values);
  const byName = (kind: string) =>
    new Map(
      manifests
        .filter((m) => m.kind === kind)
        .map((m) => [m.spec?.scaleTargetRef?.name ?? m.metadata?.name, m]),
    );
  const autoscalers = byName("HorizontalPodAutoscaler");
  const claims = byName("PersistentVolumeClaim");
  return manifests
    .filter(
      (m) =>
        (m.kind === "Deployment" || m.kind === "StatefulSet") &&
        WORKLOAD_LABELS[m.metadata?.name ?? ""],
    )
    .map((m) => {
      const name = m.metadata!.name!;
      const hpa = autoscalers.get(name)?.spec;
      const storage =
        m.spec?.volumeClaimTemplates?.[0]?.spec?.resources?.requests?.storage ??
        claims.get(name)?.spec?.resources?.requests?.storage;
      return {
        label: WORKLOAD_LABELS[name]!,
        replicas: hpa?.minReplicas ?? m.spec?.replicas ?? 1,
        maxReplicas: hpa?.maxReplicas,
        storage: storage === undefined ? undefined : toMiB(storage),
        ...sumContainers(m),
      };
    });
}

function totalRequests(workloads: Workload[]): Quantities {
  return workloads.reduce(
    (total, w) => ({
      cpu: total.cpu + w.replicas * w.requests.cpu,
      memory: total.memory + (w.replicas * w.requests.memory) / 1024,
    }),
    { cpu: 0, memory: 0 },
  );
}

/** A written `~7.1` stands for anything within half a unit of its last digit. */
function expectApprox(written: string, actual: number, what: string): void {
  const decimals = written.split(".")[1]?.length ?? 0;
  expect(
    Math.abs(Number(written) - actual),
    `${what}: page says ~${written}, chart renders ${actual.toFixed(3)}`,
  ).toBeLessThanOrEqual(0.5 / 10 ** decimals + 1e-9);
}

function section(doc: string, heading: string): string {
  const start = doc.indexOf(`${heading}\n`);
  if (start === -1) throw new Error(`No "${heading}" section`);
  const after = doc.slice(start + heading.length);
  const end = after.search(/\n#{2,3} /);
  return end === -1 ? after : after.slice(0, end);
}

type Bullet = {
  label: string;
  replicas?: number;
  maxReplicas?: number;
  cpu?: [number, number];
  memory?: [number, number];
  storage?: number;
};

/**
 * One `- Label: 2 replicas, 500m/2 CPU, 2Gi/4Gi memory, 5Gi storage` bullet; other parts
 * (PDB, retention) are ignored.
 */
function readBullet(line: string): Bullet {
  const [label, rest] = line.replace(/^- /, "").split(/:\s/, 2) as [string, string];
  const bullet: Bullet = { label };
  for (const part of rest.split(", ")) {
    const pair = (unit: string) => new RegExp(`^(\\S+?)(?:/(\\S+))? ${unit}(?: each)?$`).exec(part);
    const count = /^(\d+) (?:replicas?|nodes)/.exec(part);
    const autoscaled = /autoscaled up to (\d+)/.exec(part);
    const cpu = pair("CPU");
    const memory = pair("memory");
    const storage = pair("storage");
    if (count) bullet.replicas = Number(count[1]);
    if (autoscaled) bullet.maxReplicas = Number(autoscaled[1]);
    if (cpu) bullet.cpu = [toCores(cpu[1]), toCores(cpu[2] ?? cpu[1])];
    if (memory) bullet.memory = [toMiB(memory[1]), toMiB(memory[2] ?? memory[1])];
    if (storage) bullet.storage = toMiB(storage[1]);
  }
  return bullet;
}

function expectBulletMatches(bullet: Bullet, workload: Workload): void {
  const what = `"${bullet.label}"`;
  expect(bullet.replicas ?? 1, `${what} replicas`).toBe(workload.replicas);
  expect(bullet.maxReplicas, `${what} autoscaling ceiling`).toBe(workload.maxReplicas);
  expect(bullet.cpu, `${what} CPU request/limit`).toEqual([
    workload.requests.cpu,
    workload.limits.cpu,
  ]);
  expect(bullet.memory, `${what} memory request/limit`).toEqual([
    workload.requests.memory,
    workload.limits.memory,
  ]);
  // A bullet that leaves storage out (Keeper) is not checked for it.
  const rendered = bullet.storage === undefined ? undefined : workload.storage;
  expect(bullet.storage, `${what} storage`).toBe(rendered);
}

const PROFILE_TOTAL = /^- Total: ~(\S+) CPU, ~(\S+) Gi RAM requests$/m;

/** The example values the Helm page writes inline, by the heading each sits under. */
const PRODUCTION_EXAMPLE = {
  heading: "### 2. Create a Values File",
  file: "values-production.yaml",
};
const HA_EXAMPLE = { heading: "## High-Availability Deployment", file: "values-ha.yaml" };

/** The first YAML block of an example's section, checked by the file name it opens with. */
function exampleValues(doc: string, { heading, file }: typeof HA_EXAMPLE): string {
  const block = /```yaml\n([\s\S]*?)```/.exec(section(doc, heading))?.[1];
  if (!block?.startsWith(`# ${file}`)) throw new Error(`No ${file} example under "${heading}"`);
  return block;
}

describe("Helm sizing for the evaluations service", () => {
  describe("when a profile configures the evaluations service", () => {
    /** @scenario "No shipped profile claims a worker bound it does not have" */
    it("never leans on WEB_CONCURRENCY, which this server ignores", () => {
      // The server passes an explicit worker count to gunicorn, overriding the
      // environment default, so WEB_CONCURRENCY silently does nothing. Any
      // profile still setting it is claiming a bound it does not have.
      for (const profile of [...SMALL_PROFILES, CHART_DEFAULTS]) {
        expect(readRepoFile(profile)).not.toMatch(/name:\s*WEB_CONCURRENCY/);
      }
    });
  });

  describe("when a profile sizes the evaluations service down", () => {
    /** @scenario "A small install can boot the evaluations service" */
    it.each(SMALL_PROFILES)("boots under the ceiling %s sets", (profile) => {
      const { limit } = langevalsMemory(profile);

      expect(limit).toBeGreaterThan(RESTING_MIB);
    });

    /** @scenario "Running a local-model evaluator does not kill the evaluations service" */
    it.each(SMALL_PROFILES)(
      "survives a local-model evaluator under the ceiling %s sets",
      (profile) => {
        const { limit } = langevalsMemory(profile);

        expect(limit).toBeGreaterThanOrEqual(SINGLE_WORKER_LOADED_MIB);
      },
    );

    /** @scenario "The evaluations service asks for at least what it uses at rest" */
    it.each(SMALL_PROFILES)("requests at least the resting footprint in %s", (profile) => {
      const { request } = langevalsMemory(profile);

      expect(request).toBeGreaterThanOrEqual(RESTING_MIB);
    });

    /** @scenario "Shrinking the footprint shrinks the reservation, not the ceiling" */
    it.each(SMALL_PROFILES)(
      "keeps %s schedulable on a small node by requesting well under its ceiling",
      (profile) => {
        const { request, limit } = langevalsMemory(profile);

        // The point of these profiles is a small scheduling footprint. Holding
        // the request to a fraction of the ceiling is what makes the pod fit on
        // a node it could never fill.
        expect(request).toBeLessThanOrEqual(limit / 2);
      },
    );
  });

  describe("when no profile is layered on top", () => {
    /** @scenario "A default install covers every worker its CPU allowance buys" */
    it("ships a default ceiling covering every worker its CPU allowance buys", () => {
      const { request, limit } = langevalsMemory(CHART_DEFAULTS);

      // The default allows two cores, so two workers, each able to hold every
      // local model.
      expect(request).toBeGreaterThanOrEqual(RESTING_MIB);
      expect(limit).toBeGreaterThanOrEqual(2 * SINGLE_WORKER_LOADED_MIB);
    });
  });
});

describeHelm("Helm sizing as the sizing and install pages quote it", () => {
  const sizingDoc = () => readRepoFile(SIZING_DOC);
  const render = (...values: string[]) =>
    renderWorkloads([...values, "app.dataplane.enabled=true"]);
  const workload = (workloads: Workload[], label: string) => {
    const found = workloads.find((w) => w.label === label);
    if (!found) throw new Error(`the chart renders no ${label}`);
    return found;
  };

  /** @scenario "The sizing documentation quotes the profile it is describing" */
  it.each(DOCUMENTED_PROFILES)(
    "matches every bullet and the total under $heading",
    ({ heading, file }) => {
      const workloads = render(`${OVERLAYS}/${file}`);
      const text = section(sizingDoc(), heading);
      const bullets = text
        .split("\n")
        .filter((line) => /^- [A-Za-z ]+: /.test(line) && !/^- (Total|If you enable)/.test(line))
        .map(readBullet);

      expect(bullets.map((b) => b.label).toSorted()).toEqual(
        workloads.map((w) => w.label).toSorted(),
      );
      for (const bullet of bullets) expectBulletMatches(bullet, workload(workloads, bullet.label));
      const [, cpu, memory] = PROFILE_TOTAL.exec(text) ?? [];
      const total = totalRequests(workloads);
      expectApprox(cpu!, total.cpu, `${file} total CPU`);
      expectApprox(memory!, total.memory, `${file} total memory`);
    },
  );

  /** @scenario "The sizing documentation quotes the profile it is describing" */
  it.each(["size-prod.yaml", "size-ha.yaml"])("matches what the PII model adds to %s", (file) => {
    const heading = DOCUMENTED_PROFILES.find((p) => p.file === file)!.heading;
    const line = section(sizingDoc(), heading).match(
      /^- If you enable the PII redaction model: .*$/m,
    )?.[0];
    if (!line) throw new Error(`No PII add-on line under ${heading}`);
    const without = totalRequests(render(`${OVERLAYS}/${file}`));
    const withModel = render(`${OVERLAYS}/${file}`, "piiRedactionModel.enabled=true");
    const added = totalRequests(withModel);
    const [, cpu, memory] = /adding (\S+) CPU and (\S+) Gi/.exec(line) ?? [];

    expectBulletMatches(
      readBullet(
        line.replace(/^- If you enable the PII redaction model: /, "- PII redaction model: "),
      ),
      workload(withModel, "PII redaction model"),
    );
    expectApprox(cpu!, added.cpu - without.cpu, `${file} PII CPU added`);
    expectApprox(memory!, added.memory - without.memory, `${file} PII memory added`);
  });

  /** @scenario "The sizing documentation quotes the profile it is describing" */
  it("matches the defaults table", () => {
    const workloads = render("piiRedactionModel.enabled=true");
    const rows = section(sizingDoc(), "## Component Resource Defaults")
      .split("\n")
      .filter((line) => line.startsWith("| ") && !/^\| (Component|-)/.test(line))
      .map((line) =>
        line
          .split("|")
          .map((cell) => cell.trim())
          .slice(1, -1),
      );
    const cores = (cell: string) => toCores(cell.replace(/ cores?$/, ""));

    expect(rows.length).toBe(workloads.length);
    for (const [name, cpuRequest, cpuLimit, memoryRequest, memoryLimit, storage] of rows) {
      const w = workload(
        workloads,
        Object.values(WORKLOAD_LABELS).find(
          (label) => name === label || name!.startsWith(`${label} (`),
        ) ?? name!,
      );
      expect([cores(cpuRequest!), cores(cpuLimit!)], `${name} CPU`).toEqual([
        w.requests.cpu,
        w.limits.cpu,
      ]);
      expect([toMiB(memoryRequest), toMiB(memoryLimit)], `${name} memory`).toEqual([
        w.requests.memory,
        w.limits.memory,
      ]);
      const [, min, max] = /\((\d+) to (\d+) replicas/.exec(name!) ?? [];
      expect(min ? [Number(min), Number(max)] : undefined, `${name} replicas`).toEqual(
        min ? [w.replicas, w.maxReplicas] : undefined,
      );
      const [, capacity, objects] = /^(\d+(?:Mi|Gi))( stored objects)?/.exec(storage!) ?? [];
      // Stored objects sit on the local-filesystem claim, which the dataplane render turns off.
      const rendered = objects ? claimSize([], "lw-stored-objects") : w.storage;
      expect(capacity && toMiB(capacity), `${name} storage`).toBe(capacity && rendered);
    }
  });

  /** @scenario "The sizing documentation quotes the profile it is describing" */
  it("matches the values-local figures, the Redis limits and the sizes in the text", () => {
    const doc = sizingDoc();
    const local = totalRequests(renderWorkloads(["charts/langwatch/examples/values-local.yaml"]));
    const [, localCpu, localMemory] =
      /`examples\/values-local\.yaml` is the same sizing without Prometheus \(~(\S+) CPU, ~(\S+) Gi\)/.exec(
        doc,
      ) ?? [];
    expectApprox(localCpu!, local.cpu, "values-local CPU");
    expectApprox(localMemory!, local.memory, "values-local memory");

    for (const { file } of DOCUMENTED_PROFILES) {
      const cell = new RegExp(
        `^\\| \`${file.replace(".", "\\.")}\` \\|.*\\| (\\S+) \\|$`,
        "m",
      ).exec(doc)?.[1];
      expect(toMiB(cell), `${file} Redis memory limit in the throughput table`).toBe(
        workload(render(`${OVERLAYS}/${file}`), "Redis").limits.memory,
      );
    }

    const prod = render(`${OVERLAYS}/size-prod.yaml`);
    const minimal = render(`${OVERLAYS}/size-minimal.yaml`);
    expect(toMiB(/`size-prod\.yaml` gives ClickHouse (\S+),/.exec(doc)?.[1])).toBe(
      workload(prod, "ClickHouse").storage,
    );
    expect(toMiB(/drops ClickHouse to (\S+) and/.exec(doc)?.[1])).toBe(
      workload(minimal, "ClickHouse").requests.memory,
    );
    expect(toMiB(/so its limit stays at (\S+)\./.exec(doc)?.[1])).toBe(
      workload(minimal, "LangEvals").limits.memory,
    );
  });

  /** @scenario "The sizing documentation quotes the profile it is describing" */
  it("matches the totals on the Helm install page", () => {
    const doc = readRepoFile(HELM_DOC);
    const row = (name: string) =>
      new RegExp(`^\\| ${name}\\s*\\|[^|]*\\| ~(\\S+) CPU, ~(\\S+) Gi\\s*\\|$`, "m").exec(doc);
    const cases: [string, Quantities][] = [
      ["_\\(default, no overlay\\)_", totalRequests(render())],
      ...DOCUMENTED_PROFILES.map(({ file }): [string, Quantities] => [
        `\`${file.replace(".", "\\.")}\``,
        totalRequests(render(`${OVERLAYS}/${file}`)),
      ]),
    ];
    for (const [name, total] of cases) {
      const [, cpu, memory] = row(name) ?? [];
      expectApprox(cpu!, total.cpu, `${name} CPU on the Helm page`);
      expectApprox(memory!, total.memory, `${name} memory on the Helm page`);
    }
    const [, cpu, memory] =
      /The default install requests ~(\S+) CPU and ~(\S+) Gi RAM/.exec(doc) ?? [];
    expectApprox(cpu!, totalRequests(render()).cpu, "default install CPU");
    expectApprox(memory!, totalRequests(render()).memory, "default install memory");
    const [, devCpu, devMemory] =
      /requests approximately \*\*~(\S+) CPU and ~(\S+) Gi RAM\*\*/.exec(doc) ?? [];
    const dev = totalRequests(render(`${OVERLAYS}/size-dev.yaml`));
    expectApprox(devCpu!, dev.cpu, "dev overlay CPU");
    expectApprox(devMemory!, dev.memory, "dev overlay memory");
    const [, overviewCpu, overviewMemory] =
      /fits a small cluster at roughly (\S+) CPU and (\S+) Gi of requests/.exec(
        readRepoFile(OVERVIEW_DOC),
      ) ?? [];
    expectApprox(overviewCpu!, dev.cpu, "dev overlay CPU on the overview page");
    expectApprox(overviewMemory!, dev.memory, "dev overlay memory on the overview page");
  });

  /** @scenario "The Helm install page quotes the total its example values request" */
  it.each([
    { ...PRODUCTION_EXAMPLE, layers: [PRODUCTION_EXAMPLE] },
    // The high availability values extend the production ones, so both are rendered.
    { ...HA_EXAMPLE, layers: [PRODUCTION_EXAMPLE, HA_EXAMPLE] },
  ])("matches the total above the $file example", ({ heading, file, layers }) => {
    const doc = readRepoFile(HELM_DOC);
    const directory = mkdtempSync(path.join(tmpdir(), "helm-page-example-"));
    try {
      const files = layers.map((layer) => {
        const target = path.join(directory, layer.file);
        writeFileSync(target, exampleValues(doc, layer));
        return target;
      });
      // The examples bring their own Secrets, so they have to render without generated ones.
      const total = totalRequests(renderWorkloads([...files, "autogen.enabled=false"]));
      const [, cpu, memory] =
        /requests approximately \*\*~(\S+) CPU and ~(\S+) Gi RAM\*\*/.exec(section(doc, heading)) ??
        [];
      expectApprox(cpu!, total.cpu, `${file} CPU on the Helm page`);
      expectApprox(memory!, total.memory, `${file} memory on the Helm page`);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
