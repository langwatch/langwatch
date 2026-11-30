Feature: The required review check reflects a real review
  As a repository maintainer
  I want the "review" check main's ruleset requires to pass only on an approval of the head commit
  So that no pull request merges without the review it was meant to get

  # main's ruleset requires a check named "review" from GitHub Actions (integration
  # 15368). The Laze review bot (laze-agents[bot]) reviews a pull request once every
  # other check on its head passed and posts APPROVE or REQUEST_CHANGES.
  #
  # Two workflows turn that verdict into the check:
  # - review-gate.yml ("review gate") starts on each submitted or dismissed review
  #   and is one step that only echoes, with no env, if, shell, container or defaults. Its job is not named "review", so a comment
  #   review from CodeRabbit or a person never turns the required check red, and it
  #   holds no token. Its name stays "review gate", the name GitHub registered the
  #   file under, so review-check.yml's workflow_run filter matches it.
  # - review-check.yml starts on workflow_run when "review gate" completes.
  #   workflow_run always runs the file from main, so a pull request cannot edit the
  #   verdict. It posts the "review" check run on the head itself with GITHUB_TOKEN,
  #   which makes it a GitHub Actions check. The newest check run of that name wins.
  #
  # The verdict is per commit, over every open pull request whose head is that commit.
  # A request for changes on the head in any of them fails it. Otherwise one approval
  # of the head passes it: a pull request with no verdict on the head (a duplicate, or
  # one opened from the same branch later) has nothing to judge and holds no one back,
  # and each pull request still needs its own human approval to merge.
  #
  # Dismissed reviews no longer stand. When no verdict on the head stands any more and
  # the newest "review" check passed or failed, a new pending (queued) check replaces
  # it, so a dismissed approval cannot keep the head green and a dismissed request for
  # changes cannot keep it red. Dismissing an older request for changes right after
  # an approval leaves the approval standing, so the head stays green.
  #
  # On a pull request the bot opened, write access is .permission admin or write:
  # maintain and custom roles built on write show as write there. A 404 (not a
  # collaborator, or a deleted account) counts as no access; any other failed GitHub
  # call fails the run and posts nothing.
  #
  # Nothing runs on a push: a new head has no "review" check, so it waits as
  # expected. A red check on push would stop the bot, which wakes only once every
  # check on the head passed.
  #
  # main has no merge queue rule, so no workflow posts "review" for merge_group.
  # A "review" job skipped on pull_request would count as passing, so none exists.
  #
  # Known limit: a pull request could add its own job named "review", a step that
  # posts a check run, or a commit status named "review", to a pull_request workflow;
  # that would also come from GitHub Actions. ciguard reports these, and any grant of
  # checks: write outside review-check.yml, but ciguard runs from the pull request too,
  # so the backstop is the required human approval. A job with no permissions block
  # inherits the repository default, which ciguard cannot read.
  #
  # Open decision: if the bot never reviews a head (an infrastructure error), the
  # check stays pending until someone asks the bot to review that commit.

  @unit
  Scenario: Only review-check.yml posts the required review check, from main
    Given review-gate.yml starts on a submitted or dismissed review and only echoes
    And review-check.yml runs from main on each completed review-gate.yml run
    When a review is submitted or dismissed on a pull request
    Then review-check.yml posts the "review" check on the pull request's head commit, or posts nothing
    And no workflow has a job whose key or name is "review", so a new head waits for its review instead of passing or failing

  @unit
  Scenario: A review check that a push or a pull request's own workflow could post is reported
    When pr.yml, review-gate.yml or any other workflow has a job whose key or name is "review", or whose name is an expression that could become "review"
    And review-gate.yml starts on anything but a submitted or dismissed review, holds a token, or does more than echo
    And review-check.yml starts on anything but workflow_run
    Then the review-gate guard fails

  @unit
  Scenario: Only review-check.yml can post a review check run or status
    When any other workflow, action or file under .github calls the check-runs API through REST or GraphQL
    And any posts a commit status named "review", or any other workflow is granted checks: write in any form, write-all included
    Then the review-gate guard fails, because it could post a passing "review" check

  @unit
  Scenario: A missing or unchained review workflow is reported
    When review-gate.yml or review-check.yml is missing, review-check.yml does not chain on "review gate"
    And review-check.yml's script does not fail on errors, match pull requests and post the check by the run's head commit, read the Laze bot, or hides a failure in a process substitution
    Then the review-gate guard fails, because nothing would post the required check from a real review

  @unit
  Scenario: A review workflow that checks out code, uses an action, reads a secret or holds more access is reported
    Given both workflows run for reviews on pull requests from forks
    When one checks out code, uses any action, reads the secrets context in any form or puts an expression in a run script
    And review-check.yml holds more than checks: write, contents: read and pull-requests: read
    Then the review-gate guard fails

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
    Then review-check.yml posts a pending "review" check on the head, so it is neither green nor red until a new review
    And when the bot dismisses its older requests for changes right after approving, the head stays passed

  @unit
  Scenario: Pull requests with the head and no verdict of their own do not hold it back
    Given several open pull requests share the head commit
    When review-check.yml judges that commit
    Then it posts "review" as failed when any has changes requested on the head, as passed when any has the head approved
    And a pull request with no verdict on the head does not revoke the pass, while a pass with no verdict left is reset to pending

  @unit
  Scenario: A review of a commit that is no longer the head posts nothing
    Given a review on a commit no open pull request has as its head any more
    When review-check.yml runs for it
    Then it posts nothing and succeeds

  @unit
  Scenario: A failing GitHub call fails the run and posts nothing
    When listing the pull requests, their reviews, a reviewer's permission (other than a 404) or the earlier checks fails, or the post itself fails
    Then review-check.yml's run fails and no check is posted from a partial read

  @unit
  Scenario: On a pull request the Laze bot opened, the review check passes only on a writer's approval of the head commit
    Given a pull request the Laze bot opened, which GitHub does not let it approve
    When the latest standing verdict from a person whose repository permission is admin or write approves the head
    Then review-check.yml posts "review" as passed, and as failed when that verdict requests changes
    And the bot's own approval, an approval from someone with read access or who is no collaborator (a 404), or one of an older commit posts nothing

  @unit
  Scenario: Dependabot and release-please pull requests get the bot's review like any other
    Given the bot's checks_green watch fires for every pull request, the dependency and release ones included
    When the Laze bot approves the head of a Dependabot or release-please pull request
    Then review-check.yml posts "review" as passed, with no path of their own