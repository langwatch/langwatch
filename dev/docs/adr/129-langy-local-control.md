# ADR-129: Langy works on the developer's code through a shared local folder

**Date:** 2026-09-02

**Status:** Accepted

## Context

Langy can change a customer's code in one way: through the organization GitHub App (ADR on `specs/langy/langy-github-prs.feature`). The worker clones the repository into its sandbox, commits as the bot and opens a pull request. That path is correct for a team that reviews every change, and slow for a developer who sits at the machine where the code already is: the sandbox has no local toolchain, no `.env`, no running server, and every check waits for CI.

The skills that lead to code changes (`tracing`, `connect-agent`, `scenarios`, `prompts`) end with instructions for the user to apply by hand. Langy never offers to do the change, and never asks how it should reach the code.

A cloud agent that runs commands on the developer's own machine is an established pattern. Claude Code Remote Control, Cursor self-hosted machines and VS Code Remote Tunnels all open an outbound connection from the machine and let the remote side run commands there, with a local permission layer. Opik ships `opik connect`, a bridge daemon that long-polls its backend and executes file and shell commands in the repository. Its bug history shows the failure modes to design out: a regex blocklist that missed `rm -rf .`, sub-second polling throttled by corporate proxies, Ctrl-C that left the UI green until a heartbeat expired, orphan processes, and a name that changed twice.

The platform already has the building blocks. Connected agents (ADR-128) open an outbound WebSocket to the app, register with presence in Redis, receive calls dispatched through Redis so any pod can serve the socket, and fall back to long-poll routes. The Langy worker reaches the app directly with its per-conversation session key. The ui-actions channel (`langwatch ui call`) already blocks a worker tool while the app relays a request to the browser and back. The choices card (ADR-060) already renders a question and records the answer as an event.

## Decision

We will ship **local control**: `langwatch langy --share-control` shares the current folder with one Langy conversation, and Langy gets tools that read, edit and run commands in that folder on the developer's machine.

### Code access is a question Langy asks once

Langy calls a `code_access` tool before the first change to the customer's program. When the conversation already has a folder connected, or the user remembered GitHub, the tool answers at once. Otherwise it renders the **code access card** with two options, share the local folder or use GitHub, and ends the turn. GitHub keeps the existing flow. A remembered GitHub choice is stored on the user, shown as a status card on later turns with a Change action, and can be cleared in the integrations settings. Platform-only work never asks.

### The CLI is the trust boundary

`langwatch langy --share-control` runs on the device session. The code access card records a control request bound to the conversation, the user and the project, valid for fifteen minutes. The CLI lists the open requests of the signed-in user and asks for approval in the terminal. Approval mints a Langy session key for that conversation through the existing session key service, and the CLI connects with it. No pairing code, no new token kind, no unauthenticated route.

The CLI holds the folder root, the read-only allowlist, the session grants and the skip-permissions state. Read-only commands and file edits inside the folder run without a prompt. Every other command blocks until the user answers a permission card in the chat: allow once, allow this pattern for the session, or deny. Paths outside the folder, `sudo` and secret files are refused with a pushback the model can act on. The read-only set is fixed and decided by parsing, never by the model. A pattern grant follows Claude Code: the command name plus its first argument, or the command name with a wildcard.

Skip permissions is one explicit user action per conversation. The server gates it on the model that runs the conversation: each provider carries a list of model patterns allowed to skip, with defaults only for OpenAI and Anthropic frontier models. The CLI records the consent, prints it, and keeps the path guard on.

### One user wait for permissions and questions

The worker gets a `question` tool as well. Both the permission card and the question card use the same server primitive, the **user wait**: the worker tool posts the ask to the app, the app writes a durable conversation event and a live stream entry, the panel renders the card while the turn is in flight, the user answers through tRPC, and the tool returns the answer. The turn keeps its plan. A wait past its budget returns a "no answer yet" result so Langy ends the turn in words; a later answer to a question travels as the next user message, which the choices card already supports. A late permission answer is expired.

