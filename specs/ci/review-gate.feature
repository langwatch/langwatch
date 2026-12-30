Feature: The required review check reflects a real review
  As a repository maintainer
  I want the "review" check main's ruleset requires to pass only on an approval of the head commit
  So that no pull request merges without the review it was meant to get

  # main's ruleset requires a "review" check or commit status from GitHub Actions
  # (integration 15368). The Laze review bot (laze-agents[bot]) reviews a pull request once every
  # other check on its head passed and posts APPROVE or REQUEST_CHANGES.
  #
  # Two workflows turn that verdict into a commit status:
  # - review-gate.yml ("review gate") starts on each submitted or dismissed review
  #   and is one step that only echoes, with no env, concurrency, shell, container or
  #   defaults. Its one condition skips comment reviews (see below).
  #   Its job is not named "review" (a display name is plain text, never an
  #   expression GitHub could turn into "review"), so a comment
  #   review from CodeRabbit or a person never turns the required check red, and it
  #   holds no token. Its name stays "review gate", the name GitHub registered the
  #   file under, so review-check.yml's workflow_run filter matches it.
  # - review-check.yml starts on workflow_run when "review gate" completes.
  #   workflow_run always runs the file from main, so a pull request cannot edit the
  #   verdict. It posts the "review" commit status on the head itself with
  #   GITHUB_TOKEN, which makes GitHub Actions its source. The newest status wins.
  #
  # GitHub sends a review event with state "commented" for every inline reply, and most
  # review events are those. A comment changes no verdict, so the trigger's job is skipped
  # for it, and a skipped job takes no machine. The run still completes, as "skipped", and
  # still starts review-check.yml, whose job is skipped too. Only that exact state and that
  # exact conclusion skip: a dismissal arrives with state "dismissed", and a trigger run that
  # failed or was cancelled still gets its verdict.
  #
  # review-check.yml keeps one pending run per head, and a newer run cancels it. Verdict
  # runs may replace each other, since each reads every review afresh. A skipped run reads
  # nothing, so it has its own group: in a shared one, a comment right after a dismissal
  # would cancel the dismissal's run and leave the head green. The trigger has no
  # concurrency at all, for the same reason.
  #
  # A comment no longer retries a verdict run that failed. Re-run that run instead.
  #
  # It is a status because GitHub does not reliably count a check run made with
  # GITHUB_TOKEN. GitHub puts such a check run in any GitHub Actions check suite of
  # the commit, and required checks read only the newest suite of each workflow. When
  # that workflow ran again on the same head (a description edit is enough), the check
  # was green and the merge stayed blocked. A status belongs to no suite. See "Check
  # runs created with GITHUB_TOKEN stay Expected" in GitHub's guide:
  # https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/collaborating-on-repositories-with-code-quality-features/troubleshooting-required-status-checks
  #
  # A head reviewed before the status existed has a "review" check run. When a name has
  # both, GitHub wants both to pass, so such a head also gets a new check run with the
  # same verdict, after the status. A head without one only ever gets the status.
  #
  # The verdict is per commit, over every open pull request whose head is that commit.
  # Each is judged under its own rule. A request for changes on the head in any of them
  # fails it. It passes on one approval of the head when every pull request the bot
  # opened has its own writer's approval: another pull request's approval (a fork's on
  # the same head, say) never passes the bot's. A contributor's pull request with no
  # verdict on the head (a duplicate, or one opened from the same branch later) has
  # nothing to judge and holds no one back; each still needs its own human approval.
  #
  # Dismissed reviews no longer stand. When no passing verdict on the head stands and
  # the newest "review" status passed or failed (or the newest check run, on a head
  # with no status), a pending status replaces it, so a dismissed approval cannot keep the head green and a dismissed request for
  # changes cannot keep it red. Dismissing an older request for changes right after
  # an approval leaves the approval standing, so the head stays green. GitHub marks a
  # queued check run stale after 14 days; stale does not pass, so it is left as it is.
  #
  # On a pull request the bot opened, write access is .permission admin or write:
  # maintain and custom roles built on write show as write there. A 404 (not a
  # collaborator or a deleted account) always counts as no access. Drive-by reviewers
  # get `read`, not a 404, so a 404 comes only from someone with no access or from a
  # fault, and either way it fails safe: no writer is found and the check stays
  # pending or red, never green. Any other failed GitHub call fails the run and posts
  # nothing; if only the extra check run fails to post, the status already stands.
  #
  # Nothing runs on a push: a new head has no "review" status, so it waits as
  # expected. A red check on push would stop the bot, which wakes only once every
  # check on the head passed.
  #
  # main has no merge queue rule, so no workflow posts "review" for merge_group.
  #
  # Known limit: another workflow could forge the review check (a job named "review",
  # a check run or a commit status named "review"); that would also come from GitHub
  # Actions. A static scan can't close that, so the guard checks only the two review
  # workflows. Options for Drew (open): CODEOWNERS on .github/workflows, or a ruleset
  # pinned to a non-Actions app; see https://github.com/langwatch/langwatch/issues/10102.
  #
  # Open decision: if the bot never reviews a head (an infrastructure error), the
  # check stays pending until someone asks the bot to review that commit.

  @unit
  Scenario: Only review-check.yml posts the required review check, from main
    Given review-gate.yml starts on a submitted or dismissed review and only echoes
    And review-check.yml runs from main on each completed review-gate.yml run that was not skipped
    When an approval or a request for changes is submitted or dismissed on a pull request
    Then review-check.yml posts the "review" commit status on the pull request's head commit, or posts nothing
    And neither review workflow has a job whose key or name is "review", so a new head waits for its review instead of passing or failing

  @unit
  Scenario: A review workflow that could post the review check from the wrong run is reported
    When review-gate.yml or review-check.yml has a job whose key or name is "review", or whose name is an expression
    And review-gate.yml starts on anything but a submitted or dismissed review, holds a token, or does more than echo
    And review-check.yml starts on anything but workflow_run
    Then the review-gate guard fails

  @unit
  Scenario: A review workflow that could skip or displace a verdict is reported
    Given review-gate.yml's job is skipped for a comment review and review-check.yml's job is skipped after a skipped run
    When either job has no condition or any other one, or the verdict step has a condition or is not first
    And the verdict job has needs or its own concurrency
    And review-check.yml's skipped runs share a concurrency group with verdict runs, or a run in progress can be cancelled
    Then the review-gate guard fails, because a dismissed approval could stay green or each comment would take a machine

  @unit
  Scenario: A missing or unchained review workflow is reported
    When review-gate.yml or review-check.yml is missing, review-check.yml does not chain on "review gate"
    And review-check.yml's script does not fail on errors, match pull requests and post the status by the run's head commit, read the Laze bot, or hides a failure in a process substitution
    Then the review-gate guard fails, because nothing would post the required check from a real review

  @unit
  Scenario: A review workflow that checks out code, uses an action, reads a secret or holds more access is reported
    Given both workflows run for reviews on pull requests from forks
    When one checks out code, uses any action, reads the secrets context in any form or puts an expression in a run script
    And review-check.yml holds more than checks: write, contents: read, pull-requests: read and statuses: write
    Then the review-gate guard fails

  @unit
  Scenario: A display name on the trigger's job and prose about secrets in a run script are not reported
    When review-gate.yml's job has a plain display name other than "review", or a run script prints prose such as "no secrets."
    Then the review-gate guard passes, because neither can post a check or read a secret

  @unit
  Scenario: The review check passes only on the Laze bot's approval of the head commit
    Given a pull request someone other than the Laze bot opened
    When the Laze bot's latest standing verdict approves the head commit
    Then review-check.yml posts "review" as passed on the head
    And when that verdict requests changes on the head, it posts "review" as failed
    And a person's approval does not stand in for the bot's

  @unit
  Scenario: A comment or a verdict on an older commit never turns the review check red
    When the head has no review, only comments, a dismissed request for changes, or a request for changes on an older commit
    Then review-check.yml posts nothing and the check stays as it is on the head

  @unit
  Scenario: A dismissed verdict puts the review check back to pending
    Given review-check.yml posted "review" as passed or failed on the head
    When that verdict is dismissed and no other verdict on the head stands
    Then review-check.yml posts a pending "review" status on the head, so it is neither green nor red until a new review
    And when the bot dismisses its older requests for changes right after approving, the head stays passed

  @unit
  Scenario: A head that already has a review check run gets the same verdict on both
    Given review-check.yml posted a "review" check run on the head before it posted statuses
    When the head is approved, has changes requested or loses its verdict
    Then review-check.yml posts the "review" status first and then a new "review" check run with the same verdict
    And a check run alone that is already pending or stale is left as it is when no verdict stands
    And a head with no "review" check run gets only the status

  @unit
  Scenario: Pull requests with the head and no verdict of their own do not hold it back
    Given several open pull requests share the head commit
    When review-check.yml judges that commit
    Then it posts "review" as failed when any has changes requested on the head, and as passed when one has the head approved and every one the Laze bot opened has its own writer's approval
    And a contributor's pull request with no verdict on the head does not revoke the pass, while a pass with no verdict left is reset to pending

  @unit
  Scenario: Another pull request's approval never passes a pull request the Laze bot opened
    Given a pull request the Laze bot opened and a contributor's pull request share the head commit
    When the bot approves the contributor's pull request but no writer approved the bot's
    Then review-check.yml posts no pass, and resets an earlier pass to pending
    And it passes once a writer approves the bot's pull request, and fails on a request for changes on either

  @unit
  Scenario: A review of a commit that is no longer the head posts nothing
    Given a review on a commit no open pull request has as its head any more
    When review-check.yml runs for it
    Then it posts nothing and succeeds

  @unit
  Scenario: The verdict run leaves no temporary file behind
    When review-check.yml's verdict step ends, whether it posts, posts nothing or fails on a GitHub call
    Then the file it wrote the permission lookup's errors to is gone

  @unit
  Scenario: A failing GitHub call fails the run and posts nothing
    When listing the pull requests, their reviews, a reviewer's permission, the earlier statuses or the earlier check runs fails, or the post itself fails
    Then review-check.yml's run fails and nothing is posted from a partial read

  @unit
  Scenario: On a pull request the Laze bot opened, the review check passes only on a writer's approval of the head commit
    Given a pull request the Laze bot opened, which GitHub does not let it approve
    When the latest standing verdict from a person whose repository permission is admin or write approves the head
    Then review-check.yml posts "review" as passed, and as failed when that verdict requests changes
    And the bot's own approval, an approval from someone with read access or who is no collaborator (a 404, even when every reviewer is one), or one of an older commit posts nothing
    And when a writer's approval is dismissed and only a non-collaborator's is left, an earlier pass is reset to pending

  @unit
  Scenario: Dependabot and release-please pull requests get the bot's review like any other
    Given the bot's checks_green watch fires for every pull request, the dependency and release ones included
    When the Laze bot approves the head of a Dependabot or release-please pull request
    Then review-check.yml posts "review" as passed, with no path of their own
