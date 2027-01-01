Feature: Gateway realtime-session metering

  A realtime voice call runs for minutes while its client, or the gateway
  holding its socket, reports what each response used. Every report is its own
  spend record, so the budgets on the key see the call's spend while it runs.
  A session that never reports closes as cost unknown: nothing is charged for
  it, and the budgets it belongs to count it.
  ADR-097 carries the reasoning.

  Rule: Each usage report is recorded once, as its own spend record

    @unit
    Scenario: A keyed report is confirmed as its own spend record and leaves the session open
      Given an open realtime session
      When a usage report arrives naming the response it belongs to
      Then one spend record named by the session and the response is confirmed
      And it carries the session's organization, key, team, owner and trace
      And the session stays open

    @unit
    Scenario: Two reports with the same response id count once
      Given a usage report was recorded for a response
      When the same report is delivered again
      Then nothing more is confirmed and the answer says duplicate
      And the session's recorded cost is unchanged

    @unit
    Scenario: A report after the session closed records nothing
      Given a session that closed on a usage report
      When another usage report arrives for it
      Then nothing is confirmed and the answer says already closed

    @unit
    Scenario: A report key is reduced to the characters a spend record id may carry
      When a report key carries characters outside letters, digits, underscore and hyphen
      Then they are dropped and the key is cut at 128 characters

    @unit
    Scenario: A transcription report is priced under the session's transcription model
      Given a session that declared a transcription model
      When a report priced as transcription arrives
      Then it is rated under the transcription model, not the session's model
      And a report that names a model of its own is rated under that one

    @unit
    Scenario: Transcription usage with no model named has no known cost
      Given a session that declared no transcription model
      When a report priced as transcription arrives and names no model
      Then its quantities are recorded with no cost, marked as unpriced
      And the session's own model does not price them

    @unit
    Scenario: A final report records its usage and closes the session
      When a report marked final arrives
      Then its usage is recorded as a report
      And the session closes with its own record confirmed at no quantities

    @unit
    Scenario: A bare close after reports closes the session at what they recorded
      Given a session that recorded reports
      When a report marked final arrives with no usage
      Then the session closes with its own record confirmed at no quantities
      And no further report is recorded

    @unit
    Scenario: A client that closes its session without reporting usage leaves the cost unknown
      Given a client-metered session with no reports
      When the client closes it with no usage, or with a total of zero
      Then the session closes for the reason that it closed without a usage report
      And nothing is confirmed on its spend record

    @integration
    Scenario: The internal usage route answers what the report did and what it cost
      Given a session booked with its kind, metering and transcription model
      When the gateway posts a keyed usage report to the internal usage route
      Then it answers the report's status, its cost, the session's cost so far and the budget verdict
      And the same report posted again answers duplicate at no cost
      And a report for a session that does not exist answers 404 realtime_session_not_found

    @integration
    Scenario: A gateway that sends none of the new fields still books and closes a session
      When a reservation and a usage report arrive carrying only the fields an older gateway sends
      Then the session is booked with no kind
      And the single report closes it

    @integration
    Scenario: A credential expiry can be recorded on its own
      When a patch carries only the credential's expiry
      Then the session records it and stays open

  Rule: A session total closes the session on its own record

    @unit
    Scenario: A session total with no earlier reports confirms the whole total
      Given an open session with no reports
      When a usage report arrives with no report key
      Then the whole usage is confirmed on the session's own record
      And the session closes

    @unit
    Scenario: A session total after keyed reports confirms only what they left out
      Given keyed reports already recorded part of a session's usage
      When a usage report arrives with no report key
      Then only the quantities the reports did not record are confirmed on the session's own record
      And a quantity the reports already exceeded is confirmed at zero

  Rule: A usage report answers where the key's budgets stand

    @unit
    Scenario: A report that takes a blocking budget to its limit says so
      Given a blocking budget on the key's chain
      When a report's cost takes the budget's spend to its limit
      Then the answer flags the budget as exceeded and names its scope and id

    @unit
    Scenario: The session's recent reports count before the ledger holds them
      Given the budget ledger has not been debited for a report recorded a moment ago
      When the budgets are read for the next report
      Then that report's cost is counted on top of the ledger's spend

    @unit
    Scenario: A budget read that fails answers unknown rather than a guess
      Given the budgets cannot be read
      When a usage report is recorded
      Then the report is still recorded
      And the answer marks the budget verdict unknown and not exceeded

  Rule: A session's spend belongs to the end user its mint named

    @unit
    Scenario: Every spend record of a session carries the mint's end user
      Given a realtime session whose mint named an end user
      When a keyed report, then the session total, are recorded
      Then each spend record carries that end user id

    @unit
    Scenario: A session minted with no end user records none
      Given a realtime session whose mint named no end user
      When a usage report is recorded
      Then its spend record carries an empty end user id

    @unit
    Scenario: A late report is attributed to the mint's end user
      Given a client-metered session whose mint named an end user and that closed unreported
      When a usage report arrives for it
      Then the report's spend record carries that end user id

    @unit
    Scenario: A report that exhausts the end user's budget says so
      Given a per-end-user budget on the key
      And a realtime session whose mint named an end user
      When a report's cost takes that end user's bucket to its limit
      Then the budget read names the session's end user
      And the answer flags the budget as exceeded with scope attributed_user

    @integration
    Scenario: The internal reserve route stores the end user the gateway sends
      When the gateway books a session with an end user id and reports usage on it
      Then the session row holds that end user id
      And the report's spend record carries it

  Rule: A session that stops reporting is still settled

    @unit
    Scenario: A client-metered session that never reported closes with its cost unknown
      Given a client-metered realtime, live, speech or transcription session past the open window with no reports
      When the reconciler runs
      Then no spend record is confirmed and no report is stored for it
      And the session closes for the reason that no usage report arrived

    @unit
    Scenario: The span of an unreported session sits at the start of the session
      Given a client-metered session that closes with no usage report
      Then its settlement span starts and ends when the session was minted
      And it states no cost and no token counts
      And it is marked as usage not reported

    @unit
    Scenario: A session whose reports stopped closes at what was recorded
      Given a client-metered session past the open window that recorded reports
      When the reconciler runs
      Then no further report is recorded
      And the session closes with its own record confirmed at no quantities
      And its settlement span ends when the session last reported

    @unit
    Scenario: A gateway-metered session with no reports closes at nothing
      Given a gateway-metered session that went silent with no reports
      When the reconciler runs
      Then the session closes with its own record confirmed at no quantities

    @unit
    Scenario: A session expired under the cap lock is still settled
      Given the key's next mint expired a metered session that outlived the window
      When the reconciler runs
      Then the expired session is settled and closed

    @unit
    Scenario: A session released by the gateway is not settled
      Given a metered session the gateway released because its credential was never used
      When the reconciler runs
      Then the session is left as released and nothing is charged

    @unit
    Scenario: A session booked without a kind is left to the vendor report
      Given a session with no kind past the open window
      When the reconciler runs
      Then it is expired as before and nothing is charged

    @unit
    Scenario: A gateway-held session that went silent is closed at its recorded usage
      Given an open live session the gateway meters whose last report is over three minutes old
      When the reconciler runs
      Then the session closes for the reason that the gateway lost it
      And nothing beyond its recorded reports is charged

    @unit
    Scenario: A gateway-metered call still reporting past the open window stays open
      Given an open session the gateway meters that was booked over an hour ago
      And it reported within the last three minutes
      When stale sessions are expired and the reconciler runs
      Then the session stays open

    @unit
    Scenario: A report that measured nothing only marks the session as heard from
      Given an open session the gateway meters
      When a keyed report with no quantities arrives
      Then no spend record is confirmed and no report is stored
      And the session records when it was last heard from

    @unit
    Scenario: Each settled session is counted by the reconciler
      Given one session that recorded reports and one that never reported, both past the open window
      When the reconciler runs
      Then it answers two settled sessions, one of them unreported

    @unit
    Scenario: The settlement span states the whole call
      Given a session with recorded reports is closed
      Then the one settlement span carries the reports' summed quantities and cost
      And what the session's own record confirmed is added to it

  Rule: A report that arrives late replaces the unknown cost

    @unit
    Scenario: A late keyed report is recorded on a session that closed unreported
      Given a session that closed with no usage report
      When a report naming its response arrives
      Then it is confirmed as its own spend record and the answer says recorded
      And the session's own record is confirmed at no quantities, so its cost is no longer unknown
      And the same report delivered again is a duplicate

    @unit
    Scenario: A late session total is recorded once
      Given a session that closed with no usage report
      When the session total arrives
      Then what the session's reports have not recorded is confirmed
      And a later report for the session answers already closed

    @unit
    Scenario: A late total the reports already covered ends the session
      Given a session that closed with no usage report and then recorded a late report
      When a session total arrives that adds no usage to it
      Then the answer says closed and no spend is confirmed for it
      And a later report for the session answers already closed

    @unit
    Scenario: A late report with no known cost leaves the trace's cost unknown
      Given a session that closed with no usage report and named no transcription model at its mint
      When its transcription usage is reported
      Then the span of the report names a model no price is known for
      And it is not marked as reported late

    @unit
    Scenario: A late total with no known cost leaves the trace's cost unknown
      Given a session on a model with no price that closed with no usage report
      When the session total arrives
      Then its spend record says the model has no price
      And the span of the total is not marked as reported late

    @unit
    Scenario: A late report writes its own span
      Given a session that closed with no usage report and wrote its settlement span
      When a late report is recorded
      Then a second span states the report's cost and quantities, marked as reported late
      And it starts when the session was minted and has an id of its own

    @unit
    Scenario: A late close with no usage changes nothing
      Given a session that closed with no usage report
      When a close with no usage arrives
      Then the answer says already closed and the cost stays unknown

    @unit
    Scenario: A close and the only report arrive at the same moment
      Given an open client-metered session with no reports
      When a bare close and a usage report are stored at the same moment, in either order
      Then the usage is confirmed once
      And the session does not stay closed as unreported
      And the trace states the reported cost
      And the same holds when settling it failed halfway and the report is sent again

  Rule: A budget counts the sessions it knows no cost of

    # A session nothing measures debits no budget, so a blocking budget cannot
    # stop it. The count is what tells the owner of the key that it happens.

    @integration
    Scenario: A reservation warns from the twentieth unreported session
      Given a blocking budget on the key
      When the reservation that makes 20 unreported sessions is booked
      Then its answer states the count
      And the reservation before it stated none
      And later ones are booked too, each with the count it reached
      And open sessions and sessions that closed unreported both count

    @integration
    Scenario: A usage report takes its session out of the count
      Given a key with unreported sessions
      When usage is reported for one of them, late or not
      Then the count goes down by one
      And closing a session without usage leaves the count as it was

    @unit
    Scenario: A key without a blocking budget is not warned
      Given a key whose only budget warns
      When its unreported sessions pass 20
      Then the next session is booked with no warning

    @unit
    Scenario: Sessions before the budget's period or its creation do not count
      Given a daily and a monthly blocking budget on the key
      When unreported sessions are counted
      Then each budget counts from the start of its period
      And a budget created inside its period counts from its creation
      And a budget whose period never rolls over counts the last 31 days
      And the highest of the counts is stated

    @unit
    Scenario: A budget for one provider counts only that provider's sessions
      Given a blocking budget on the key that filters on one provider
      And 25 unreported sessions of another provider
      When a session of the filtered provider is reserved
      Then it is booked with no warning

    @unit
    Scenario: A budget per end user counts only that end user's sessions
      Given a blocking budget per end user on the key
      When a session is reserved for an end user
      Then only that end user's unreported sessions count

    @integration
    Scenario: Resetting one end user's spend starts their count again
      Given a blocking budget per end user and two end users with unreported sessions
      When the spend of one of them is reset inside the period
      Then that end user's sessions count from the reset
      And the other's still count from the start of the period

    @unit
    Scenario: Gateway-metered and hosted-agent sessions are not counted
      When a session the gateway or the vendor measures is reserved
      Then no unreported sessions are counted for it

    @unit
    Scenario: A budget read that fails does not refuse the session
      Given the key's budgets cannot be read
      When a client-metered session is reserved
      Then it is booked with no warning

    @integration
    Scenario: The internal reserve route states the unreported sessions
      Given a key with a blocking budget and 20 or more unreported sessions
      When the gateway posts a reservation for it
      Then it answers the booking with the count

    @unit
    Scenario: A budget counts the unreported sessions of its own scope
      Given unreported sessions on several keys and projects of an organization
      When the unreported sessions of a budget are counted
      Then an organization, project or key budget counts the sessions of its own scope
      And a team, person or group budget counts the sessions of the keys it covers, disabled ones too
      And a budget per end user counts the sessions that name an end user
      And a count that fails leaves the budget readable

    @integration
    Scenario: The budget page counts the voice sessions it knows no cost of
      Given a budget with unreported voice sessions in its period
      When its page is opened
      Then it shows how many there are, with "Cost: Not known"
      And a blocking budget says it cannot stop such a session
      And it links to how usage is reported