### Transport is the connected-agents relay

The CLI opens an outbound WebSocket to `/api/v1/langy/control/connect`, with the three long-poll routes as the fallback. The worker starts a call with one HTTP request and long-polls the result with a twenty second hold. Call envelopes, results and approval state live in Redis so the worker's request and the CLI's socket can land on different pods. Presence is one workspace per conversation with a thirty second TTL. Connection is per conversation; Ctrl-C sends an explicit deregister.

The register frame carries an environment checklist: root, git branch and remote, dirty state, operating system, node and python versions, `gh` authentication state and package manager. Command output is returned when the command ends, capped at 64 KiB with the log path for the rest. Background commands return the process id and a log path under the folder's `.langwatch` directory.

### Names

The new command is `langwatch langy` with the flag `--share-control`. A bare `langwatch langy` does the same today; the flag keeps its meaning when a bare `langwatch langy` becomes a terminal chat with Langy. The tunnel of ADR-098 is documented as `langwatch agent tunnel`; `agent dev` stays as a hidden alias.

## Rationale / Trade-offs

Commands run on the developer's machine and not in the sandbox because the point is the developer's toolchain: `git`, `gh`, the package manager, the running server and the checks the project already has. A file sync would still leave all of that in the sandbox. Explicit `local_*` tools, instead of a transparent remount of the built-in tools, keep the model aware of where a call runs and let the card name the machine.

The CLI decides what runs because the machine is the customer's. The server relays a human answer and can gate one escalation, and nothing else the server does can widen what the CLI allows. An allowlist with a prompt was chosen over a blocklist because every blocklist in the precedent set was bypassed within months.

Login instead of a pairing code costs a browser login on first use and removes a token kind, an unauthenticated route and a copy step from the card. The approval in the terminal is the consent, on the machine that grants it.

A mid-turn wait instead of ending the turn keeps the model's plan and its context, which is what a permission prompt needs. The wait budget and the late-answer path keep a card from dying when the user walks away.

## Consequences

The tracing, connect-agent, scenarios and prompts skills change from instructions to offers. Langy asks how to reach the code once per conversation and then works in a branch of the developer's own checkout, runs the project's checks, commits, pushes and opens the pull request with the developer's own `gh` when it is authenticated.

The app gains one WebSocket path, three long-poll routes, a Redis key family, six conversation events, two cards and one chip. The worker gains the `code_access`, `question` and `local_*` tools. `User` gains a code access preference column and `ModelProvider` gains the skip-permissions model list. Self-hosted deployments need the WebSocket upgrade on `/api/v1/langy/control/connect` and a read timeout above the long-poll hold, the same requirement ADR-128 added. The control routes are public on purpose: the developer's machine dials them from outside the cluster, so they live under `/api/v1` like the connected-agents relay and not under `/api/internal`, which the chart blackholes. The upgrade authenticates with the bearer session key only and checks no `Origin` header, so the dev proxy and the ingress need no per-path entry.

Live command output does not stream into the panel in this version, because the pi harness drops `tool_update`. A permission card was answered in the panel alone at first; the amendment below adds the terminal as a second place to answer.

## Amendment (2026-09-05): the terminal answers too, and the first answer wins

The consequence above said a terminal answer to a permission card was not in
this version and that the terminal points at the panel. It is in now.

The developer is already in the terminal when the ask arrives, so sending them
to the browser for one keystroke costs them the flow they came for. The command
line draws a selector under the transcript: allow the pattern for this session,
allow once, or deny with an optional line of pushback. It applies its own answer
at once, because it is the trust boundary and holds the grants, and reports it
to the platform with one new CLI frame, `permission_answered`. Not a terminal
(a pipe, CI) draws no selector, and the card is then the only way to answer.

