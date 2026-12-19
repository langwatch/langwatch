# Releases

Releases are cut by [release-please](https://github.com/googleapis/release-please) from
conventional commits on `main`. Config lives in `.github/release-please-config.json`,
current versions in `.github/.release-please-manifest.json`.

This repo publishes nine independently versioned components:

| component                                 | path                           | shim                                                |
| ----------------------------------------- | ------------------------------ | --------------------------------------------------- |
| `langwatch` (the product, charts and app) | `.`                            | `.release-please-shim`                              |
| `typescript-sdk`                          | `sdks/typescript`              | `sdks/typescript/.release-please-shim`              |
| `python-sdk`                              | `sdks/python`                  | `sdks/python/.release-please-shim`                  |
| `sdk-go`                                  | `sdks/go`                      | `sdks/go/.release-please-shim`                      |
| `mcp-server`                              | `mcp/typescript`               | `mcp/typescript/.release-please-shim`               |
| `langevals`                               | `services/langevals`           | `services/langevals/.release-please-shim`           |
| `clickhouse-serverless`                   | `charts/clickhouse-serverless` | `charts/clickhouse-serverless/.release-please-shim` |
| `skills`                                  | `skills`                       | `skills/.release-please-shim`                       |
| `agent-plugin`                            | `plugins/langwatch`            | `plugins/langwatch/.release-please-shim`            |

Each gets its own release PR, its own tag and its own changelog.

## A major takes a second person

A `!` before the colon in the PR title or any commit, or a `BREAKING CHANGE:` footer,
makes release-please propose a new major for every component the PR touches. Most
changes are not breaking for people running a release: a feature that changes a
default, removes an unused path or reshapes internal data is a `feat` or `fix`.

The `pr-conventions` check fails a PR that carries a breaking marker unless it has the
**`major-release`** label, added by someone other than the PR author and not by a bot.
Agents push under their person's account, so the author adding it proves nothing.
If the change is not breaking, drop the marker instead.

#10483 is why. It was retitled with `!` and labelled `multi-component-major` by its
author. That label skipped the whole check, and five release PRs regenerated as majors
(langwatch 4.0.0 among them) for a change that broke nothing. The fix was an override
in the merged PR's description, which release-please reads in place of the squash
commit message:

```
BEGIN_COMMIT_OVERRIDE
feat(scenario): drop fixtures, parameters take plain or JSON values (#10483)
END_COMMIT_OVERRIDE
```

Then run the `release-please-sdks` workflow (`gh workflow run release-please-sdks.yml`)
and check the release PRs regenerated. The override corrects the changelog as well as
the version, which `Release-As:` does not.

## A breaking change belongs to one component

release-please decides which components a commit affects **by path**, then applies
the **whole commit message** to every one of them. It has no way to say "this break
is only about the SDK". So a single commit that carries a `!` marker or a
`BREAKING CHANGE:` footer and touches three components proposes three majors.

That has happened repeatedly:

- #6600 removed the legacy Ragas evaluators. Breaking for the product, correctly.
  It also touched two files under `sdks/typescript`, a doc comment and a unit test,
  and 57 under `services/langevals`. All three were proposed as majors.
- #6641 changed MCP server auth. It touched fifteen files under `mcp/typescript`
  and one at the root, `SECURITY.md`. That one root file pulled the break into the
  product changelog.

**So: keep a breaking change inside one component.** If the same work has to touch
another component, land the incidental part in a separate non-breaking PR. That is
the only thing that keeps one component's break out of another's release.

The `pr-conventions` check enforces this on every PR. It fails when the PR title or any
of its commits carries a breaking marker and the changed files span more than one
component. If the break really does apply to all of them, add the
**`multi-component-major`** label and the scope part of the check passes. Reach for
that label only when every one of those majors is wanted. It does not replace the
`major-release` approval above.

**A pin does not exempt a PR from this.** It used to, and #4998 is why it no longer
does. That PR carried two Go SDK breaks alongside ordinary platform code, pinned
the platform to 3.13.0 exactly as this document then described, and the guard
passed it. Two things went wrong at once:

- `Release-As:` overrides the **version and nothing else**. Even a pin that applies
  leaves the other component's `BREAKING CHANGE:` note in the pinned component's
  changelog. A Go SDK break was filed under the platform's release.
- Squash is this repository's only merge method, and `squash_merge_commit_message`
  is `COMMIT_MESSAGES`, so seventeen commits became one whose body is all of theirs
  concatenated — two competing `Release-As:` footers at lines 353 and 372 of a
  402-line message. The platform pin did not apply. It released 4.0.0 rather than
  the 3.13.0 it asked for, release PR #6787 stalled on a major nobody wanted, and
  the #6842 Helm chart fix waited behind it.

It reads the title and the commits because a squash merge builds the commit from
exactly those two. It deliberately does not read the PR description, which never
reaches `main` on its own and which a release PR fills with a changelog restating
every break it ships.

## Pinning a version release-please got wrong

`Release-As:` beats every other signal. release-please reads it per commit, so the
same path splitting that spreads a breaking marker also routes the override. A
commit that touches exactly one component's paths reaches exactly that component.

That is what the `.release-please-shim` files are for. They exist only to give each
component a file to touch.

1. Branch from latest `main`.
2. Edit **one** shim, the one belonging to the component you are pinning. Bump its
   marker number and record the version you are aiming at.
3. Commit that one file. Put `Release-As: <x.y.z>` as the last line of the message,
   and put **exactly one** such footer in it.
4. Open the PR, then **squash and merge it keeping the commit message body**. The
   footer has to reach `main` inside the commit message. A single-commit PR already
   squashes to the right body. Replacing that body with the PR description drops
   the footer and the override silently does nothing.
5. Confirm the release PR regenerated to the version you asked for. Do not assume it.

**One pin per pull request.** Squash is the only merge method here, so several pin
commits on one branch become a single commit whose body is all of theirs
concatenated, and one message cannot carry one pin per component. #4998 came out
of the squash with two competing footers and the platform pin did not apply. To pin
several components, open one PR per component. #3627 pinned six at once from a
single branch and predates that being understood; do not copy it.

A pin fixes a version release-please got wrong. It does **not** scope a breaking
change — see the previous section — so the `pr-conventions` check reads pins only to
report them, and a breaking PR that spans components fails whether or not it pins
anything. The guard still requires both halves of a pin and binds them by version:
the component's shim has to be among the changed files, and some commit has to
carry a `Release-As:` footer naming the version that shim records after `next:`. A
changed shim with no footer naming its version fails by name, which catches a pin
that would have done nothing before merge rather than after the release PR
regenerates.

Worked examples: #6704 pinned the root package to 3.10.0, #6734 pinned the
typescript SDK to 1.3.0, and #6918 pinned it back to 3.13.0 after #4998.

## Why not just configure it away

`exclude-paths` cannot express this. release-please matches it by directory prefix
only, with no globs, and drops a commit from a component only when _every_ touched
file of that component is excluded. Excluding "tests" or "internal CLI code" is not
expressible, and would not have helped #6600 anyway: the file that dragged the SDK
to a major was ordinary SDK source.

Per-package `versioning: always-bump-minor` would cap majors, including deliberate
ones, so a genuine break would ship silently mis-versioned. Worse than the problem.

## The TypeScript SDK's 2.x line

langwatch 3.x needs OpenTelemetry JS 3.x. Apps still on OpenTelemetry JS 2.x
cannot move to it: 2.x needs `@opentelemetry/api` below 1.10 and 3.x needs
1.10.x, so no single release serves both. Those apps stay on 2.x, which keeps
getting fixes from `release/typescript-sdk-2.x`, cut at `typescript-sdk@v2.6.0`.

To copy a fix there, add the `backport-sdk-2.x` label to its pull request,
before or after it merges. `backport-sdk-2x.yml` cherry-picks the merged
squash commit onto the 2.x branch and opens a pull request there with the same
title. If it does not apply cleanly, the workflow comments on the original pull
request, and the copy is made by hand: branch from `release/typescript-sdk-2.x`,
cherry-pick, resolve, open a pull request into it. The label only works on pull
requests from this repository; a fix from a fork is copied by hand the same way.

On the 2.x branch, `release-please-sdk-2x.yml` turns merged fixes into a
release PR for the next 2.x version. Merging it tags `typescript-sdk@v2.x.y`,
and `sdk-javascript-cd.yml` publishes it under the npm `v2-latest` tag, so
`latest` stays on 3.x: `npm install langwatch` gets 3.x and
`npm install langwatch@v2-latest` gets the newest 2.x. (npm rejects a bare `v2`
as a tag, because it reads as a version range.)
