Feature: A waiting /changes long-poll reads the change feed only when it moved

  Every gateway pod holds one /changes long-poll open per organization it serves.
  A waiting poll reads its organization's feed once when it arrives, then waits
  on one scan per process that reads which organizations got a new revision. It
  reads its feed again only when that scan says its organization moved, so a
  quiet organization costs one feed read per poll, not one every few seconds.
  The scan is a wake hint: the answer always comes from the organization's own
  feed, so a missed hint delays an event by one poll and never loses it.

  @integration
  Scenario: A quiet long-poll reads its organization's feed once
    Given an organization whose feed has nothing past the gateway's revision
    When the gateway long-polls /changes and nothing changes before the timeout
    Then the answer is 204 echoing the gateway's revision
    And the organization's feed was read once

  @integration
  Scenario: A change committed during the wait answers the waiting long-poll
    Given a long-poll waiting on a quiet organization
    When a change is committed for that organization
    Then the long-poll answers 200 with that change before its timeout
    And the organization's feed was read twice

  @integration
  Scenario: A change in another organization does not read this organization's feed
    Given a long-poll waiting on a quiet organization
    When a change is committed for another organization
    Then the waiting long-poll answers 204 at its timeout
    And its organization's feed was read once

  @integration
  Scenario: One scan serves every long-poll waiting in the process
    Given twenty long-polls waiting on twenty quiet organizations
    When they wait for three seconds
    Then each organization's feed was read once
    And the cross-organization scan ran about once a second, not once per poll

  @unit
  Scenario: A change scanned before the poll started waiting still wakes it
    Given the scan has already seen a revision past the gateway's revision
    When the long-poll's first read finds nothing and it starts waiting
    Then it reads the feed again at once instead of waiting for the timeout

  @unit
  Scenario: A waiter on an idle watch anchors the scan at once
    Given no long-poll has waited in this process for a whole scan interval
    When a long-poll starts waiting
    Then the scan reads the feed's newest revision at once, not after an interval
    And a change committed between the poll's feed read and that baseline stays inside the late-commit window

  @unit
  Scenario: A revision that commits after a higher one still wakes its waiters
    Given the scan has already seen a higher revision of another organization
    When a lower revision of the waiting organization becomes visible later
    Then the next scan rereads the late-commit window and wakes that waiter

  @unit
  Scenario: A scan that fails keeps the watch running
    Given a long-poll waiting on a quiet organization
    When a scan or the baseline read fails
    Then the watch scans again after an interval
    And a later change still wakes the waiting long-poll

  @unit
  Scenario: A waiter after a failed scan and an idle tick still anchors at once
    Given a scan failed and then no long-poll waited for a whole scan interval
    When a long-poll starts waiting
    Then the scan reads the feed's newest revision at once, not after an interval

  @unit
  Scenario: A wait whose deadline has passed answers at once
    Given a long-poll whose deadline has already passed
    When it starts waiting
    Then it times out at once without starting a scan

  @integration
  Scenario: A hint the feed does not confirm does not wake the poll again
    Given the scan reports a revision the organization's feed no longer holds
    When the long-poll reads the feed after that hint and finds nothing
    Then it waits until a newer revision or its timeout without reading again
