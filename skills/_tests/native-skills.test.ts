import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

import { describe, expect, it } from "vitest";

import {
  listNativeSkills,
  listPublishedSkills,
  renderSkill,
  targetOutput,
} from "../_compiler/native.ts";
import { FEATURE_SKILLS, NATIVE_ONLY_SKILLS } from "../_lib/feature-skills.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const skillsRoot = path.resolve(__dirname, "..");
const skills = listNativeSkills(skillsRoot);
const publishedSkills = listPublishedSkills(skillsRoot);

/** | user intent | `skill` | primary commands | — Langy's AGENTS.md rows that name a skill. */
function routingRows(): { skill: string; commands: string }[] {
  return fs
    .readFileSync(
      path.resolve(skillsRoot, "..", "services", "langyagent", "internal", "assets", "AGENTS.md"),
      "utf8",
    )
    .split("\n")
    .filter((row) => row.startsWith("|"))
    .map((row) => row.split("|").map((cell) => cell.trim()))
    .flatMap((cells) => {
      const skill = cells[2]?.match(/^`([a-z0-9-]+)`$/)?.[1];
      return skill ? [{ skill, commands: cells[3] ?? "" }] : [];
    });
}

/** Every file under a skill directory, relative to it, stray caches included. */
function skillFiles(dir: string): string[] {
  return fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => path.relative(dir, path.join(e.parentPath, e.name)))
    .toSorted();
}

// Phrases only the excluded login and key-setup partials carry ("log in" alone also
// matches sample data such as "i cant log in", so it is not one of them).
const SIGN_IN_COPY = [
  "langwatch login",
  "sign in",
  "signs this machine in",
  "where you are logging in",
  "finishes in the browser",
  "login --api-key",
  "writes a project's key",
  "ask for a new key",
];

function signInCopyIn(body: string): string[] {
  const lower = body.toLowerCase();
  return SIGN_IN_COPY.filter((phrase) => lower.includes(phrase));
}

function expectSameSkillFile({
  slug,
  embedRoot,
  nativeDir,
}: {
  slug: string;
  embedRoot: string;
  nativeDir: string;
}) {
  const embeddedFiles = skillFiles(path.join(embedRoot, slug));
  expect(embeddedFiles, `${slug}: Go embed file list is stale`).toEqual(
    skillFiles(path.join(nativeDir, slug)),
  );
  for (const rel of embeddedFiles) {
    expect(
      fs.readFileSync(path.join(embedRoot, slug, rel), "utf8"),
      `${slug}/${rel}: Go embed copy is stale`,
    ).toBe(fs.readFileSync(path.join(nativeDir, slug, rel), "utf8"));
  }
}

// Backs specs/langy/langy-native-skills.feature. Langy loads every published
// skill plus explicitly native-only skills, all from canonical root sources.

