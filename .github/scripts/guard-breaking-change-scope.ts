#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const defaultRepoRoot = ".";
const configFile = ".github/release-please-config.json";
const manifestFile = ".github/.release-please-manifest.json";
const acknowledgementLabel = "multi-component-major";
const majorReleaseLabel = "major-release";
const rootPath = ".";

// A conventional-commit header marks a break with `!` before the colon; a body
// marks one with a `BREAKING CHANGE:`/`BREAKING-CHANGE:` footer. Squash bodies
// list the branch commits as bullets, so a header can arrive list-prefixed.
const breakingHeaderPattern = /^(?:[*-]\s+)?[a-zA-Z]+(?:\([^)]*\))?!:/m;
const breakingFooterPattern = /^BREAKING[ -]CHANGE:/m;

// A pin is the remediation this guard prints: one commit per component that
// edits only that component's shim and carries one `Release-As:` footer.
// release-please routes each footer by the paths its commit touched, so the
// guard binds the two per pull request by version: the footer must name the
// version the shim records.
const releaseAsPattern = /^[ \t]*Release-As:[ \t]*v?(\S+)[ \t]*$/gim;
const shimNextPattern = /next:[ \t]*v?(\S+)/i;

export type ReleaseComponent = {
  /** Package path as release-please keys it, e.g. `sdks/typescript` or `.`. */
  path: string;
  /** Component name that ends up in the tag and the release PR title. */
  name: string;
  excludePaths: string[];
};

type ReleasePleaseConfig = {
  packages?: Record<string, { component?: string; "exclude-paths"?: string[] } | undefined>;
};

/**
 * release-please matches a file against a package path by directory prefix
 * only, in `util/commit-exclude.ts` and `util/commit-split.ts` alike. The root
 * package is relevant to every file.
 */
const isUnder = (file: string, path: string): boolean =>
  path === rootPath || file.indexOf(`${path}/`) === 0;

export const releaseComponents = (config: ReleasePleaseConfig): ReleaseComponent[] =>
  Object.entries(config.packages ?? {}).map(([path, packageConfig]) => ({
    path,
    name: packageConfig?.component ?? path,
    excludePaths: (packageConfig?.["exclude-paths"] ?? []).map((excluded) =>
      excluded.replace(/^\/+|\/+$/g, ""),
    ),
  }));

export const carriesBreakingChange = (messages: string[]): boolean =>
  messages.some(
    (message) => breakingHeaderPattern.test(message) || breakingFooterPattern.test(message),
  );

/**
 * A component is bumped when the change touches at least one of its files that
 * no `exclude-paths` entry covers. release-please drops a commit from a
 * component only when *every* touched file of that component is excluded.
 */
const isBumped = (component: ReleaseComponent, files: string[]): boolean => {
  const owned = files.filter((file) => isUnder(file, component.path));
  return (
    owned.length > 0 &&
    !owned.every((file) => component.excludePaths.some((excluded) => isUnder(file, excluded)))
  );
};

/**
 * Non-root packages are matched longest path first so that a nested package
 * wins over its parent, and a file owned by one never counts for another.
 */
export const bumpedComponents = (
  files: string[],
  components: ReleaseComponent[],
): ReleaseComponent[] => {
  const nested = components
    .filter((component) => component.path !== rootPath)
    .toSorted((a, b) => b.path.length - a.path.length);

  return components.filter((component) => {
    if (component.path === rootPath) {
      return isBumped(component, files);
    }

    const owned = files.filter(
      (file) => nested.find((candidate) => isUnder(file, candidate.path))?.path === component.path,
    );
    return isBumped(component, owned);
  });
};

/**
 * Where a component's pin marker lives: beside the component, except the
 * root component, whose path is the whole tree. That home is `dev/`, not
 * `.github/`, which is excluded from the root component and would go unseen.
 */
export const rootShimPath = "dev/.release-please-shim";

