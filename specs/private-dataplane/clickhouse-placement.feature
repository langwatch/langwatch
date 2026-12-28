Feature: Many organizations share one placement on a managed ClickHouse server

  A placement is one database that many organizations share, away from the shared server. It is
  routed with the variables one organization's own server uses, under a reserved id:
  CLICKHOUSE_URL__free1__placement_free1. Organization.privateClickHouseLabel stores that id for
  each organization on it. As a platform operator I want organizations there to be served as on
  the shared server, each seeing its own rows only. The decision is ADR-293.

  Rule: an organization is served from the placement its row names

    @unit
    Scenario: An organization on a placement is served from the placement's database
      Given organizations acme and globex are recorded on placement_free1 and its route is set
      When statements are routed for their projects
      Then both go to the placement's server
      And an organization recorded on no placement goes to the shared server

    @unit
    Scenario: An organization's own route wins over its placement
      Given acme is recorded on placement_free1 and has a route of its own
      When a statement is routed for one of its projects
      Then it goes to its own server

    @unit
    Scenario: An organization on a placement this process cannot reach is refused
      Given acme is recorded on placement_free1 and the route is missing or malformed
      When a statement names one of its projects or the organization itself
      Then it is refused, naming CLICKHOUSE_URL__free1__placement_free1
      And the shared ClickHouse is not used, also where the process has no placement route at all

    @unit
    Scenario: Statements of a placement are counted under the placement
      Given organizations acme and globex are recorded on placement_free1
      When the target of a statement of each is asked for
      Then both answer placement_free1, so one bound covers the server

    @integration
    Scenario: Organizations on a placement share the bound of its server
      Given a placement on a managed server of three nodes that each run 100 statements at once
      And 25 processes, and an organization whose own route names the same server
      When a process sends more statements for both than its share
      Then it sends eight at once, and reads the limit once

    @integration
    Scenario: An organization that arrives on a placement takes the bound of its server
      Given a process that serves an organization from the shared server
      When the organization moves to the placement while the process runs
      Then its statements and those of the placement's other organizations are eight at once together

    @unit
    Scenario: A process without a placement reads the label of a named organization
      Given a deployment with no placement route
      When a statement names an organization that has no route of its own
      Then what the organization was recorded on is looked up, as for a statement of a project
      And an organization recorded on nothing goes to the shared server
      And an organization with a route of its own is served without the lookup

    @unit
    Scenario: A named organization is not served while its label cannot be read
      Given the lookup of what organizations were recorded on fails
      When a statement names an organization without a route of its own
      Then it fails as a statement of one of its projects does
      And the shared ClickHouse is not used

    @unit
    Scenario: A short Postgres outage stops no organization a process knows
      Given a process that has read where an organization on the shared server and one on a placement are
      When Postgres stops answering
      Then the first is served for as long as the process runs
      And the second is served for 5 minutes after Postgres last confirmed its placement
      And an organization the process never read is refused, for its data may be on a placement
      And each is read again once Postgres answers

    @unit
    Scenario: An organization looked up before its row exists is looked up again
      Given a process asked for the record of an organization that is not stored yet
      When the organization is created on a placement
      Then the next statement finds the placement

  Rule: organizations on one placement never see each other's rows

    @integration
    Scenario: Two organizations on one placement each read only their own rows
      Given two organizations on one placement and one on the shared server
      When each writes and reads through the application's client
      Then each reads its own rows only
      And the shared server holds no row of the two, and the placement none of the third

    @integration
    Scenario: A read over projects of two organizations of a placement is refused
      Given two organizations on one placement
      When one read declares a project of each
      Then it is refused before it reaches the server
      And a read over two projects of one organization answers both

    @integration
    Scenario: A write or a delete for one organization of a placement leaves the other alone
      Given two organizations on one placement
      When a write for one carries a row of the other
      Then it is refused
      And deleting the rows of one leaves the rows of the other

  Rule: organizations that sign up on a placement read their traces beside their PostgreSQL rows

    @integration
    Scenario: A sign-up on a placement reads its traces beside its PostgreSQL rows
      Given a placement that the upgrade prepared, with a PostgreSQL login of its own
      And two organizations that signed up on it afterwards
      When the app stores a trace of each and each project joins its traces with its annotations
      Then each trace is on the placement
      And each project reads its own trace and its own annotations

    @integration
    Scenario: Sign-ups on one placement are refused each other's rows
      Given two organizations that signed up on one placement, and a third one elsewhere
      When a project names the other organization's project in a query over traces or annotations
      Then it reads no row
      And a statement of the app that names projects of both is refused
      And the third organization reads no row on the placement

    @integration
    Scenario: An organization that leaves a placement is no longer read there
      Given an organization on a placement with traces and annotations
      When it is served elsewhere
      Then its project reads no annotation and no trace on the placement, though its traces are still stored there
      And the organization that stayed reads its own as before

  Rule: a read over every organization counts each on the server that serves it

    @unit
    Scenario: One answer says which organizations another server serves
      Given organizations on the shared server, on a server of their own and on a placement
      When each server is asked which of them another server serves
      Then each organization belongs to exactly one server
      And one on a placement this process cannot reach belongs to none, the shared one included

    @integration
    Scenario: The gateway counts the organizations of a placement once, on the placement
      Given two organizations on a placement, one that moved there with rows left on the shared server
      And a third organization on the shared server
      When open admissions and PII redaction usage are read over every server
      Then each organization is counted once, from the server that serves it

    @unit
    Scenario: An organization that moves during a read over every server counts once
      Given an organization with a copy on two servers
      When it moves between them while the usage of every server is read
      Then it is counted once, on the server that serves it after the reads

    @unit
    Scenario: A lookup of the serving servers that hangs does not hold a read for ever
      Given the lookup of which server serves an organization does not end
      When the usage of every server is read
      Then the read ends in time and reports its servers as unread

    @unit
    Scenario: A placement is not listed as a tenant to replay
      Given a deployment that routes one organization and one placement
      When the private tenants are listed for a replay
      Then the organization and its projects are listed and the placement is not

  Rule: an organization that cannot be served is reported

    @unit
    Scenario: Every refused statement of an unreachable organization is counted
      Given a recorded organization whose route is missing
      When many of its requests are refused, by project or by organization
      Then the metric private_dataplane_refused_total counts each one by kind and problem
      And it reports 0 before the first refusal, so an alert sees the first one
