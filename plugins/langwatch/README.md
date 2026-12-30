# LangWatch agent plugin

One plugin directory, installable by two ecosystems.

- **Claude Code** reads `.claude-plugin/plugin.json` and the hooks beside it.
- **Any [Agent Plugins 1.0](https://agent-plugins.org) client** reads the root
  `plugin.json` and the `skills/` directory.

## What it does

**Session context capture.** The plugin's hooks run at the start and end of a
session, after each turn, on each prompt, and after a Bash call that runs
`langwatch ingest context`. When there is something to report, they start the
`langwatch` CLI installed on your machine, which posts log records. That is what
lets a coding-agent session's traces be joined to the code it worked on.

The records go to the LangWatch endpoint you signed in to (default
`https://app.langwatch.ai`), to the one `langwatch instrument` set for Claude
Code, or to the OTLP endpoint set in the hook's environment. With none of these,
nothing is posted. A record can carry:

- the `origin` remote's host, owner and name, the branch, and the worktree name
- the session id and the session name, which may be one you typed, one Claude
  Code generated, or one from the tool that started the session. A session with
  no name sends Claude Code's placeholder, which contains the folder's name.
- the parent session id, the subagent id, the current trace and span ids, and a
  mark on a session that keeps no transcript
- custom session attributes, from the attribute providers installed on your
  machine. A provider reads the full prompt and decides what to return, so its
  attributes can hold text from it, whatever `OTEL_LOG_USER_PROMPTS` says.
- for a session with no name, the first line of your first prompt (up to 120
  characters) as its title, only when `OTEL_LOG_USER_PROMPTS` is on. The
  telemetry setup `langwatch` writes for Claude Code turns it on.

Each record also names the agent and the CLI version. A repository context that
has not changed is not posted again. If LangWatch rejects your personal ingest
key, the CLI may ask LangWatch for a new one.

Apart from the prompt text above, the hooks do not send your code or file
contents, and they never fail a session. The telemetry Claude Code itself
exports is separate from these hooks and can carry prompts, responses and tool
content. Privacy policy: https://langwatch.ai/legal/privacy-policy

**A skill.** `skills/langwatch` teaches the agent to read traces back with the
`langwatch` CLI: search, fetch a trace, print a coding-agent transcript, list a
session's events.

## How the hooks run

The plugin carries no hook logic. Its hooks run `scripts/launch.mjs`, and the
launcher runs the installed `langwatch` CLI: `langwatch ingest hook
claude-code` for the session context, `langwatch ingest guidance claude-code`
for the guidance the session reads at start. When a session ends without a
transcript (a run started with `--no-session-persistence`), the launcher runs
`langwatch ingest hook claude-code` once more in the background, which keeps
that run off the Sessions list even when its model call failed. A fix to either command reaches
you with the next CLI release (`npm install -g langwatch`), with no plugin
update needed.

The launcher looks for the CLI in two places, in order:

1. The node binary and entry script the CLI recorded about itself in
   `~/.langwatch/config.json` the last time you ran `langwatch login`,
   `langwatch claude` or `langwatch instrument`. This is what still finds the
   CLI when Claude Code was started from a desktop app whose PATH has no
   version manager on it. A recorded path that no longer exists is skipped.
2. `langwatch` on PATH.

With no CLI anywhere, the launcher exits zero and tells the session once that
the CLI is not installed and how to install it.

Both CLI commands accept and ignore arguments they do not know and always exit
zero, and the launcher exits zero whatever the CLI did, so any version of the
plugin runs with any version of the CLI and a hook is never why a session
broke.

## Install

In Claude Code:

```bash
claude plugin marketplace add langwatch/agent-plugin
claude plugin install langwatch@langwatch
```

`langwatch claude` sets this up for you, so you only need the commands above if
you are wiring it by hand.

In an Agent Plugins client, install this directory the way that client installs
portable plugins. Portable installs get the skill; hooks are a Claude Code
feature and are ignored elsewhere.

## Sign in

The hook posts to whichever control plane the CLI is signed in to, using the
ingest key stored in `~/.langwatch/config.json`. Without one, it stays quiet.

```bash
npm install -g langwatch
langwatch login
```

An `OTEL_EXPORTER_OTLP_ENDPOINT` (or the logs-specific variable) in the
environment takes precedence over the signed-in control plane, so an existing
collector keeps receiving the record.

## Uninstall

```bash
claude plugin uninstall langwatch@langwatch
claude plugin marketplace remove langwatch
```

## Where the source lives

This repository is published from
[`langwatch/langwatch`](https://github.com/langwatch/langwatch) under
`plugins/langwatch`. Open issues and pull requests there.