export const shimPath = (component: ReleaseComponent): string =>
  component.path === rootPath ? rootShimPath : `${component.path}/.release-please-shim`;

/** Every `Release-As:` footer version the pull request carries, in order. */
export const releaseAsVersions = (messages: string[]): string[] =>
  messages.flatMap((message) =>
    [...message.matchAll(releaseAsPattern)]
      .map((match) => match[1])
      .filter((version): version is string => version !== undefined),
  );

/** The version a shim records for its component, written as `next: <x.y.z>`. */
export const shimVersion = (content: string): string | undefined =>
  shimNextPattern.exec(content)?.[1];

export type ComponentPin = {
  component: ReleaseComponent;
  /** The one file a pin for this component has to touch. */
  shim: string;
  /** Whether the pull request changes that shim. */
  shimChanged: boolean;
  /** Version the shim records at the pull request head, when it is readable. */
  recorded?: string;
  /** Version a footer confirms, which is what exempts the component. */
  pinned?: string;
};

/**
 * A component counts as pinned only with both halves in place: a shim edit
 * alone moves nothing since release-please reads the version off the footer,
 * and a footer alone can't be attributed without the paths a commit touched.
 */
export const componentPins = ({
  components,
  files,
  footerVersions,
  readShim,
}: {
  components: ReleaseComponent[];
  files: string[];
  footerVersions: string[];
  readShim: (path: string) => string | undefined;
}): ComponentPin[] =>
  components.map((component) => {
    const shim = shimPath(component);
    if (!files.includes(shim)) {
      return { component, shim, shimChanged: false };
    }

    const recorded = shimVersion(readShim(shim) ?? "");
    const pinned =
      recorded !== undefined && footerVersions.includes(recorded) ? recorded : undefined;
    return { component, shim, shimChanged: true, recorded, pinned };
  });

const readLines = (path: string): string[] =>
  readFileSync(path, "utf8")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "");

const readJson = <T>(path: string): T => JSON.parse(readFileSync(path, "utf8")) as T;

/**
 * A shim the pull request deletes, or one under a path this checkout does not
 * have, reads as no pin rather than as a crash.
 */
const readShimFile = (path: string): string | undefined => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
};

const unique = (values: string[]): string[] => [...new Set(values)];

/**
 * Names the half of a pin that is missing. A shim edit without its footer is
 * the likeliest way to follow the procedure and still not pin anything, and a
 * footer whose version drifted from the shim looks identical from here.
 */
const reportHalfDonePins = ({
  pins,
  footerVersions,
}: {
  pins: ComponentPin[];
  footerVersions: string[];
}): void => {
  const halfDone = pins.filter((pin) => pin.pinned === undefined && pin.shimChanged);

  if (halfDone.length > 0) {
    console.error("A pin takes both halves: the shim edit, which is what");
    console.error("routes the footer to one component, and a `Release-As:`");
    console.error("footer naming the version that shim records. These have");
    console.error("the shim edit and no footer to go with it:");
    console.error("");
    for (const pin of halfDone) {
      if (pin.recorded === undefined) {
        console.error(`- ${pin.shim} changed but records no`);
        console.error("  `next: <x.y.z>` version, so no footer can bind to it.");
        continue;
      }
      console.error(`- ${pin.shim} records next: ${pin.recorded},`);
      console.error(`  and no commit carries \`Release-As: ${pin.recorded}\`.`);
    }
    if (footerVersions.length > 0) {
      console.error("");
      console.error(`Footers on this pull request: ${unique(footerVersions).join(", ")}.`);
    }
    console.error("");
    return;
  }

  if (footerVersions.length > 0 && !pins.some((pin) => pin.shimChanged)) {
    console.error(
      `This pull request carries \`Release-As:\` footers (${unique(footerVersions).join(", ")})`,
    );
    console.error("but changes no shim, so nothing routes them to a");
    console.error("component and every one of them reaches all of them.");
    console.error("");
  }
};

