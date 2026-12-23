Feature: Nurturing tells Customer.io whether each person confirmed their email
  Every 15 minutes one job reads each person's email_verified from user's own rows and sets it
  on the person's existing Customer.io profile. It is off at release and switched on in stages:
  one profile, a small group, then everyone at a slow pace (process README, "Switching on the
  email verified sync").

  # Off unless NURTURING_EMAIL_VERIFIED_SYNC is "on".
  @unit
  Scenario: The email verified sync sends nothing until it is switched on
    Given a deployment that sets no email verified sync switch
    When the sync runs over people with confirmed and unconfirmed addresses
    Then nothing is sent to Customer.io and no account is read

  # The CDP identify creates unknown people; the Track API's update with _update: true never does.
  @unit
  Scenario: Every email verified call the sync makes is update-only
    Given the sync is switched on over several people
    When it runs
    Then every call is a Track API person update carrying _update true
    And no call goes to the identify, batch or any other creating endpoint

  # The base ends in /v1 for the CDP calls; the Track API's path carries its own version.
  @unit
  Scenario: An overridden Customer.io base takes the Track calls under its path
    Given a Customer.io base URL ending in /v1, with or without a path prefix
    When a person is updated
    Then the call goes to /api/v1/customers under that base without its /v1

  # The CDP host serves no Track path.
  @unit
  Scenario: A regional CDP base takes the Track calls at that region's Track host
    Given a Customer.io base URL set to the US or EU CDP endpoint
    When a person is updated
    Then the call goes to that region's Track host

  @unit
  Scenario: A US deployment takes the Track calls at the US Track host
    Given the US region and no Customer.io base URL
    When a person is updated
    Then the call goes to the US Track host

  @unit
  Scenario: A Customer.io base that is not an http or https URL refuses the boot
    Given a Customer.io base URL with no http or https scheme
    When the config is read
    Then it is refused, whether or not the sync is switched on

  # The URL is named in errors and logs, so it must never hold a secret.
  @unit
  Scenario: A Customer.io base carrying credentials refuses the boot
    Given a Customer.io base URL with a user name or password in it
    When the config is read
    Then it is refused without the URL being repeated

  # Fewer than five a run could never see five refusals in a row.
  @unit
  Scenario: A per-run cap below the refusals alarm refuses the boot
    Given a per-run cap of four people
    When the config is read
    Then it is refused, while five is taken

  @unit
  Scenario: A confirmed person is sent true and an unconfirmed one false
    Given the sync is switched on over a confirmed and an unconfirmed person who sign in with a password
    When it runs
    Then Customer.io is told email_verified true for the first and false for the second

  # Microsoft may create an account unconfirmed when the tenant sends no verification claim.
  @unit
  Scenario: An unconfirmed person whose only sign-in is Microsoft is sent no value
    Given the sync is switched on over an unconfirmed person who signs in only with Microsoft
    And an unconfirmed person who signs in with Microsoft and a password
    And a confirmed person who signs in only with Microsoft
    When it runs
    Then nothing is sent for the first, false for the second and true for the third

  # A 4xx other than 401, 403, 408 and 429 refuses that one person; the weekly full pass tries again.
  @unit
  Scenario: A person Customer.io refuses is skipped and the people after them are sent
    Given the sync is switched on over five people
    And Customer.io refuses the third with a 400
    When it runs
    Then every person after the third is sent in the same run
    And the refusal is logged with the person's user id and the status only, no email address

  # A 429, a 5xx or no answer is not the person's fault.
  @unit
  Scenario: A send Customer.io cannot take for now stops the run and the next run starts at that person
    Given the sync is switched on over more people than one page holds
    And Customer.io answers 408, 429, 503 or nothing for a person in the second page
    When the sync runs, stops, and runs again once Customer.io takes calls
    Then the first run sends no one after that person
    And the second run starts at that person and sends everyone after them
    And no one sent before that person is sent again

  # Without an alarm a stopped sync is a queue nobody sees.
  @unit
  Scenario: A rejected key or many refusals in a row stop the run with an alarm
    Given the sync is switched on
    When Customer.io answers 401 or 403, or refuses five people in a row
    Then the run stops there and the alarm fires: an error line and the alarm's failure count
    And after five refusals in a row the walk keeps its place before the first of them
    And it does so when the refusals span two pages
    And a person who is sent nothing does not end the run of refusals

  # One person who always gets a 5xx would otherwise hold the walk in silence.
  @unit
  Scenario: Several runs in a row stopping for later raise the alarm
    Given the sync is switched on with a limit of runs that stop for later
    When that many runs in a row stop for later
    Then the alarm fires: an error line and the alarm's failure count
    And a run that does not stop for later starts the count again

  # A write still committing must not be stepped over.
  @unit
  Scenario: A change made moments ago waits for a later run
    Given a person changed less than five minutes before a run
    When the walk runs
    Then they are not sent
    And a later run sends them

  @unit
  Scenario: A run prunes its own outbox rows older than a week
    Given the sync runs as its scheduled process
    When a run completes
    Then its rows dispatched more than seven days ago are deleted
    And a prune that fails leaves the run completed

  # The outbox retries a handler that throws, within seconds and about ten times; a stop must not.
  @unit
  Scenario: A stopped run is not retried before the next scheduled run
    Given the sync runs as its scheduled process
    When a run stops for later or with the alarm
    Then the run completes once, with one summary line and at most one alarm line
    And the next 15-minute run resumes from the saved place
    But an unexpected failure, such as a read that broke or a bug in a send, still fails the run so it is retried

  # One run must end before its lease does, or a second worker walks the same people.
  @unit
  Scenario: A run that is running out of time stops and the next run goes on from there
    Given the sync is switched on and Customer.io answers slowly
    When a run uses up its time budget partway through the walk
    Then it stops there with its place saved after the last person sent
    And the summary line says it ran out of time

  # A list moves no watermark, so the next run starts the list over.
  @unit
  Scenario: A list run that is running out of time stops
    Given the sync is switched on with a list and Customer.io answers slowly
    When a run uses up its time budget partway through the list
    Then it sends no one after that point
    And the summary line says it ran out of time

  @unit
  Scenario: Many people changed at the same instant are each sent once
    Given the sync is switched on over more people than two pages hold, all changed at one instant
    When it runs, in one run and across runs capped below a page
    Then every person is sent exactly once

  # The line's text must not contain the alarm's, or the log alert would fire on a healthy run.
  @unit
  Scenario: Every run leaves one summary line
    Given the sync is switched on
    When a run finishes, finds nothing to send, runs out of time, stops for later, stops with the alarm or fails
    Then it leaves exactly one info line of counts, with no name, email address or user id

  # A keyless channel drops each call unsent, so counting them as sent would be a false summary.
  @unit
  Scenario: Without a Customer.io key the email verified sync does not run
    Given the sync is switched on but the Customer.io channel has no key
    When its run comes
    Then no run is scheduled, no account is read and no send is counted

  # Stages one and two of the switch-on.
  @unit
  Scenario: A list of people limits the sync to them and moves no watermark
    Given the sync is switched on with a list of two user ids
    When it runs twice
    Then each run sends those two people only
    And the walk over everyone has not started

  # Changes that bump no updatedAt (a linked sign-in method) are caught by the weekly full pass.
  @unit
  Scenario: A walk that caught up starts over from the first person a week after its pass began
    Given the sync walked everyone and caught up
    When it runs a week after the pass began
    Then the next run sends everyone again from the first person
