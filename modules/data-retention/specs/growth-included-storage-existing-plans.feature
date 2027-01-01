Feature: Existing Growth plans get the storage time they include
  As a customer on a Growth plan
  I want my organization to keep data for the 90 days the plan includes
  So that a plan bought earlier stores data as long as one bought today

  The upgrade step `data-retention:growth-included-storage-for-existing-plans` visits each
  organization once. The 90 days are kept as 91, 13 whole weeks. It saves settings only.

  Background:
    Given the step runs on LangWatch Cloud
    And rewrites of stored data are held by "ops_stored_retention_rewrites_held"
    And "acme" has a live Growth subscription

  # What changes

  @unit
  Scenario: An organization without a storage setting gets the included time
    Given "acme" has no storage setting of its own
    When the step visits "acme"
    Then every category of "acme" keeps data for 91 days

  @unit
  Scenario: The time a plan started on is raised to the included time
    Given "acme" keeps every category for 49 days, as its plan set it
    And the audit log shows no storage change by "acme"
    When the step visits "acme"
    Then every category of "acme" keeps data for 91 days

  @unit
  Scenario: Any other time on the organization stays
    Given "acme" keeps its categories for 7, 63 and 182 days
    When the step visits "acme"
    Then those settings are as they were

  @unit
  Scenario: Only the categories without a chosen time are raised
    Given "acme" keeps traces for 49 days, scenarios for 63 and experiments for 35
    When the step visits "acme"
    Then traces are kept for 91 days
    And scenarios and experiments are kept as they were

  @unit
  Scenario: Settings on a project or a team stay
    Given a project and a team of "acme" have storage settings they chose
    When the step visits "acme"
    Then the organization keeps data for 91 days
    And the settings of the project and the team are as they were

  # What the organization chose is left alone

  @unit
  Scenario Outline: An organization that touched its storage setting is left alone
    Given the audit log shows that "acme" <did> on the organization
    When the step visits "acme"
    Then no setting of "acme" changes
    And the log names the reason "organization_changed_storage"

    Examples:
      | did                         |
      | set a storage time          |
      | set a billed storage time   |
      | removed a storage time      |

  @unit
  Scenario Outline: A time removed before the plan started is still their choice
    Given 91 days were saved on "acme" and removed again before its plan started
    And two projects of "acme" were given longer times
    And the plan then stored 49 days on "acme" without an audit entry
    And the audit log holds <entries>
    When the step visits "acme"
    Then no setting of "acme" changes
    And the log names the reason "organization_changed_storage"
    And the settings of both projects are as they were

    Examples:
      | entries              |
      | every one of these   |
      | only the removals    |

  @unit
  Scenario Outline: An organization the audit log cannot answer for is left alone
    Given <gap>
    When the step visits "acme"
    Then no setting of "acme" changes
    And the log names the reason "<reason>"

    Examples:
      | gap                                                           | reason                       |
      | the audit log holds nothing about "acme"                      | audit_log_empty              |
      | the audit log of "acme" starts after its 49 days were saved   | audit_log_starts_later       |
      | the 49 days were saved again and no entry says by whom        | change_not_in_audit_log      |
      | a setting was saved and is gone and no entry says by whom     | change_not_in_audit_log      |
      | an entry does not say which setting it changed                | audit_entry_unclear          |

  # Who is not visited with a change

  @unit
  Scenario Outline: Every Growth subscription counts
    Given the active subscriptions of "acme" are <active>
    When the step visits "acme"
    Then every category of "acme" keeps data for 91 days

    Examples:
      | active                                      |
      | Growth                                      |
      | Growth per seat, monthly or annual          |
      | Growth and a newer Free one                 |
      | Growth and an older Free one                |
      | one Growth that is paid and one that is not |

  @unit
  Scenario Outline: Only a live Growth subscription counts
    Given "acme" has <plan>
    When the step visits "acme"
    Then no setting of "acme" changes
    And the log names the reason "no_live_growth_subscription"

    Examples:
      | plan                                                    |
      | no active subscription, also after a cancelled Growth   |
      | an active Free subscription only                        |
      | a licence or a trial licence and no active subscription |
      | an active subscription to any plan that is not Growth   |

  @unit
  Scenario Outline: Another paid plan, a licence or an unpaid subscription leaves it alone
    Given "acme" has an active Growth subscription
    And <also>
    When the step visits "acme"
    Then no setting of "acme" changes
    And the log names the reason "<reason>"

    Examples:
      | also                                                     | reason                     |
      | an active paid subscription to another plan, old or new  | other_paid_subscription    |
      | its plan comes from a licence                            | plan_from_licence          |
      | the subscription is unpaid for 21 days, so it has Free   | growth_subscription_unpaid |

  @unit
  Scenario: An organization on its own ClickHouse server is left alone
    Given the data of "acme" is on its own ClickHouse server
    When the step visits "acme"
    Then no setting of "acme" changes
    And the log names the reason "own_clickhouse_server"

  @unit
  Scenario: The step does not run on self-hosted
    When the module's upgrade steps are listed
    Then the step is enrolled for every organization of LangWatch Cloud
    And it does not run on self-hosted installations
    And it waits until no older release is live

  # Stored data

  @unit
  Scenario: Only the setting is saved while rewrites are held
    When the step visits "acme" and raises its setting
    Then no stored row is rewritten or deleted
    And no command to rewrite stored rows is sent

  @unit
  Scenario Outline: The step waits while the switch does not hold rewrites
    Given the switch is <state>
    When the step visits "acme"
    Then no setting of "acme" changes
    And "acme" is visited again at the next pass

    Examples:
      | state      |
      | off        |
      | unreadable |

  # Once, and the customer wins

  @unit
  Scenario: A second visit changes nothing
    Given the step raised the setting of "acme"
    When the step visits "acme" again
    Then no setting of "acme" is written
    And the first visit already settled "acme" for good

  @unit
  Scenario: A setting saved while the step runs wins
    Given "acme" saves 35 days after the step read its settings
    When the step writes
    Then "acme" keeps data for 35 days

  @unit
  Scenario Outline: A visit that fails is finished by the next one
    Given <failure> while the step visits "acme"
    And no category is left raised on its own
    When the step visits "acme" again
    Then every category of "acme" keeps data for 91 days
    And the cached setting of its projects is cleared

    Examples:
      | failure                          |
      | the second save fails            |
      | the cached setting is not cleared |

  @integration
  Scenario: Every category is saved together
    Given settings of 49 days for several categories
    When they are raised together and one save fails
    Then none of them is raised
    And when one was changed since it was read, the others are raised and that one stands

  @integration
  Scenario: A raise applies only to the setting it was decided on
    Given a stored setting of 49 days
    When it is raised after the customer saved it again, changed it or removed it
    Then the customer's setting stands

  @unit
  Scenario: Each organization leaves one log line
    When the step visits an organization
    Then one line names its id with the old and the new days, or the reason it was left alone
    And the line holds no name
