Feature: Platform ops functions
  Platform functions answer facts that span organizations or the deployment itself: which
  release each service runs, which upgrade steps fail and on which tenants, and which evaluators
  run across the platform and in which projects, how often Strict PII redaction fell back to
  Presidio, and how public bug reports were screened. The org function org.retention reads one
  approved organization.
  Outputs carry ids, counts, states, codes and times only. ADR-202, amendment 2026-11-25.

  Background:
    Given cloud ops is on and the system flag "ops_agent_access_enabled" is on
    And Olivia holds the platform-operator grant and has a passkey
    And the organization "ACME" exists with a project "acme-support"

  @integration
  Scenario: releases.state answers the release each live service runs
    Given a redeemed "ops:read" session naming "releases.state"
    And two api processes and one worker process are serving on the roster
    When the agent calls "releases.state"
    Then it answers the installed release, the image release and commit, and the step counts
    And one service row per role and release with its process count, image tag and when it started
    And no process id or host

  @integration
  Scenario: releases.state names the upgrade steps that are not finished
    Given a redeemed "ops:read" session naming "releases.state"
    And one step failed, one waits on a process of an older image and one is done
    When the agent calls "releases.state"
    Then the failed and the waiting step are answered with their state, attempt and times
    And the waiting step says how many processes it waits on
    And the done step is left out
    And no error text, report or log line is answered

  @integration
  Scenario: releases.state answers only allowlisted settings
    Given a redeemed "ops:read" session naming "releases.state"
    And the Langy mirror project id is set
    When the agent calls "releases.state"
    Then the settings page holds "langy.mirror_project_id" as set, with its project id
    And no other setting is answered

  @integration
  Scenario: releases.state says when an allowlisted setting is not set
    Given a redeemed "ops:read" session naming "releases.state"
    And the Langy mirror project id is not set
    When the agent calls "releases.state"
    Then the setting "langy.mirror_project_id" reads as not set, with no value

  @unit
  Scenario: releases.state reads its service rows on, page by page
    Given a redeemed "ops:read" session naming "releases.state"
    And more serving roles than one page holds
    When the agent calls "releases.state" with a limit, then with the cursor it answered
    Then the second call answers the service rows the first one left out

  @unit
  Scenario: A service role or image tag that is not a plain word reads as other
    Given a roster row whose role or image tag holds spaces or slashes
    When the release state folds it
    Then the role or tag reads as "other"

  @integration
  Scenario: upgrade.step_failures answers failed steps and the tenants a step parked
    Given a redeemed "ops:read" session naming "upgrade.step_failures"
    And the blocking step "trace:backfill-costs" failed with an error naming a code
    And the tenant step "dataset:move-records" parked three tenants
    When the agent calls "upgrade.step_failures"
    Then "trace:backfill-costs" carries its state, attempt, error code and last attempt time
    And "dataset:move-records" carries three failed tenants and their ids
    And no error text or log line

  @integration
  Scenario: upgrade.step_failures narrows to one step
    Given a redeemed "ops:read" session naming "upgrade.step_failures"
    And two steps failed
    When the agent calls "upgrade.step_failures" for "dataset:move-records"
    Then it answers only "dataset:move-records"

  @unit
  Scenario: An upgrade error with no code reads as other
    Given step errors as free text, as a leading snake_case code, and as a target failure
    When they become error codes
    Then free text reads as "other", the leading code is kept, and a target failure reads as "targets_failed"

  @unit
  Scenario: The tenant ids of one step are capped
    Given a step that parked 30 tenants
    When it is answered
    Then failedTenants is 30 and at most 20 tenant ids are listed

  @integration
  Scenario: org.retention answers retention days and traces per month for each project
    Given a redeemed "org:metadata" session on ACME naming "org.retention"
    And "acme-support" keeps traces 30 days and stored traces in every month
    When the agent calls "org.retention"
    Then each project carries its retention days per category and its traces per month for 12 months
    And the oldest month that holds traces and its pending retention rewrites

  @integration
  Scenario: org.retention reads only the approved organization
    Given a redeemed "org:metadata" session on ACME naming "org.retention"
    When the agent calls "org.retention" with an organization or project field
    Then it is refused 422 with "staff_function_bad_input"

  @unit
  Scenario: org.retention reads only the projects of the page it answers
    Given a redeemed "org:metadata" session on an organization with 3,000 projects naming "org.retention"
    When the agent calls "org.retention" with a limit of 1, then with the cursor it answered
    Then each call reads retention days, rewrites and monthly traces for its one project only
    And it still counts all 3,000 projects in total

  @unit
  Scenario: org.retention reads at most 8 projects at a time
    Given a redeemed "org:metadata" session on an organization with 3,000 projects naming "org.retention"
    When the agent calls "org.retention" with a limit of 200
    Then it reads the 200 projects of the page, never more than 8 at a time

  @integration
  Scenario: evaluators.platform_usage answers runs and failures per evaluator type across the platform
    Given a redeemed "ops:read" session naming "evaluators.platform_usage"
    When the agent calls "evaluators.platform_usage" for the last 7 days
    Then each evaluator type carries its project count, runs, errors by code and skipped count
    And no organization name, error message or evaluator setting

  @integration
  Scenario: evaluators.platform_usage refuses a range over 31 days
    Given a redeemed "ops:read" session naming "evaluators.platform_usage"
    When the agent calls it with a range of 40 days
    Then it is refused 422 with "staff_function_bad_input"

  @integration
  Scenario: evaluators.projects_by_type answers each project that ran one evaluator type
    Given a redeemed "ops:read" session naming "evaluators.projects_by_type"
    And "acme-support" ran "presidio/pii_detection" from an enabled monitor and as a guardrail
    When the agent calls "evaluators.projects_by_type" for "presidio/pii_detection" over the last 7 days
    Then the row carries ACME's id and the project's id
    And the kinds "guardrail" and "monitor", one enabled monitor, its runs, errors and last run time
    And ACME's plan, whether it pays, the project's traces in the range and its last trace time
    And ACME's member count and how many members had a session since the range started
    And no organization or project name or slug, error message or evaluator setting

  @integration
  Scenario: evaluators.projects_by_type answers projects of several organizations on one page
    Given projects of ACME and Globex, and a project since deleted, ran one evaluator type
    When the agent calls "evaluators.projects_by_type" for it on the live api
    Then one page carries ACME's and Globex's projects with their own traces, plan and members
    And the deleted project reads no organization and no traces

  @integration
  Scenario: evaluators.projects_by_type leaves out projects that ran other evaluator types
    Given a redeemed "ops:read" session naming "evaluators.projects_by_type"
    And "acme-support" ran only "langevals/exact_match" in the range
    When the agent calls "evaluators.projects_by_type" for "presidio/pii_detection"
    Then it answers no project

  @unit
  Scenario: A run no monitor of the project explains reads as an api run
    Given a project whose runs of one type came from a deleted monitor, an experiment monitor and a guardrail
    When the projects by type are folded
    Then the kinds are "api", "experiment" and "guardrail"

  @unit
  Scenario: evaluators.projects_by_type reads only the projects of the page it answers
    Given 3 projects in 2 organizations ran the evaluator type
    When the agent calls "evaluators.projects_by_type" with a limit of 1, then with the cursor it answered
    Then each call reads monitors, plan, traces and members for its one project and its organization only
    And it still counts all 3 projects in total

  @unit
  Scenario: evaluators.projects_by_type keeps the kind of a monitor since moved to another type
    Given a monitor ran the evaluator type in the range and now runs another type
    When the agent calls "evaluators.projects_by_type" for the first type
    Then the project's kinds are "monitor"
    And it counts no monitor of the type

  @unit
  Scenario: evaluators.projects_by_type says when a project's kinds may be incomplete
    Given a project ran the evaluator type from as many evaluators as evaluation names
    When the agent calls "evaluators.projects_by_type"
    Then the row is marked as having incomplete kinds

  @unit
  Scenario: evaluators.projects_by_type counts traces one organization at a time
    Given 3 projects in 2 organizations ran the evaluator type
    When the agent reads them on one page
    Then each trace read names the projects of one organization only

  @unit
  Scenario: evaluators.projects_by_type says when evaluation answered only the busiest projects
    Given more projects ran the evaluator type than evaluation answers in one read
    When the agent reads the last page of "evaluators.projects_by_type"
    Then the page is marked truncated, so the answer never reads as every project

  @integration
  Scenario: evaluators.projects_by_type refuses an evaluator type that is not a plain path
    Given a redeemed "ops:read" session naming "evaluators.projects_by_type"
    When the agent calls it with the evaluator type "pii detection!"
    Then it is refused 422 with "staff_function_bad_input"

  @integration
  Scenario: pii.redaction_fallbacks answers Strict fallbacks to Presidio per day and reason
    Given a redeemed "ops:read" session naming "pii.redaction_fallbacks"
    And on two days ACME's Strict batches went to the PII redaction model
    And some of them fell back to Presidio with "timeout" and "breaker_open"
    When the agent calls "pii.redaction_fallbacks" over the last 7 days
    Then each day carries its model batches, its fallbacks by reason and how many organizations fell back
    And the totals carry every fallback, every model batch and the organizations affected
    And each organization carries its fallbacks by reason and its model batches
    And no text, finding or error message

  @integration
  Scenario: pii.redaction_fallbacks refuses a range over 31 days
    Given a redeemed "ops:read" session naming "pii.redaction_fallbacks"
    When the agent calls it with a range of 40 days
    Then it is refused 422 with "staff_function_bad_input"

  @integration
  Scenario: pii.usage_by_org answers the PII model's use and spend per organization and day
    Given a redeemed "ops:read" session naming "pii.usage_by_org"
    And gateway's ledger holds ACME's billed PII model batches on two days and Globex's free ones
    And data-privacy tallied ACME's Strict spans, its held span, a timeout to Presidio and an evaluator check
    When the agent calls "pii.usage_by_org" over the last 7 days
    Then each organization carries its slug and plan, never its name, its ledger figures with price and estimated cost, and its tallied figures per use
    And the organizations come most estimated cost first, one since deleted with null slug and plan
    And each organization and each day carry the same figures per UTC day, an organization's days as one page
    And both sources are read over the whole UTC days the range touches
    And no text, finding or error message, only how many strings each batch carried

  @integration
  Scenario: pii.usage_by_org says how many ClickHouse servers it could not read
    Given a redeemed "ops:read" session naming "pii.usage_by_org"
    And one private ClickHouse server's ledger cannot be read
    When the agent calls "pii.usage_by_org" over the last 7 days
    Then it answers the organizations it could read and counts one unread server

  @integration
  Scenario: pii.usage_by_org refuses a range over 31 days
    Given a redeemed "ops:read" session naming "pii.usage_by_org"
    When the agent calls it with a range of 40 days
    Then it is refused 422 with "staff_function_bad_input"
    And neither the ledger nor the tally is read

  @integration
  Scenario: pii.usage_by_org reads the model's ledger per organization and day
    Given gateway's ledger holds two confirmed PII model rows of one organization on one day, one priced at zero
    And one ClickHouse server cannot be read
    When the ledger is read for that day
    Then it answers one row with both batches, their texts and characters, the free characters apart, the price and our cost
    And it counts the server it could not read

  @unit
  Scenario: pii.usage_by_org folds the ledger and the tally per organization and day
    Given ledger days and tallied usage rows of two organizations on two days
    When they are folded
    Then each use sums its sizes and outcomes, and only Strict fallbacks count as Presidio batches
    And a use the read does not know is left out

  @integration
  Scenario: platform.bug_reports answers screening counts, busiest callers and repeated titles
    Given a redeemed "ops:read" session naming "platform.bug_reports"
    And one caller flooded the bug report intake with one title shape beside two ordinary reports
    When the agent calls "platform.bug_reports" over the last 7 days
    Then it answers the reports by verdict and reason, and how many were linked and unlinked
    And the callers as hashes and the title shapes as fingerprints, most reports first
    And no report text, contact or address

  @integration
  Scenario: platform.bug_reports pages callers over the window the first page read
    Given a redeemed "ops:read" session naming "platform.bug_reports"
    And the agent read the first callers page without an end to the range
    When it asks for the next page after time has moved on
    Then the next page counts the same window as the first
    And a cursor sent with a different range end is refused with "staff_function_bad_cursor"

  @integration
  Scenario: platform.bug_reports refuses a range over 31 days
    Given a redeemed "ops:read" session naming "platform.bug_reports"
    When the agent calls it with a range of 40 days
    Then it is refused 422 with "staff_function_bad_input"
