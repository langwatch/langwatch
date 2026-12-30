Feature: A copy of each session's declarations for LangWatchQL to join

  LangWatchQL's coding_session_events joins every session's attribute
  declarations and prompts. Read from coding_agent_session_events, that join
  visits every weekly partition a session's events are in. coding-agent keeps
  a copy of just those rows in coding_agent_session_declarations, which has no
  partitions and is sorted by session, so the join reads only the sessions it
  needs. A materialised view copies each new row; a background step copies the
  rows written before the view, then marks each ClickHouse server filled. Until
  a server is marked, LangWatchQL keeps reading the session events there.

  Rule: The copy holds every prompt and declaration, old and new

    @integration
    Scenario: The declarations copy takes every new prompt and declaration from the session events
      Given the migrated ClickHouse
      When session events of kind user_prompt, attributes_declared, prompt_attributes_declared and api_request are written
      Then the declarations copy holds the first three, each with its trace, attributes, version and retention
      And not the api_request

    @unit @integration
    Scenario: The fill copies older sessions' declarations and marks the target filled
      Given session events written before the copy's view
      When the coding-agent:fill-session-declarations step runs
      Then the copy holds their prompts and declarations, partition by partition, newest first
      And the ClickHouse target carries the filled mark, which belongs to no tenant

    @unit
    Scenario: A partition too large to copy at once is copied in halves
      Given a partition whose copy fails for memory or time
      When the fill copies it
      Then it copies the partition again in twice as many hash slices of its sessions, until each slice fits
      And a failure of any other kind is retried with a back-off, then fails the target

    @integration
    Scenario: The hash slices of a partition together copy it whole, each row once
      Given an emptied declarations copy
      When each partition is copied in two hash slices, one after the other
      Then the copy holds every prompt and declaration of the partition exactly once

    @unit
    Scenario: A resumed fill skips the partitions it already copied
      Given a fill that saved its progress part-way through a target
      When the step runs again
      Then it copies only the partitions it had not copied, then marks the target
      And a target already marked is not copied again

    @unit
    Scenario: A target that fails is retried on the next run without holding back the others
      Given two ClickHouse targets, the first of which fails
      When the fill runs
      Then the second is copied and marked
      And the step fails, naming the first, so the runner retries it

    @unit
    Scenario: A dry run copies nothing and counts the partitions left
      When the step runs as a dry run
      Then nothing is copied or marked
      And it reports how many partitions are left to copy

  Rule: Erasing a trace erases its declarations too

    @integration
    Scenario: A trace's erasure deletes its rows from the declarations copy
      Given a trace's prompt in the session events and in the declarations copy
      When the trace is erased
      Then neither table holds it, and other traces' rows stay

    @unit @integration
    Scenario: A trace erased while the fill copies is gone from the copy once it is marked
      Given a fill that copied a trace's declaration
      And the trace was erased before the fill marked the target
      When the fill finishes the target
      Then it deletes every trace deleted forever from the copy, then marks the target filled
      And the copy no longer holds the erased trace, while other traces' rows stay

    @unit
    Scenario: The erase sweep deletes by named trace ids, so a replicated copy accepts it
      Given traces deleted forever in two tenants, more than one batch of them in one tenant
      When the fill erases them from the copy
      Then each delete names one tenant and a batch of its trace ids, with no subquery
      And the batches together cover exactly the deleted traces the copy holds
      And with no deleted traces, no delete is sent