Both places stay open, and the FIRST answer wins. The card settles from the
terminal frame and says where the answer came from ("Answered in the terminal:
allowed "uv" for this session"), so a card that settles while nobody touched it
is not a mystery. A `permission_answered` frame for a wait the card already
settled is ignored, and a `permission` frame the platform sends for a card the
terminal already answered is dropped by the command line, which has run or
refused the call by then. `source` (`panel` or `terminal`, absent reads as
`panel`) travels on the wait answer, the `user_wait_ended` event, the fold, the
durable local record and the live entry, so every tab reads the same thing.

The skip-all-permissions switch stays on the card alone: the platform gates it
on the model, and that gate has no counterpart in the terminal.

## Amendment (2026-09-06): Langy runs locally with nothing typed by hand

Local control shares the developer's folder with a Langy conversation, and the
conversation runs in a manager that `pnpm dev` did not start. Five separate
things stood between a checkout and a turn that answers, each failing at a
different distance: the control plane read `OPENCODE_AGENT_URL` while the chart,
the docs and the launcher all set `LANGY_AGENT_URL` (the rename ADR-047 records
was never finished in the application's config, so a chart install dispatched
nowhere either); `dev/scripts/dev-stack.sh` never sourced the lane planner that
was written for it; the planner skipped unless four settings had been pasted out
of the dogfood doctor; the panel's rollout flag is off by default; and the pi
worker binary is built by a command nothing names at the right moment.

The launcher now owns all of it. It writes the Langy block into `.env` on its
first run — the shared secret, the session and workspace roots, the ADR-033
isolation bypass, and `release_langy_enabled` added to the forced-flag list
rather than over it — the same way it already generates the three AI Gateway
secrets a fresh clone cannot boot without, and only ever for a key that is
missing or empty. Then it plans the langy lane beside nlpgo and the gateway and
prints one line naming the harness, the isolation posture, the address the app
dials and the worker binary the manager will spawn. The manager says the same
four things in its own startup line, because until now a manager with the
sandbox off and one with it on logged identically.

**These defaults are development only, and by environment rather than by a flag
anyone can pass.** The launcher writes nothing when `NODE_ENV` is `production`,
and `LoadConfig` in `services/langyagent` refuses
`LANGY_UNSAFE_DEV_DISABLE_ISOLATION` unless `ENVIRONMENT` is one of `local`,
`dev`, `development` or `test` — an allowlist, so an unknown environment name
fails closed. Nothing about a deployed install changes: the chart still supplies
the URL and the secret, the manager still runs the per-worker UID sandbox under
gVisor, and the rollout flag is still opened one cohort at a time.

The harness needed no switch. `services/langyagent` has one code path, and it
spawns the pi worker; the `harness` field on the worker credentials contract and
the `LangyHarnessPort` that would fill it are vestigial — no composition root
supplies the port, and the manager would ignore the field. They want deleting in
their own change.

haven follows the same environment rule. It resolves the langy isolation tier
once, before the stack is built — the tier is persisted on the stack, threaded
into the overlay, the plan, `restart` and the reconcile guard, so a tier settled
later would be a different tier in each of them — and it resolves it from the two
developer flags **and the machine**. On a development stack with no container
runtime reachable it now chooses the host tier instead of deselecting langy and
naming the opt-in, because a local orchestrator that runs no manager at all is
the worse of the two answers. What made the fallback unacceptable was silence, so
it is not silent: `up` prints one line naming the cause, the consequence and the
refusal (`no container runtime; running langyagent on the host because this is a
development stack; set LANGY_UNSAFE_HOST_ACCESS=0 to refuse`). An explicit
`LANGY_UNSAFE_HOST_ACCESS=0` is honoured, and a stack whose `NODE_ENV` or
`ENVIRONMENT` names anything outside `local`, `dev`, `development` and `test`
keeps today's fail-closed behaviour unchanged — the same allowlist the manager
enforces, so an unknown name fails closed on both sides.

## Amendment (2026-09-13): git runs without a card, the destructive forms still ask

The decision above sent every git write to a permission card, so one run of a
code change asked for the branch, the staging, the commit and the push in turn.
The folder is the developer's own checkout, the commits carry their own git
identity, and Langy only ever works on a `langy/*` branch of it, so those are
the writes a person expects an agent in their repository to make. Git now runs
with no card, reads and ordinary writes alike, from the allowlist in
`ALLOWED_GIT_SUBCOMMANDS`. The destructive forms stay behind the card, decided
by parsing and never by the model's opinion: a force push, a push that deletes a
remote branch, `reset --hard`, `clean -f`, a checkout or restore that overwrites
the working tree, `branch -D`, `stash drop` and `stash clear`, `filter-branch`,
`filter-repo`, `reflog expire`, `gc --prune=now`, `worktree remove --force`,
`rm -f`, `update-ref -d`, and `config` written to the global or system scope; a
session grant for one of them names that form, so allowing a force push does not
allow every push.

## Amendment (2026-12-24): what runs without a card is read from the words, by option

The 2026-09-13 amendment let a git subcommand run with any option, and read a
command's words as the shell would leave them. Both are narrowed here, so a
command that runs without a card cannot start another program or write outside
the folder.

- **Only a plain command runs without a card.** The whole text must fit a small
  grammar (`plain-command.ts`) that bash cannot read in another way, checked in
  one pass: words of letters, digits and `_./,:=+@%^*?-`, with `~`, `[` and `]`
  only inside a word; a single-quoted string with no `$`,
  backtick or quote in it (a backslash is kept, for `printf '%s\n'`); a
  double-quoted string with no backslash, `$`, backtick or nested quote; the
  separators `&&`, `||`, `;`, `|` and a newline; the redirects `>`, `>>`, `<`,
  `2>`, `2>>`; an output copy such as `2>&1` or `>&2` that ends at a blank or a
  separator, read by one function (`outputCopyAt`) that the policy's parse uses
  too, so the two cannot split it differently; a backslash before a newline only
  after a blank;
  `@{n}` after a ref; and a here-document only with a plain quoted delimiter
  such as `'EOF'`. Anything else asks, under a session grant too: a variable, a
  brace list, `$'...'`, a tilde that names a user, a `#`, a lone `&`, a
  subshell, `<<<`, an unquoted delimiter. Skip mode still runs it. The rest of
  the rules read the words of a command that fits. After the refusals, a line
  past `LINE_LIMITS` (4,000 characters, 50 parts, 50 wildcards, quoted ones
  included, or 5,000 matches of all wildcards together) asks at once under any
  grant, since reading it would hold up the session; skip mode runs it. The
  match limit is measured: in a folder of 5,000 files the slowest line within
  it was decided in under half a second, and two whole-folder wildcards in one
  git command took 0.9 s. A card frame cuts any text longer than the platform
  takes and says how many characters it leaves out; the terminal prints all.
- **A wildcard runs only where it cannot stand for an option.** For git and for
  a read-only command with an option that writes or runs a program (`sort`,
  `uniq`, `diff`, `file`, `tree`, `date`), any word that starts with a wildcard
  asks, as it can match a file named like an option; `./*.ts` runs. `wc -l *.ts`
  and `du -sh *.log` run, as neither command has such an option.
- **Options are an exact allow list.** `GIT_SUBCOMMAND_OPTIONS` names, per git
  subcommand, the options that run without a card, and `READ_ONLY_COMMAND_RULES`
  does the same for `ls`, `cat`, `head`, `wc`, `sort`, `du` and the other
  read-only commands; any other option asks, and so does a shortened long
  option. A `--no-` form runs only when it is on the list itself
  (`GIT_NEGATED_OPTIONS` for git), and no mode of `git config` has one. A
  bundle of short options (`-qn`) runs only when every letter is a listed flag;
  a letter that takes a value may only end it and take the next word
  (`-am msg`). A value joined to a letter runs, as the command takes all of it
  (`-uno`, `-k2nr`), except for `tree`, which runs one only with no letter in
  it, since `tree -L2o` reads the `o` as `-o`. A read-only command takes a number that
  starts with a dash as a value (`head -n -1`). Git is read the way git reads it: an option takes a value only as
  that subcommand documents, a value that starts with `-` asks, and `git stash`
  is read per verb. Options before the subcommand come from a short list
  (`--no-pager`, `--no-optional-locks`, the pathspec switches); `-c`,
  `--exec-path` and `--config-env` ask. One grant pattern names everything
  unusual on the line: the destructive form, the exact set of unnamed options,
  a repository in a folder and a path in the git directory, a path an
  unquoted wildcard matches included (`git push --force --receive-pack to a folder`; for a bare repository in the
  folder, `git push --force into the git directory to a folder`, while a fetch,
  pull or ls-remote only reads it: `git fetch to a folder`), and the card's reason says
  each of them, so a grant missing one of them asks. An allowlist that grows by one line per
  option was chosen over a list of bad options, which would have to grow with
  every git release.
- **`git config` runs only when it reads.** Git reads its options only up to
  the first operand, so a word after the key is a value whatever it looks like.
  A set, an add, an unset or an edit asks as a change to the repository;
  `--get`, `--get-all`, `--get-regexp`, `--list`, a bare key and the `get` and
  `list` verbs run.
- **A repository on this machine asks.** A fetch, pull, push or ls-remote whose
  repository is a folder (written as a path, `file:`, or a bare word that names a
  directory in the folder, or an unquoted wildcard), and a `git remote add` or
  `set-url` with such a url, ask: git runs its own programs there under that folder's settings.
- **`printf -v` asks, and `env` keeps the git settings.** `env NAME=value` runs
  only for the variables that change how output reads (the language, the time
  zone, colour, the terminal). `env -i`, `--ignore-environment`, `env -` and an
  `env` that unsets a `GIT_` name, in any spelling, ask: they would drop the git
  settings below. The file `git commit -F` or `--file` names, written any way,
  is judged as a path: one outside the folder is refused, a secret name asks.
- **A write under `.git` asks**, in any letter case and through a link that
  resolves there, and so does a write inside a bare repository kept in the
  folder, and any git command with an operand that is or lies inside `.git` or
  such a repository, the target included (`git mv f .git/x`,
  `git mv -f d/config backup.git`): git
  keeps the settings and hooks it runs in those directories. `.gitattributes`
  keeps running without a card. It names drivers (`diff=`, `filter=`, `merge=`)
  whose commands live only in git config, so on its own it cannot start
  anything the developer's config does not already define.
- **A command that ran without a card runs git with `core.hooksPath=/dev/null`,
  `safe.bareRepository=explicit`, `protocol.ext.allow=never` and
  `protocol.file.allow=never`,** set through `GIT_CONFIG_COUNT` in its
  environment, in the background too. The last one keeps a repository in a
  folder of this machine behind the card even when a remote's name points
  there; a developer's own remote of that kind fails without a card rather than
  asking, which is rare enough to accept. A hook is a program the folder holds,
  and a file edit runs without a card, so a commit with no card must not run one
  (husky keeps its hooks in the working tree). Judging hooks when the command is
  decided would miss one a checkout earlier in the same chain brings in, so they
  are turned off where the command starts, as `tools/thuishaven/app/pr.go` does
  for `worktree add`. A command the developer answered runs the way their own
  git does, every time: one allowed once, one a session grant covers, and every
  command while permission checks are off, a plain `git commit` included. `safe.bareRepository` needs git 2.38 or later and
  `GIT_CONFIG_COUNT` git 2.31; older git ignores them.
- **A command without a card does not go through the folder's own stand-ins**
  (`folder-programs.ts`). It finds its programs outside the folder, so
  `node_modules/.bin` on the PATH is left out; a version or `which` of a program
  the folder provides asks, and so does the version of `pnpm`, `yarn` and
  `cargo`, which the folder chooses. A wildcard is followed
  through the folder before it runs, and asks when it cannot be followed to its
  end; a match that leaves the folder is refused like that path; a segment
  that starts with a dot is also tried against `.` and `..`, which readdir never
  lists and older shells match there (bash 3.2). A `?` matches one character or
  one byte, a name Node cannot read as text asks, and a segment with more than
  three stars asks instead of being matched. A git operand that is a wildcard is
  followed the same way. `git mv` and `git worktree add` always ask, and so does
  a git command that changes files with an unquoted wildcard, or a wildcard in a
  path, which git expands itself even when quoted. An unquoted wildcard that
  could match a secret name asks for git as for any other command. A command
  whose program, as the PATH it gets finds it, resolves to a file in the folder
  asks, `env` itself included. A read on the same line as a git command, before it,
  after it or piped with it, runs only when that git command is one that never
  changes a file (`status`, `log`, `show`, `diff`, `rev-parse`, `ls-files`,
  `ls-remote`, `branch --list`, `branch -l`, `tag -l`, `tag --list`,
  `stash list`, `stash show`, `remote -v`); beside any
  other one it asks, since the path was checked against the files before that
  step and the sides of a pipe run at the same time. Git asks when the top of
  the folder is itself laid out as a bare repository, whatever the git version.
- **Reads that could show a file the secret rule covers ask:** `diff` runs only
  on exactly two written paths that are plain files, its operands read with
  `readGitOptions`; a folder, a wildcard, one word or three ask. Git itself
  answers whether the folder is in a work tree (`git rev-parse
--is-inside-work-tree`, run with the environment an unasked command gets, by
  the real path of the git that environment finds, once per decision, never in
  skip mode and never when that git is a program of the folder): anything but
  `true` means git diff compares plain files, so it asks whatever its words. A step that changes the folder, `git -C` and git variables set on
  the line ask too, since git then runs elsewhere than the answer. In a work
  tree, `git diff` asks when its first two operands are existing paths and one
  is a folder, or for a wildcard the shell expands in any word after the
  subcommand, as do `git diff --no-index`,
  `git add -f`, `git stash -a`, and `git show <rev>:<path>` of a secret file.
  The message file of `git commit -F` is judged the same way. A path is read
  both as written and as its links lead: it is refused when either reading
  leaves the folder and asks when either one may hold secrets, so a link to a
  secret file, one that cannot be followed or read, and a command that follows
  links while it walks a folder (`tree -l`, `du -L`, `ls -RL`) ask. A link that
  cannot be followed is also read by its own text when the step opens it (a
  read, a write, a redirect, the file tools), through chains and folder links,
  and every rule judges the place it leads to: outside it is refused in every
  mode, in the git directory or on a secret name it asks as that place does. A
  link that loops or cannot be read refuses a write and asks for a read. The
  text of a link is walked step by step from its folder, with the kernel's
  real path, so a link before a parent step is followed first. A wildcard's
  matches meet the same refusal when the step opens or changes what they lead
  to; a step that keeps a link (`ls`, `rm`, `mv`, `echo`, `stat`, `file`, git
  on the paths it tracks) keeps its answer, unless an option names a file it reads or
  writes, it follows links (`du -L`), or it is `chmod`, `touch`, `truncate`, or
  `chown` and `chgrp` without `-h`, or `ls -L` and `find -exec`. Every step judges
  a match that goes through a link or `..` before its last step, or ends in a
  slash; a parent step in a wildcard is taken from the real folder. Git keeps a
  link as it is except in the files it opens itself (`config --file`, `-F`,
  `--pathspec-from-file`, `apply`, `am`, `merge-file`, `diff --no-index`, a
  bundle) and in its path variables. Past the match limit, the matches read up to
  it still count. Brace lists and ranges are written out once per word, up to 1000 words,
  before any refusal, administrator rights included; a longer list is refused
  when its folder holds a link that leads outside. One rule covers every second
  reading of a word: it refuses only when it is, or goes through, a link in the
  folder that leads outside, so the word as a whole keeps its answer. Second
  readings are a piece of a range, every word of the line inside a command or
  process substitution or backquotes (read as a line of its own, nested ones
  down to eight deep, administrator rights refused there too; arithmetic is no
  line, and the outer word keeps its plain reading), a
  value stuck to a short option (each reading up to one that starts like a path
  or with a name in the folder), the value of a `key=value` word, an output
  operand (`find -fprint`, `tree -o`, `git --output`), a file git opens and the
  file a sed `w` (where a sed command stands) or an awk `>` writes; git
  messages, search patterns and printed text stay out. The places compared
  after a card are built from the same words. A shell or interpreter that gets
  code on its line or input is granted only as its exact line, input included; a
  wider grant never covers it. A shell or interpreter anywhere in the part counts
  with a code option or a lone dash before its own first operand, unless it is a
  search or printed word; with no operand and fed input it counts as the command
  itself or behind a program that runs a command (`uv run`, `docker exec`,
  `xargs`, `nice`). `eval` counts only as the first word. Options that take a value are skipped with it. A call
  allowed on a card is judged again before it runs; when it would now ask
  another question or reach another place, it is refused with one line and
  Langy asks again, so no second card shares a call id. The
  file tools write to the place decided on: missing folders are made one step at
  a time, every step is checked again, the file is opened without following a
  link, and a place that changed since the decision is refused. The command log
  is kept only on a path with no link on the way and a plain call id; otherwise
  the command runs without it and the session says so. The log folder keeps
  itself out of git with its own ignore file, written the same safe way, so
  Langy writes nothing under the git directory; when that name holds a link or
  anything but a plain file, no log is kept. After `--`
  every word but `-` is also a file name, on top of what it names as an option.
  A command that prints no content (`ls`, `stat`) and a git step that keeps a
  link as its text are judged by the link itself. After one plain `cd` into the
  folder, by relative or full path, later words are read from there by the same
  rules, stuck values too; after any other folder change, a later read that
  prints a file asks. A folder removed before a command starts is made again,
  as 3.4.0 did. `printf` runs only
  with a written format that prints, and `date` only when it reads.
- **A command that ran without a card says which hooks it left out.** When a
  git subcommand in it can start a hook (`GIT_HOOK_RULES` in
  `skipped-hooks.ts`, from githooks(5)) and the repository has that hook
  installed, read as the developer's own git reads `core.hooksPath` (a husky
  stub counts only when the team wrote that hook, and git is run by the real
  path of the one a command finds, never one of the folder), one sentence names
  those hooks. Each rule says which forms run which hooks: options are read with their
  values and `--`, so `-m --dry-run` is a message; `--no-verify`, `--ff-only`
  and `commit --dry-run` leave out what they never run; `--continue`, `--amend`,
  `restore --staged` and `worktree add` add theirs; forms that only list run
  none. Hooks are read before and after the command, so one a checkout in the
  chain brings in is named, and when a checkout earlier in the chain may have
  brought hooks into the working tree the sentence says so. A command that reads
  git settings is told they are Langy's, not the repository's. The terminal
  prints it, and it is the last line of the stderr Langy reads, and of the
  message when the command stops early, so a team's lint or scan hook is never
  skipped without a word. Langy can then ask the developer to run the command,
  or run it again through the card.

## References

- Related ADRs: ADR-060 (model-emitted blocks and the choices card), ADR-078 (user turn controls), ADR-098 (`agent tunnel`), ADR-128 (connected agents)
- Specs: `specs/langy/langy-code-access.feature`, `specs/langy/langy-local-control.feature`, `specs/langy/langy-local-permissions.feature`, `specs/langy/langy-choice-questions.feature`, `specs/typescript-sdk/cli-langy-share-control.feature`, `specs/settings/model-provider-skip-permissions.feature`
- Precedent: Claude Code Remote Control and permission modes, Cursor self-hosted machines, VS Code Remote Tunnels, Opik `opik connect`