describe("native skill generation", () => {
  describe("given the published skill set", () => {
    it("includes every curated feature skill", () => {
      const slugs = skills.map((s) => s.slug);
      for (const f of FEATURE_SKILLS) expect(slugs, `missing feature skill: ${f}`).toContain(f);
    });

    it("includes every recipe on disk — what we publish, Langy has", () => {
      const recipeDirs = fs
        .readdirSync(path.join(skillsRoot, "recipes"), { withFileTypes: true })
        .filter(
          (e) =>
            e.isDirectory() && fs.existsSync(path.join(skillsRoot, "recipes", e.name, "SKILL.mdx")),
        )
        .map((e) => e.name)
        .toSorted();
      const recipeSlugs = skills
        .filter((s) => s.isRecipe)
        .map((s) => s.slug)
        .toSorted();
      expect(recipeSlugs).toEqual(recipeDirs);
      expect(recipeSlugs.length, "expected recipes to be included").toBeGreaterThan(0);
    });

    it("includes native-only skills without adding them to the public set", () => {
      const nativeSlugs = skills.map((skill) => skill.slug);
      const publishedSlugs = publishedSkills.map((skill) => skill.slug);
      for (const slug of NATIVE_ONLY_SKILLS) {
        expect(nativeSlugs).toContain(slug);
        expect(publishedSlugs).not.toContain(slug);
      }
    });

    it("uses unique opencode-valid slugs (recipes flattened, no collisions)", () => {
      const slugs = skills.map((s) => s.slug);
      expect(new Set(slugs).size, "duplicate slug").toBe(slugs.length);
      for (const slug of slugs) {
        expect(slug, `invalid opencode slug: ${slug}`).toMatch(/^[a-z0-9][a-z0-9-]{0,63}$/);
      }
    });
  });

  describe("when a skill is rendered", () => {
    it("opens with opencode frontmatter carrying name and description", () => {
      for (const skill of skills) {
        const m = renderSkill(skill).match(/^---\n([\s\S]*?)\n---\n/);
        expect(m, `${skill.slug}: no frontmatter block`).not.toBeNull();
        expect(m![1], `${skill.slug}: frontmatter missing name`).toMatch(/^name:\s*\S/m);
        expect(m![1], `${skill.slug}: frontmatter missing description`).toMatch(
          /^description:\s*\S/m,
        );
      }
    });

    it("inlines shared partials — no leftover MDX import or unrendered component", () => {
      for (const skill of skills) {
        const noCode = renderSkill(skill)
          .replace(/```[\s\S]*?```/g, "")
          .replace(/`[^`\n]*`/g, "");
        expect(noCode, `${skill.slug}: leftover import`).not.toMatch(
          /^import\s+\w+\s+from\s+['"][^'"]+\.mdx?['"]/m,
        );
        expect(noCode, `${skill.slug}: unrendered component`).not.toMatch(/^<[A-Z]\w*\s*\/>\s*$/m);
        expect(noCode, `${skill.slug}: leftover _shared ref`).not.toContain("_shared/");
      }
    });

    it("preserves the published skill content verbatim — not a stripped rewrite", () => {
      const tracing = renderSkill(skills.find((s) => s.slug === "tracing")!);
      expect(tracing).toContain("Add LangWatch Tracing to Your Code");
      expect(tracing).toContain("langwatch trace search");
    });
  });

  // skills/_compiled/native/ is COMMITTED (Dockerfile.langyagent copies it into
  // the manager's go:embed dir at image build), so an edited SKILL.mdx whose
  // author forgot to regenerate ships STALE instructions to Langy. This block
  // turns that silent drift into a red test.
  describe("given the committed _compiled/native output", () => {
    const nativeDir = path.join(skillsRoot, "_compiled", "native");

    it("carries exactly the native skill set — no extras, none missing", () => {
      const committed = fs
        .readdirSync(nativeDir, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
        .toSorted();
      expect(committed).toEqual(skills.map((s) => s.slug).toSorted());
    });

    it("matches the sources — regenerate with `bash skills/_compiled/generate.sh`", () => {
      for (const skill of skills) {
        const committed = fs.readFileSync(path.join(nativeDir, skill.slug, "SKILL.md"), "utf8");
        expect(committed, `${skill.slug}: committed native output is stale`).toBe(
          renderSkill(skill),
        );
      }
    });

    // The Docker build overlays _compiled/native/ over the Go embed tree, so
    // production always ships the compiled set — but a local (host-tier)
    // manager builds from the committed copy, and that copy silently drifted
    // for weeks until Langy ran skills older than the docs. generate.sh now
    // mirrors the whole tree; this pins every file, not just github.
    it("keeps the whole Go embed skill tree synchronized with the compiled set — regenerate with `bash skills/_compiled/generate.sh`", () => {
      const embedRoot = path.resolve(
        skillsRoot,
        "..",
        "services/langyagent/internal/assets/skills",
      );
      const embeddedDirs = fs
        .readdirSync(embedRoot, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
        .toSorted();
      expect(embeddedDirs).toEqual(skills.map((s) => s.slug).toSorted());
      for (const slug of embeddedDirs) expectSameSkillFile({ slug, embedRoot, nativeDir });
    });
  });

  // skills/_compiled/cli/ is COMMITTED too: the CLI's `langwatch skills` bundle
  // embeds it, so a stale copy ships stale instructions inside the binary.
  describe("given the committed _compiled/cli output", () => {
    const { skills: cliSkills, outDir: cliDir } = targetOutput("cli");

    it("carries exactly the published skill set — no extras, none missing", () => {
      const committed = fs
        .readdirSync(cliDir, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
        .toSorted();
      expect(committed).toEqual(publishedSkills.map((s) => s.slug).toSorted());
    });

    it("matches the sources — regenerate with `bash skills/_compiled/generate.sh`", () => {
      for (const skill of cliSkills) {
        const committed = fs.readFileSync(path.join(cliDir, skill.slug, "SKILL.md"), "utf8");
        expect(committed, `${skill.slug}: committed CLI output is stale`).toBe(
          renderSkill(skill, "cli"),
        );
      }
    });

    it("keeps the sign-in steps Langy leaves out", () => {
      const setup = cliSkills.find((skill) => skill.slug === "setup-lw");
      expect(setup, "setup-lw is not in the CLI set").toBeDefined();
      expect(renderSkill(setup!, "cli")).toContain("langwatch login");
    });
  });

  // A skill body reaches the customer as literal tool output, so anything
  // describing the machine WE run on is a leak (e.g. a worker-side host
  // where only the question's answer should appear). Naming a variable the
  // CUSTOMER sets (`LANGWATCH_ENDPOINT`, `LANGWATCH_API_KEY`) is expected —
  // the operating contract enforces what the agent SAYS; this only pins the text.
  describe("given a skill body a customer can end up reading", () => {
    // A home directory or a machine-local root. No skill has a reason to name
    // one: the agent's own workspace path means nothing to the reader.
    const HOST_PATH =
      /(\/Users\/[a-z0-9._-]+|\/home\/[a-z0-9._-]+|\/root\/|\/private\/tmp\/|\/var\/folders\/)/i;

    // An address only the worker can reach: a loopback host or its container
    // alias. A placeholder like `https://lw.acme.internal` is NOT one — that
    // teaches the self-hosted endpoint shape safely. A bare `localhost:3000`
    // counts too, but the bare form skips anything with a scheme already, so
    // a customer's own `ws://` placeholder still passes.
    const LOOPBACK_HOST = String.raw`localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|host\.docker\.internal`;
    const WORKER_SIDE_ADDRESS = new RegExp(
      `(https?://(${LOOPBACK_HOST})|(?<!://)\\b(${LOOPBACK_HOST}):\\d{2,5}\\b)`,
      "i",
    );

    /** @scenario "A skill never hands the customer a path from the machine it runs on" */
    it("names no path from the machine the agent runs on", () => {
      for (const skill of skills) {
        const body = renderSkill(skill);
        const found = body.match(HOST_PATH);
        expect(found?.[0], `${skill.slug}: names a host path`).toBeUndefined();
      }
    });

    /** @scenario "A skill never hands the customer an address only the worker can reach" */
    it("names no worker-side address", () => {
      for (const skill of skills) {
        const found = renderSkill(skill).match(WORKER_SIDE_ADDRESS);
        expect(
          found?.[0],
          `${skill.slug}: names an address the reader cannot reach`,
        ).toBeUndefined();
      }
    });

    // The regression this pins is the over-correction, not the leak: the first
    // fix for the leak stripped the variable names out of the setup guidance
    // too, and an agent told only that "the CLI resolves it" has nothing to go
    // and check.
    /** @scenario "The setup guidance still names the variables the agent has to find" */
    it("keeps the endpoint and key variable names in the setup guidance", () => {
      const setup = skills.find((skill) => skill.slug === "setup-lw");
      expect(setup, "setup-lw is not in the shipped set").toBeDefined();
      const body = renderSkill(setup!);
      expect(body).toContain("LANGWATCH_API_KEY");
      expect(body).toContain("LANGWATCH_ENDPOINT");
    });
  });

  // The login and key-setup partials are excluded from Langy's render because Langy
  // already holds a key: their copy would have it tell a signed-in user to log in
  // or set up a key.
  describe("given a skill Langy ships", () => {
    /** @scenario "No skill Langy ships tells the reader to sign in or set up a key" */
    it("carries no sign-in or key setup copy", () => {
      for (const skill of skills) {
        expect(signInCopyIn(renderSkill(skill)), `${skill.slug}: carries sign-in copy`).toEqual([]);
      }
    });
  });

  // The rule is prose, and prose gets reworded. This gate is what keeps a
  // rewording from dropping it out of the compiled copies Langy reads.
  // Backs specs/langy/langy-scenario-grounding.feature.
  describe("given the skills that reproduce a failing trace as a scenario", () => {
    /** @scenario "A reproduced scenario invents its identifiers and seeds the lookup" */
    it("tell the agent to invent the identifiers, name them in the situation and seed the lookup", () => {
      for (const slug of ["agent-improve", "scenarios"]) {
        const body = renderSkill(skills.find((s) => s.slug === slug)!);
        expect(body, `${slug}: redaction rule`).toContain("[REDACTED]");
        expect(body, `${slug}: redaction rule`).toContain("invent a stand-in");
        expect(body, `${slug}: naming rule`).toContain("stops being reproducible");
        expect(body, `${slug}: lookup rule`).toContain("add the record in the same change");
        expect(body, `${slug}: lookup rule`).toContain("test data");
        expect(body, `${slug}: no fixtures wording`).not.toContain("fixtures or test data");
        expect(body, `${slug}: the trace's own identifiers are not copied`).not.toContain(
          "verbatim into the situation",
        );
      }
    });
  });

  // Backs specs/langy/langy-scenario-suite.feature.
  describe("given the scenarios skill creates a platform scenario", () => {
    /** @scenario "Creating a scenario with no suite named lists the suites first" */
    it("lists the test suites and files or asks, and never lets the scenario land in Default", () => {
      const body = renderSkill(skills.find((s) => s.slug === "scenarios")!);
      const stepOne = body.slice(
        body.indexOf("#### 1. Pick the test suite"),
        body.indexOf("#### 2."),
      );
      const listAt = stepOne.indexOf("langwatch test-suite list --format json");
      const createAt = stepOne.indexOf("langwatch scenario create");
      expect(listAt, "step 1 lists the suites").toBeGreaterThan(-1);
      expect(createAt, "step 1 creates after listing").toBeGreaterThan(listAt);
      expect(stepOne.slice(createAt), "the create example files into a suite").toMatch(
        /^langwatch scenario create[^`]*--test-suite /,
      );
      expect(stepOne, "asks when none fits").toContain("ask the user which test suite");
      expect(stepOne, "no silent default").toContain(
        "Never create a scenario with `--test-suite` left out",
      );
    });

    /** @scenario "The guided-onboarding first scenario is the one Default exception both skills name" */
    it("names the onboarding first scenario as the one Default exception in both skills", () => {
      const scenarios = renderSkill(skills.find((s) => s.slug === "scenarios")!);
      const onboarding = renderSkill(skills.find((s) => s.slug === "guided-onboarding")!);
      expect(scenarios).toContain("The one exception is the guided-onboarding script");
      expect(onboarding).toContain("Item 1 leaves `--test-suite` out on purpose");
    });
  });

  // Backs specs/langy/langy-scenario-suite.feature.
  describe("given the connect-agent skill runs its first test suite", () => {
    /** @scenario "The connect-agent first run picks a test suite the same way" */
    it("lists the test suites before the first create, asks when none fits, and invents no suite", () => {
      const body = renderSkill(skills.find((s) => s.slug === "connect-agent")!);
      const stepFive = body.slice(body.indexOf("## Step 5"), body.indexOf("## Step 6"));
      const listAt = stepFive.indexOf("langwatch test-suite list");
      const createAt = stepFive.indexOf("langwatch scenario create");
      expect(listAt, "step 5 lists the suites").toBeGreaterThan(-1);
      expect(createAt, "step 5 creates after listing").toBeGreaterThan(listAt);
      expect(stepFive, "asks when none fits").toContain("ask the user which test suite");
      expect(stepFive, "no invented suite name").not.toMatch(/test-suite create '[^<]/);
      expect(stepFive, "no invented suite name").not.toContain("Smoke");
    });
  });

  // AGENTS.md tells Langy which skill to invoke per user intent. A row naming
  // a skill that isn't in the shipped image teaches the model to hallucinate.
  // The image's skill set is the root-compiled native set Docker overlays into
  // the Go embed directory.
  describe("given Langy's AGENTS.md routing table", () => {
    it("routes only to skills that exist in the shipped image", () => {
      const routed = new Set(routingRows().map((row) => row.skill));
      expect(routed.size, "no skill rows found — did the routing table move?").toBeGreaterThan(0);

      const shipped = new Set(skills.map((s) => s.slug));
      for (const name of routed) {
        expect(shipped.has(name), `AGENTS.md routes to a skill that does not ship: ${name}`).toBe(
          true,
        );
      }
    });

    // The commands a row names are the ones the model reaches for. For an
    // evaluation request the type it picks must come from the CATALOG — the
    // accepted set — and never from `evaluator list`, which answers what this
    // project already saved: on a project with none that draws an empty card
    // mid-flow, reading as the create having failed before it was attempted.
    describe("when the row answers an evaluation request", () => {
      const EVALUATION_SKILLS = ["experiments", "online-evaluations"];
      const evaluationRows = () =>
        routingRows().filter((row) => EVALUATION_SKILLS.includes(row.skill));

      /** @scenario The assistant is pointed at the catalog rather than the project's evaluators */
      it("points choosing a type at the type catalog", () => {
        const rows = evaluationRows();
        expect(
          rows.map((row) => row.skill).toSorted(),
          "the evaluation routing rows moved — this check is scanning nothing",
        ).toEqual([...EVALUATION_SKILLS].toSorted());

        const withoutCatalog = rows
          .filter((row) => !row.commands.includes("langwatch evaluator types"))
          .map((row) => row.skill);
        expect(withoutCatalog, "rows that do not name the evaluator type catalog").toEqual([]);
      });

      it("never names listing the project's saved evaluators as a step", () => {
        const toLibrary = evaluationRows()
          .filter((row) => row.commands.includes("langwatch evaluator list"))
          .map((row) => row.skill);
        expect(toLibrary, "rows that send the model to the evaluator library").toEqual([]);
      });
    });
  });
});
