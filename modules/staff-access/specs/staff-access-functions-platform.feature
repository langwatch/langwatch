Feature: Platform ops functions
  Platform functions answer facts that span organizations or the deployment itself: which
  release each service runs, which upgrade steps fail and on which tenants, and which evaluators
  run across the platform and in which projects, whether their runs record the evaluator version,
  how old traces were when evaluation alerts fired, whether the TriggerSent prune keeps up, how
  often Strict PII redaction fell back to Presidio, and how public bug reports were screened. The org function org.retention reads one
  approved organization.
  Outputs carry ids, counts, states, codes and times only, and upgrade.steps a failure's wording
  from a closed list of words. ADR-202, amendments 2026-11-25 and 2026-12-23.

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
  Scenario: upgrade.steps answers every upgrade step as the Upgrades page lists it
    Given a redeemed "ops:read" session naming "upgrade.steps"
    And the ledger holds a failed step, a waiting step and a done step
    When the agent calls "upgrade.steps"
    Then each step carries its kind, mode, state, attempt, times and the numbers of its checkpoint
    And no description, log line, row key or cursor

  @integration
  Scenario: upgrade.steps explains a failure recorded as other
    Given a step whose failure has the error code "other"
    And its text is the database's own, quoting a statement and a customer's row
    When the agent calls "upgrade.steps" for the failed steps
    Then the error carries the database code and the wording that names the cause
    And the statement and the row's contents read as an ellipsis

  @integration
  Scenario: upgrade.steps narrows to one step and one state
    Given a redeemed "ops:read" session naming "upgrade.steps"
    When the agent calls "upgrade.steps" for one step id, or for one state
    Then it answers only that step, or only the steps in that state

  @integration
  Scenario: upgrade.steps names the tenants a step held, parked or skipped
    Given a tenant step that parked and held tenants, and a sweep whose checkpoint skipped some and kept rows of others
    When the agent calls "upgrade.steps"
    Then each named tenant carries its id, its organization, its state and its row counts
    And a parked tenant carries its error, cleaned as a step's is

  @integration
  Scenario: upgrade.steps answers the schema targets a step failed on
    Given a step whose failure has the error code "targets_failed"
    When the agent calls "upgrade.steps" for it
    Then each failed target carries its name and its own cleaned error

  @integration
  Scenario: upgrade.steps refuses a step nothing holds
    Given a redeemed "ops:read" session naming "upgrade.steps"
    When the agent calls "upgrade.steps" for a step neither the ledger nor the image holds
    Then it is refused with "upgrade_not_found"

  @integration
  Scenario: upgrade.steps reads the real ledger through the installed door
    Given a failed step in the upgrade ledger whose error has no code
    And a redeemed "ops:read" session on a live api naming "upgrade.steps"
    When the agent posts to "/api/staff-access/functions/upgrade.steps" for that step
    Then it is answered 200 with the step's cleaned error and database code
    And the call leaves one trail row

  @unit
  Scenario: upgrade.steps caps the tenants it names and says when a scan stopped
    Given a step that parked more tenants than one call names, or than one call scans
    When it is answered among all steps, then alone
    Then it names 20 tenants, then 200, and says more exist
    And the step's tenant cursor reads the rest
    And past 10,000 rows it says the scan is incomplete

  @unit
  Scenario: upgrade.steps counts a tenant once and loses no step while the upgrade runs
    Given a tenant that moves from parked to held between two reads of one call
    And a step the ledger records after its steps were listed
    And a step whose parked tenants lie past the 10,000 rows one call scans
    When they are answered
    Then the tenant is counted once, in its newest state
    And both steps are answered, the scanned one with its scan marked incomplete

  @unit
  Scenario: upgrade.steps keeps no stored report while it pages
    Given a step whose parked tenants take more than one page
    When "upgrade.steps" is answered
    Then each tenant's counts and error are taken from its report before the next page is read

  @unit
  Scenario: An upgrade error's own wording is kept and everything else withheld
    Given the errors our upgrade steps raise, and database errors quoting rows and statements
    When they are cleaned
    Then our wording, tenant ids and counted units are kept
    And names, addresses, long numbers and ids of another shape read as an ellipsis
    And nothing is read from the first quoted value, statement or row on, but the known ending after a name

  @unit
  Scenario: An upgrade error names its database code
    Given errors of ClickHouse, goose, Prisma and Postgres
    When their codes are read
    Then each code the text names is answered with its engine, and a text with none answers none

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
  Scenario: models.shutdown_usage counts what is saved on a model that shuts down
    Given a redeemed "ops:read" session naming "models.shutdown_usage" on 10 March 2027
    And evaluators, prompts, workflows and default model configs are saved on GPT-5, which shut down on 11 December 2026, and on GPT-5.4 nano, which shuts down on 1 April 2027
    And other evaluators are saved on a model with no shutdown date
    And an evaluator is pinned to a workflow version on GPT-5 that a later version replaced
    And evaluators and workflows in an archived and a deleted project are saved on them
    When the agent calls "models.shutdown_usage"
    Then each of the two models is answered with its date and how much of each kind is saved on it
    And with how many projects and organizations that is
    And what is saved in the archived and the deleted project is not counted
    And no name, project id or prompt text

  @integration
  Scenario: models.shutdown_usage answers only the days it is asked for
    Given a redeemed "ops:read" session naming "models.shutdown_usage" on 10 March 2027
    When the agent calls "models.shutdown_usage" for 0 days
    Then only the models already shut down are answered

  @integration
  Scenario: models.shutdown_projects answers the active projects that run a model that shuts down
    Given a redeemed "ops:read" session naming "models.shutdown_projects" on 10 March 2027
    And online evaluations, guardrails, gateway guardrails, a published workflow and a daily topic clustering run on GPT-5, which shut down on 11 December 2026, or on GPT-5.4 nano, which shuts down on 1 April 2027
    And an online evaluation is pinned to a deploy label whose version is on another model
    And an archived project has an online evaluation on GPT-5
    And a gateway guardrail is attached directly to an LLM judge on GPT-5, which the gateway refuses to run
    When the agent calls "models.shutdown_projects"
    Then each project and model carries its shutdown date, how many of each kind run on it, the plan and whether it is paid, and the last trace and evaluation times
    And the online evaluation on another version, the guardrail attached directly and the archived project are not counted
    And no name, prompt text or evaluator setting

  @integration
  Scenario: models.shutdown_projects reads a page's projects only and leaves out the quiet ones
    Given a redeemed "ops:read" session naming "models.shutdown_projects"
    And the first project on a model had its last trace four months ago and no evaluation
    When the agent calls "models.shutdown_projects" one project at a time
    Then the first page is empty and carries a cursor, and the next page carries the next project
    And each page read the traces and default models of its own project only

  @integration
  Scenario: models.shutdown_projects names an organization it cannot read and answers the rest
    Given a page with three organizations, and the trace store of one of them does not answer
    When the agent calls "models.shutdown_projects"
    Then the answer names that organization as not read
    And the projects of the other two are answered

  @unit
  Scenario: models.shutdown_projects reads at most eight organizations at once when reads fail
    Given a page with twenty organizations whose traces cannot be read, and slow evaluation reads
    When the agent calls "models.shutdown_projects"
    Then at most eight evaluation reads run at the same time

  @integration
  Scenario: models.shutdown_projects counts topic clustering once when an online evaluation took it over
    Given a project whose topics come from an online evaluation, on a default model that shuts down
    When the agent calls "models.shutdown_projects"
    Then the project carries one topic clustering, not two

  @integration
  Scenario: models.shutdown_projects leaves out a topic clustering that has not run lately
    Given a project whose default model shuts down and whose daily topic clustering last ran two months ago
    When the agent calls "models.shutdown_projects"
    Then the project is not answered for its topic clustering

  @integration
  Scenario: What runs by itself on a model is read across every project
    Given enabled and paused online evaluations and guardrails, on a model of their own or a saved evaluator's
    And an archived evaluator with a deploy label
    And guardrails attached to a working, a revoked and an expired gateway key, to a key whose calls go to another project or to none, and one attached to no key
    And a workflow whose published version is not its latest one
    When each module answers what runs on that model
    Then the paused, the unattached and the unpublished ones are left out
    And an evaluator answers which deploy labels run the model and which do not

  @unit
  Scenario: A monitor pinned to a deploy label runs the model of that version
    Given a monitor with a model in its own settings, pinned to a deploy label of a saved evaluator
    When monitor answers what runs by itself on that model
    Then the monitor is on its own model only when the pinned version saves no settings
    And the evaluator's latest version does not decide it

  @unit
  Scenario: A monitor pinned to a deploy label counts on the model of that version
    Given a monitor with a model in its own settings, pinned to a deploy label of a saved evaluator
    When monitor counts what is saved on that model
    Then the monitor is counted only when the pinned version saves no settings

  @unit
  Scenario: The settings recovery switch decides whose model a monitor runs
    Given a monitor with a model in its own settings, on a saved evaluator that keeps its settings at the top level of its config
    When monitor answers what runs by itself on that model
    Then the saved evaluator's settings apply while the recovery is on
    And the monitor is on its own model once operators switch the recovery off
    And settings the evaluator saves in their own place apply either way

  @unit
  Scenario: The settings recovery switch decides whether a monitor counts on a model of its own
    Given a monitor with a model in its own settings, on a saved evaluator that keeps its settings at the top level of its config
    When monitor counts what is saved on that model
    Then the monitor is left out while the recovery is on
    And it is counted once operators switch the recovery off

  @integration
  Scenario: evaluators.prompt_conditions answers the judges whose prompts hold tags, by form
    Given a redeemed "ops:read" session naming "evaluators.prompt_conditions"
    And a judge with closed and unclosed conditions, and an archived one with tags only in older versions
    And a disabled monitor with tags in a judge prompt of its own
    When the agent calls "evaluators.prompt_conditions" with a limit of 2, then with the cursor it answered
    Then the first page carries how many evaluators hold each form in their latest version and in older ones, and how many monitors do
    And each page carries its rows' project id, evaluator or monitor id and counts, and no prompt text

  @integration
  Scenario: evaluators.prompt_conditions reads each judge once over its pages
    Given two evaluators and a monitor with tags
    When the agent reads "evaluators.prompt_conditions" one judge at a time
    Then the evaluators come first and then the monitor, each once

  @integration
  Scenario: models.shutdown_mail_recipients answers who the email about a day would go to
    Given a redeemed "ops:read" session naming "models.shutdown_mail_recipients"
    And two organizations use a model that shuts down on 1 April 2027, one with the release flag on
    When the agent calls "models.shutdown_mail_recipients" for that day, one organization at a time
    Then each organization carries its plan, whether the flag is on, the emails already recorded for it, its admins and how many would get one
    And it carries how many projects and items of each kind the email would name
    And no address, no name and no content, and no email is sent

  @integration
  Scenario: models.shutdown_mail_recipients answers nothing for a day without a shutdown
    Given a redeemed "ops:read" session naming "models.shutdown_mail_recipients"
    When the agent calls "models.shutdown_mail_recipients" for a day no model shuts down
    Then it answers no model and no organization

  @integration
  Scenario: models.shutdown_projects reads the guardrail monitor the gateway runs
    Given a gateway guardrail on an evaluator with two guardrail monitors, the older one on another model
    When the agent calls "models.shutdown_projects"
    Then the newer monitor is counted as a guardrail monitor
    And the gateway guardrail is not counted

  @integration
  Scenario: Saved models are counted across every project from what still runs
    Given evaluators, an evaluator with a labelled older version, a prompt with a tagged older version, workflows in the current and older formats, an evaluator pinned to an older workflow version and a default model config saved on a model
    And an archived evaluator, a deleted prompt and an archived workflow on it, and an old untagged prompt version
    When each module counts what is saved on that model
    Then what still runs is counted once per project, and per organization for the default model configs
    And the archived, deleted and replaced ones are not

  @integration
  Scenario: A model under a monitor's nested settings is counted and found like one at the top
    Given a monitor that names a model, or an embeddings model, under its nested settings
    When monitor counts what is saved on that model, and answers what runs by itself on it
    Then both name the monitor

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
    And data-privacy tallied ACME's Strict spans, its held span, a timeout to Presidio, an evaluator check, guardrail checks and refused API calls
    When the agent calls "pii.usage_by_org" over the last 7 days
    Then each organization carries its slug and plan, never its name, its ledger figures with price and estimated cost, and its tallied figures for trace masking, evaluators, guardrails and the API apart
    And a refused call is counted under its reason
    And a Strict batch stopped at the monthly cap is not counted as gone to Presidio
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

  @unit
  Scenario: pii.usage_by_org counts an organization that moved ClickHouse server once
    Given ACME moved to its own ClickHouse server and its older rows stayed on the shared one
    When the ledger is read over every server
    Then ACME's figures come from its own server alone
    And the organizations on the shared server keep theirs

  @unit
  Scenario: pii.usage_by_org reports a server as unread when its organization moves during the read
    Given ACME and Globex share a private ClickHouse server that is read through ACME
    When ACME moves off it while the ledger is being read
    Then that server's figures are left out and it is counted as unread

  @integration
  Scenario: pii.usage_by_org shows who pays for each organization
    Given a redeemed "ops:read" session naming "pii.usage_by_org"
    And billing says ACME pays from credits and Globex pays on its monthly bill
    When the agent calls "pii.usage_by_org" over the last 7 days
    Then each organization carries a payer of "credits", "monthly_bill", "none" or "unknown"
    And an organization since deleted carries "unknown"

  @integration
  Scenario: pii.usage_by_org shows unknown when the payer cannot be read
    Given a redeemed "ops:read" session naming "pii.usage_by_org"
    And billing cannot answer who pays for ACME
    When the agent calls "pii.usage_by_org" over the last 7 days
    Then ACME carries the payer "unknown"
    And every other organization is listed with its own payer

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
  Scenario: privacy.drop_rules_with_logs answers the settings that drop content beside what is stored with it
    Given a redeemed "ops:read" session naming "privacy.drop_rules_with_logs"
    And ACME's project drops input by an organization rule with one custom pattern, and Globex drops nothing
    And ACME's project holds coding agent logs, another app's logs and metric points with an input field
    When the agent calls "privacy.drop_rules_with_logs"
    Then only ACME is listed, with its project, the dropped categories, the rule's level, dates and pattern count
    And each kind of record has its count, its count since the change and its oldest date
    And the same figures are summed per organization and in totals
    And the stores are asked from the day the rule was written
    And the places no figure covers are named, so a zero is not read as nothing stored
    And no custom pattern, name or text is answered

  @integration
  Scenario: privacy.drop_rules_with_logs says which kind it could not count
    Given a redeemed "ops:read" session naming "privacy.drop_rules_with_logs"
    And ACME's project drops input, its log store cannot be read and its spans hold an input field
    When the agent calls "privacy.drop_rules_with_logs"
    Then both kinds of log records are null, the spans are counted, and the project counts as unread

  @integration
  Scenario: privacy.drop_rules_with_logs reads no store for a project that drops by custom pattern only
    Given a redeemed "ops:read" session naming "privacy.drop_rules_with_logs"
    And ACME's project drops one custom pattern and no category
    When the agent calls "privacy.drop_rules_with_logs"
    Then the project is listed with the number of its patterns and no kind counted, and no store is read

  @integration
  Scenario: privacy.drop_rules_with_logs leaves out an organization whose projects keep everything
    Given a redeemed "ops:read" session naming "privacy.drop_rules_with_logs"
    And ACME's organization rule drops input and its only project's own rule captures it
    When the agent calls "privacy.drop_rules_with_logs"
    Then ACME is not listed

  @unit
  Scenario: privacy.drop_rules_with_logs counts only what a page answers
    Given ten organizations with a project each that drops input
    When the function is read five organizations per page to the end
    Then each project is counted once, and never more than four at a time

  @unit
  Scenario: privacy.drop_rules_with_logs sums over projects and organizations
    Given two organizations, one with two projects that drop input and hold metric points and one with one
    When the function is read
    Then each organization has the sum of its projects, and the totals the sum of both

  @unit
  Scenario: privacy.drop_rules_with_logs pages the projects of one organization
    Given an organization with three projects that drop input, and another that drops input
    When the function is read for that organization with one project per page
    Then every page answers one of its projects, in the order of their ids, beside the counts of all three

  @integration
  Scenario: evaluators.version_coverage answers the versioned share of runs per evaluator type
    Given a redeemed "ops:read" session naming "evaluators.version_coverage"
    And evaluation counted a mostly versioned LLM judge type, a never versioned type and two custom checks
    When the agent calls "evaluators.version_coverage" over the last 7 days
    Then it answers the runs with and without a version and the versioned share, overall and per type
    And each type carries its evaluators, those with a versioned run and those with both kinds
    And the custom checks sum under "workflow", types busiest first, with no evaluator name

  @integration
  Scenario: evaluators.version_coverage refuses a range over 31 days
    Given a redeemed "ops:read" session naming "evaluators.version_coverage"
    When the agent calls it with a range of 40 days
    Then it is refused 422 with "staff_function_bad_input"
    And no run is read

  @integration
  Scenario: evaluators.version_coverage counts runs with and without a version per evaluator type
    Given runs of two evaluators of one type, one with and one without the evaluator version, and a run of another type
    When the version coverage is counted over the range
    Then the type answers its runs, its versioned runs, its evaluators and those with a versioned run

  @integration
  Scenario: evaluators.version_coverage reads each run's latest revision across every project
    Given two projects' runs in ClickHouse, one run revised to carry its version
    When the version coverage is read over the range
    Then each run counts once by its latest revision, versioned or not
    And an evaluator with both kinds of run counts as mixed

  @unit
  Scenario: evaluators.version_coverage says how many ClickHouse servers it could not read
    Given one private ClickHouse server cannot be read
    When the version coverage is read
    Then it answers the runs of the servers it could read and counts one unread server

  @integration
  Scenario: automation.trigger_sent_retention answers the prune's state and the rows past retention
    Given a redeemed "ops:read" session naming "automation.trigger_sent_retention"
    When the agent calls "automation.trigger_sent_retention"
    Then it answers the prune's last and next wake, its runs still in the outbox by state, with delivered runs swept after 24 hours, and the last finished run
    And every sent-alert row, those past 90 days and those the prune would delete now, with the oldest row's time
    And a prune that never woke or an empty table answers nulls

  @unit
  Scenario: automation.trigger_sent_retention answers the prune's last runs and the rows it has left
    Given the prune process woke and its runs are kept in the outbox in several delivery states
    When automation answers its retention state
    Then it answers the wakes, the runs per state, the newest finished run and the row counts

  @integration
  Scenario: automation.trigger_sent_retention counts rows past ninety days by the prune's own rule
    Given sent-alert rows inside and past 90 days, one past it held by an open incident
    When the rows are counted
    Then the expired rows count both and the prunable rows only the one the prune would delete

  @integration
  Scenario: automation.alert_fire_lag buckets evaluation alerts by trace age at send time
    Given a redeemed "ops:read" session naming "automation.alert_fire_lag"
    And ACME's evaluation alerts were sent on traces 2 minutes, 30 minutes and 3 hours old
    And Globex's on a trace a week old and on a trace with no summary
    When the agent calls "automation.alert_fire_lag" since the start of yesterday
    Then it answers the fires under 5 minutes, from 5 to 60 minutes, over 1 hour, from 1 to 24 hours, over 24 hours and with no trace found
    And the same per UTC day of sending and per project with its triggers, projects most over 1 hour first
    And no trace id

  @integration
  Scenario: automation.alert_fire_lag looks a fired trace's start up from 30 days before the range
    Given a redeemed "ops:read" session naming "automation.alert_fire_lag"
    When the agent calls "automation.alert_fire_lag" since the start of yesterday
    Then it reads at most 20,001 alerts in the range, newest first
    And each project's fired traces' starts once, from 30 days before the range to its end

  @integration
  Scenario: automation.alert_fire_lag refuses a range over 31 days
    Given a redeemed "ops:read" session naming "automation.alert_fire_lag"
    When the agent calls it with a range of 40 days
    Then it is refused 422 with "staff_function_bad_input"
    And no alert is read

  @unit
  Scenario: automation.alert_fire_lag counts each trace age at its bucket's lower edge
    Given alerts sent exactly 0 minutes, 5 minutes, 1 hour and 24 hours after their traces started
    When their ages are bucketed
    Then each lands in the bucket that starts at its age, and over 1 hour sums the two buckets above it

  @unit
  Scenario: automation.alert_fire_lag says when the range held more alerts than one read takes
    Given 20,005 evaluation alerts sent in the range
    When the agent calls "automation.alert_fire_lag"
    Then it answers truncated, counts the newest 20,000 and reads their traces a thousand at a time

  @unit
  Scenario: automation.alert_fire_lag keeps only triggers that read evaluations
    Given triggers with sent alerts, some filtering on evaluations and some on other fields
    When automation reads the evaluation alert fires
    Then only the fires of triggers that read evaluations are answered

  @integration
  Scenario: automation.alert_fire_lag reads the sent alerts of triggers that read evaluations
    Given sent alerts on traces in and out of the range across projects
    When automation reads the fires of the triggers that read evaluations
    Then it answers each fire's project, trigger, trace and send time, newest first and at most the limit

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

  @unit
  Scenario: evaluators.version_coverage pages read the range the first page read
    Given a first page of version coverage read with no range end, and a cursor for the rest
    When the next page is read an hour later with that cursor
    Then it reads the same range end as the first page
    And a cursor sent with a different range end is refused with "staff_function_bad_cursor"
