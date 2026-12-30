Feature: Migration order check
  As a developer
  I want a PR to fail when its migrations are numbered below ones already on main
  So that a migration I wrote cannot merge in an order that stops it ever running

  # The comment lifecycle deliberately differs from pr-impact-map.feature: an
  # impact map is informational, so it stays up and forks skip it silently; an
  # ordering finding is a defect, so the comment is deleted once fixed and the
  # check fails forks even though they get no comment.
  #
  # Immutability here keys on merged, stricter than the "never modify deployed
  # migrations" convention: once merged, a migration may have run somewhere.
  Background:
    Given migrations run in the order their keys sort
    And Prisma migrations are keyed by timestamp and ClickHouse migrations by sequence number
    And the migration-order workflow compares the PR against the tip of the base branch
    And only the migrations the PR adds are judged

  @unit
  Scenario: Migrations numbered above everything on main pass
    Given the newest migration on main is numbered 41
    When the PR adds a migration numbered 42
    Then the check passes
    And no comment is posted

  @unit
  Scenario: A migration numbered below the newest on main fails
    Given the newest migration on main is numbered 42
    When the PR adds a migration numbered 39
    Then the check fails
    And a comment explains that it is numbered below 42 and would run out of order
    And the comment gives the git mv that renumbers it above 42

  @unit
  Scenario: Two PRs that picked the same number
    Given a migration numbered 41 merged into main while the PR was open
    When the PR adds a different migration numbered 41
    Then the check fails
    And the comment says the key is already taken on main

  @unit
  Scenario: Two migrations in one PR share a key
    When the PR adds two migrations numbered 41
    Then the check fails
    And each is offered a different free key

  @unit
  Scenario: A PR changes a migration that already merged
    Given a migration exists on main
    When the PR modifies, renames or deletes it
    Then the check fails
    And the comment gives the git checkout that restores it

  # Goose panics on two files at one version. A database built from main between
  # the two merges recorded 141 for the earlier file, so only the later-merged copy
  # may move: moving it, unchanged, repairs main.
  @unit
  Scenario: A PR renumbers the later-merged of two migrations that share a goose number on main
    Given main carries two ClickHouse migrations numbered 141, merged at different times
    And no release line carries the later-merged copy
    When the PR renames the later-merged copy, contents unchanged, to 142, a free number above main's newest
    And leaves the earlier-merged copy at 141, unchanged
    Then the check passes

  @unit
  Scenario: Any other change to a migration that shares a key on main still fails
    Given main carries two ClickHouse migrations numbered 141
    When the PR renames one with changed contents, below main's newest, onto a taken number or onto a number only a release line uses
    Or the PR renames the earlier-merged copy, or one whose merge time ties or is unknown
    Or the PR renames both, changes the one it leaves at 141, copies one to two new numbers, or renames one a release line carries
    Or the PR renames a merged migration whose number no other migration on main shares
    Then the check fails, saying the migration already merged
    And two Prisma migrations sharing a timestamp on main get no such exception

  @unit
  Scenario: A migration is added with no ordering key
    When the PR adds a migration whose name has no key prefix
    Then the check fails
    And the comment gives the expected naming format

  @unit
  Scenario: Migrations already on main are never judged
    Given main carries a migration with no key and two that share a key
    When the PR adds no migrations
    Then the check passes

  @unit
  Scenario: A PR into a long-running branch ports a migration main already released
    Given the PR targets a branch other than main
    And that branch's newest migration is numbered above one main has released
    When the PR adds main's released migration under its exact name
    Then the check passes, because main is read as a release line whose migrations are history
    And a migration the PR adds that main never released is still judged against the branch

  @unit
  Scenario: A new migration shares a key with a released migration the PR ports
    Given the PR ports a migration main released, numbered 41
    When the PR also adds a migration main never released, numbered 41
    Then the check fails
    And the comment says the key is taken by the ported migration
    And the renumbering it offers lands above the ported migration's key

  @unit
  Scenario: A ported migration differs from the copy main released
    Given main released a migration, under its old migration root or the current one
    When the PR adds a migration with that exact name but different contents
    Then the check fails, because migrations that have run somewhere cannot change
    And the comment gives the commands that restore main's copy under the current root

  @unit
  Scenario: The comment goes away once the migration is renumbered
    Given a PR carries a migration-order comment
    When the author applies the rename and pushes
    Then the check passes
    And the comment is deleted

  @unit
  Scenario: An unchanged finding is not re-posted on every push
    Given a PR carries a migration-order comment
    When a new commit leaves the findings unchanged
    Then the existing comment is left as it is

  @unit
  Scenario: A fork PR still fails, without a comment
    Given a PR is opened from a fork
    When the migration-order workflow runs
    Then no comment is attempted
    And the check still fails with the reason in the job log

  # Goose keeps one row per version, so two files at one version cannot both
  # run, whether or not a release carries either yet (rethink F10, plan D11).
  @unit
  Scenario: A PR into a long-running branch takes a goose number main already used
    Given the PR targets a branch other than main
    And main's newest commit carries ClickHouse migration 00101, which no release has shipped yet
    When the PR adds a different ClickHouse migration numbered 00101
    Then the check fails
    And the comment says main already took that goose number
    And the renumbering it offers lands above main's newest goose number

  @unit
  Scenario: A Prisma timestamp main used for another name is not a collision
    Given the PR targets a branch other than main
    And main carries a Prisma migration timestamped 20261002090000
    When the PR adds a different Prisma migration with the same timestamp
    Then the goose-number rule does not apply, because Prisma records each migration by its full name

  # A code step a release manifest names has run on real installs: its
  # defineMigrationStep declaration is frozen exactly as a merged migration is
  # (rethink 6.5 point 2). The rest of the file, such as a module file
  # registering a new step or eventing pipeline, may still change.
  @unit
  Scenario: A PR changes the declaration of a code step a release manifest names
    Given a release manifest on the base branch names the code steps "topic:seed-clusters" and "topic:prune-clusters"
    And one module file on the base branch declares both
    When the PR edits inside the declaration of one or both steps
    Then the check fails for each step whose declaration changed, and only those
    And the comment says the release shipped the step and a released step cannot change
    And the comment says to restore the declaration as the base branch has it

  @unit
  Scenario: A PR removes a code step a release manifest names
    Given a release manifest on the base branch names the code step "topic:seed-clusters"
    When the PR removes its declaration, or deletes the file without declaring it elsewhere
    Then the check fails
    And the comment says the released step was removed

  @unit
  Scenario: A PR changes the rest of a file declaring a released code step
    Given a release manifest on the base branch names the code step "topic:seed-clusters"
    When the PR edits the declaring file outside the declaration, reformats the declaration, or moves it unchanged to another file
    Then the check passes

  # A replay step is declared with defineProjectionReplayStep, not defineMigrationStep;
  # its call is frozen like any step's, not the module file around it.
  @unit
  Scenario: A released replay step freezes only its own call
    Given a release manifest on the base branch names the replay step "topic:replay-clusters"
    And a module file declares it with defineProjectionReplayStep, and a spec names it
    When the PR registers a new step in that module file and edits the spec
    Then the check passes
    And an edit inside the replay step's call still fails the check

  # .withIdIndexes declares its step without quoting the id; another module's
  # `after: [...]` list may quote it, and that reference is not a declaration.
  @unit
  Scenario: A released id-index step is frozen in its declaring call, not where another step orders after it
    Given a release manifest on the base branch names "gateway:fill-id-indexes" and "ops:fill-event-log-id-index"
    And the gateway module file declares the first with .withIdIndexes and no step option
    And the ops module file declares the second with .withIdIndexes, after "gateway:fill-id-indexes"
    And a comment line sits between the ops module's chain links before that call
    When the PR adds an unrelated line to the ops module file
    Then the check passes
    And an edit inside either .withIdIndexes call still fails the check for that step
    And removing the gateway's .withIdIndexes call fails the check as a removed step

  # Only code declares: a comment can neither hide a call nor stand in for one,
  # and a call belongs to the module whose defineProcessModule chain it is on.
  @unit
  Scenario: A released id-index step is read from its owner's call in code
    Given the same released id-index steps
    When the gateway's call has a space before its bracket and the PR edits it
    Or a comment naming another step sits above the ops call's step option and the PR edits that call
    Or the ops call's step option key is quoted, as "step" or 'step', and the PR edits that call
    Or the gateway's defineProcessModule call is wrapped across lines with a trailing comma and the PR edits its call
    Then the check fails for that step
    When one module's chain holds two .withIdIndexes calls, one with no step option and one with its own
    Then an edit to either call fails the check only when that call's own step was released
    When the PR comments the gateway's call out
    Or another module's file names the gateway module in a comment beside an identical call
    Then removing the gateway's call still fails the check as a removed step

  @unit
  Scenario: An after list with a comment before its colon or its bracket is still a reference
    Given a released step is named only in an `after: /* comment */ [...]` or `after /* comment */: [...]` list
    When the PR adds an unrelated line to that file
    Then the check passes

  # Only an `after` property in code starts a reference list.
  @unit
  Scenario: After-list text in a comment or a string is not an after list
    Given a file names a released step in code, after a comment or a string holding "after: ["
    When the PR adds an unrelated line to that file
    Then the check fails for that step

  @unit
  Scenario: A code step no release manifest names yet may still change
    Given a module file declares the code step "topic:seed-clusters"
    And no release manifest names that step
    When the PR modifies that file
    Then the check passes

  @unit
  Scenario: A file that only names a released step in a comment may still change
    Given a module file declares the code step "topic:seed-clusters"
    And a release manifest names that step
    And another module file names it only in a comment
    When the PR modifies that other file
    Then the check passes

  @unit
  Scenario: A release manifest that is not valid JSON stops the check
    Given a release manifest on the base branch is not valid JSON
    When the migration-order check runs
    Then it exits with the could-not-read status, naming the manifest

  # A number deleted before it reached main may still be recorded in dev and CI
  # databases, which would skip a later file reusing it.
  @unit
  Scenario: A PR reuses a retired goose number
    Given the ClickHouse set retires the number 107
    When the PR adds a ClickHouse migration numbered 107
    Then the check fails
    And the comment says the number is retired
    And the comment gives the git mv that renumbers it above everything in play