/**
 * A pin used to exempt a component here. It no longer does, and #4998 is why:
 * `Release-As:` overrides only the version, so a pinned component still takes
 * another's `BREAKING CHANGE:` note — one squashed message can't carry one pin per component.
 */
const reportPinsDoNotExempt = (pins: ComponentPin[]): void => {
  const pinned = pins.filter((pin) => pin.pinned !== undefined);
  if (pinned.length === 0) return;

  console.error("A pin does not exempt a component from this check.");
  console.error("`Release-As:` fixes the version and nothing else, so these");
  console.error("still take the break into their own changelog:");
  console.error("");
  for (const pin of pinned) {
    console.error(`- ${pin.component.name}, pinned to ${pin.pinned}`);
  }
  console.error("");
};

const report = ({
  pins,
  versions,
  footerVersions,
}: {
  pins: ComponentPin[];
  /** Current version per component path, from the release-please manifest. */
  versions: Record<string, string>;
  footerVersions: string[];
}): void => {
  console.error("This pull request carries a breaking-change marker and touches more than");
  console.error("one release component. release-please splits commits by path");
  console.error("but applies the whole commit message to every component the");
  console.error("commit touched, so the break reaches every one of these:");
  console.error("");
  for (const pin of pins) {
    const current = versions[pin.component.path] ?? "unknown";
    const pinned = pin.pinned === undefined ? "" : `, pinned to ${pin.pinned}`;
    console.error(`- ${pin.component.name} (${pin.component.path}), now ${current}${pinned}`);
  }
  console.error("");
  reportPinsDoNotExempt(pins);
  reportHalfDonePins({ pins, footerVersions });
  console.error("If the break really does apply to all of them, add the");
  console.error(`\`${acknowledgementLabel}\` label and this check passes.`);
  console.error("");
  console.error("Otherwise split the change so the breaking commit touches");
  console.error("one component. Land the incidental part as its own");
  console.error("non-breaking pull request. That is the only thing that keeps");
  console.error("one component's break out of another's release entirely.");
  console.error("");
  console.error("See dev/docs/RELEASES.md for the whole procedure.");
};

export type MajorApproval = { approved: true } | { approved: false; reason: string };

/**
 * A breaking marker releases a major, so it takes a second person: someone
 * other than the author adds the `major-release` label. Agents push under
 * their person's account, so an author's own label proves nothing.
 */
export const majorApproval = ({
  acknowledgedBy,
  author,
}: {
  acknowledgedBy?: string;
  author?: string;
}): MajorApproval => {
  if (!acknowledgedBy) {
    return { approved: false, reason: `no \`${majorReleaseLabel}\` label` };
  }
  if (acknowledgedBy.endsWith("[bot]")) {
    return {
      approved: false,
      reason: `\`${majorReleaseLabel}\` was added by a bot, ${acknowledgedBy}`,
    };
  }
  if (author !== undefined && acknowledgedBy.toLowerCase() === author.toLowerCase()) {
    return {
      approved: false,
      reason: `\`${majorReleaseLabel}\` was added by the author, ${author}`,
    };
  }
  return { approved: true };
};

const reportUnapprovedMajor = ({
  bumped,
  versions,
  reason,
}: {
  bumped: ReleaseComponent[];
  versions: Record<string, string>;
  reason: string;
}): void => {
  console.error("This pull request carries a breaking-change marker (a `!` before");
  console.error("the colon, or a `BREAKING CHANGE:` footer), so merging it releases");
  console.error("a new major version of:");
  console.error("");
  for (const component of bumped) {
    const current = versions[component.path] ?? "unknown";
    console.error(`- ${component.name} (${component.path}), now ${current}`);
  }
  console.error("");
  console.error(`It is not approved: ${reason}.`);
  console.error("");
  console.error("If the change is not breaking for people running this release,");
  console.error("drop the `!` from the title and every commit, and any");
  console.error("`BREAKING CHANGE:` footer. Most changes are not breaking.");
  console.error("");
  console.error("If a major is really wanted, someone other than the author adds");
  console.error(`the \`${majorReleaseLabel}\` label. See dev/docs/RELEASES.md.`);
  console.error("");
};

type Flags = {
  positional: string[];
  majorAcknowledgedBy?: string;
  author?: string;
  multiComponentAcknowledged: boolean;
};

export const parseFlags = (argv: string[]): Flags => {
  const flags: Flags = { positional: [], multiComponentAcknowledged: false };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "--multi-component-acknowledged") {
      flags.multiComponentAcknowledged = true;
    } else if (arg === "--major-acknowledged-by") {
      flags.majorAcknowledgedBy = argv[++index] || undefined;
    } else if (arg === "--author") {
      flags.author = argv[++index] || undefined;
    } else if (arg !== undefined) {
      flags.positional.push(arg);
    }
  }
  return flags;
};

/** True when the scope check fails; it is skipped under `multi-component-major`. */
const scopeFails = ({
  repoRoot,
  files,
  messages,
  bumped,
  versions,
  acknowledged,
}: {
  repoRoot: string;
  files: string[];
  messages: string[];
  bumped: ReleaseComponent[];
  versions: Record<string, string>;
  acknowledged: boolean;
}): boolean => {
  if (bumped.length <= 1) {
    console.log(`breaking change scoped to ${bumped[0]?.name ?? "no release component"}`);
    return false;
  }
  if (acknowledged) {
    console.log(
      `${acknowledgementLabel} label present, a major on every touched component is intended`,
    );
    return false;
  }
  // Pins are read only to report them: see reportPinsDoNotExempt.
  const footerVersions = releaseAsVersions(messages);
  const pins = componentPins({
    components: bumped,
    files,
    footerVersions,
    readShim: (path) => readShimFile(resolve(repoRoot, path)),
  });
  report({ pins, versions, footerVersions });
  return true;
};

const main = (): number => {
  const flags = parseFlags(process.argv.slice(2));
  const [repoRootArg, filesArg, messagesArg] = flags.positional;
  const repoRoot = repoRootArg ?? defaultRepoRoot;
  if (!filesArg || !messagesArg) {
    console.error(
      "usage: guard-breaking-change-scope.ts <repo-root> <changed-files> <commit-messages>" +
        " [--author <login>] [--major-acknowledged-by <login>] [--multi-component-acknowledged]",
    );
    return 2;
  }

  const messages = readLines(messagesArg).map((line) => JSON.parse(line) as string);
  if (!carriesBreakingChange(messages)) {
    console.log("no breaking-change marker, release scope check skipped");
    return 0;
  }

  const files = readLines(filesArg);
  const components = releaseComponents(
    readJson<ReleasePleaseConfig>(resolve(repoRoot, configFile)),
  );
  const bumped = bumpedComponents(files, components);
  const versions = readJson<Record<string, string>>(resolve(repoRoot, manifestFile));

  const approval = majorApproval({
    acknowledgedBy: flags.majorAcknowledgedBy,
    author: flags.author,
  });
  if (bumped.length > 0 && !approval.approved) {
    reportUnapprovedMajor({ bumped, versions, reason: approval.reason });
  }
  const majorFails = bumped.length > 0 && !approval.approved;
  if (bumped.length > 0 && approval.approved) {
    console.log(`major release approved by ${flags.majorAcknowledgedBy}`);
  }

  const scope = scopeFails({
    repoRoot,
    files,
    messages,
    bumped,
    versions,
    acknowledged: flags.multiComponentAcknowledged,
  });
  return majorFails || scope ? 1 : 0;
};

const isEntrypoint = (): boolean =>
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isEntrypoint()) {
  process.exitCode = main();
}
