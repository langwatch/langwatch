# ADR-294: Organizations move to a placement in groups

**Date:** 2026-12-28

**Status:** Proposed

> One line: `clickhouse-move-group` moves up to 500 organizations at a time between the shared ClickHouse server and a placement, with one record that names them, while every organization keeps working.

## Context

- A placement is one database on a managed server that many organizations share ([ADR-293](./293-many-organizations-share-one-placement-on-a-managed-server.md)). New organizations can start there. The existing ones are on the shared server.
- `clickhouse-move-organization` moves one organization to a server of its own while it writes: a copy, deltas, a hold of 15 seconds at most, a comparison of both servers and one switch. Thousands of organizations, one after the other, would take weeks.
- On the way back from a managed server that move takes the write rights away from the app's one user there. On a placement the other organizations write with the same user.
- Some organizations have to stay: those with a plan, a licence or a server of their own, and those that an operator is not sure of.

## Decision

1. **A group is one move.** The driver, the copy, the comparison and the times are those of a single organization's move. It gets the members and all of their projects as its tenants. The full comparison of every row stays.
2. **One record names the members.** The move's row in Postgres has the placement's id and a `members` list, so each process learns who moves, how they write and when they are held in one read. Processes read the record of every placement they have a route to.
3. **A group switches as a whole.** One transaction sets the label of every member. It changes nothing when one of them is no longer where the copy began, or may no longer move.
4. **An organization moves only once it is approved, and never while it is held.** `ClickHousePlacementDecision` in Postgres has a row for each of the two. One that is on neither list was not looked at yet, so it stays. Held wins over approved. The task does not start while no organization is held, refuses an organization by name with its reason, and the switch checks both lists again. A subscription that is not cancelled, a licence, a storage or a server of its own keep an approved organization out too. The task reads the next group right before it moves it. `clickhouse-placement-list` fills a list from a private file and prints numbers only. The way back asks for no approval.
5. **One organization that fails stops only itself.** A group that fails is tried again in halves, down to the one organization that fails. That one stays on the shared server, takes writes there, and the task names it at its end. The task stops after `--most-failures` of them. It also stops before the next group when one switched and ended with rows missing: a process may still write to the server that was left. One that an earlier run copied and that fails again takes the place of no other group.
6. **Nothing is deleted on the server a group leaves.** The rows there are what the way back starts from: only what changed since the switch is copied. A delete on the server in use is told from a missing row by the time of the switch, so each organization is handled by its own. What an operator names again is taken apart by switch, and the driver refuses organizations that switched at different times.
7. **Others keep writing while a group leaves a placement.** Members name a role that the hold takes away. Every other organization on the placement names a second role that stays, until the server takes writes without a role again. That is right after the switch. So the way back waits as long as the way out does for a process that was not heard of: 20 minutes, unless `--gone-after-minutes` says otherwise. A server with one organization stays closed after its move, and there 60 seconds are enough.
8. **A label is read again at each step.** A process remembers where an organization is. It forgets that whenever the record of a placement changes, before a write that waited runs.
9. **A process that cannot read the record holds writes and refuses reads after 5 minutes.** It cannot know which organizations were added to a group since. This holds for organizations without a server of their own, on processes with a route to a placement. A write to the wrong server would be worse than one that waits, and a read there would show old rows. A write that names a role of a managed server, as those of the others do while a group moves back, still goes through: the server itself refuses it once the role is taken away. The process logs one error that says why writes wait, and a line when they go on. A queued job goes back to the queue for as long as it takes, without using an attempt.

   **Every process must follow before a group switches.** The preparation and the switch both ask the list of serving processes. One that is alive and did not report the move stops it, also when it runs the same image as others: its environment can lack the placement's route. One that began during the hold is waited for, and the hold is repeated. One that starts later without the route reads the label, finds no route and refuses the organization. Tasks are not on that list, so "no label" is read from Postgres again after 5 minutes everywhere. That is shorter than the 11 minutes in which the driver looks for late rows. No statement waits for this read: it goes by what the process knew, and the next ones by the answer.

   **Two cases are left open.** When a task without the route did not use an organization for more than 5 minutes, what it sends until Postgres answered goes by what it knew. That is a few milliseconds as a rule, and such a statement can reach the server that was left. `--check` finds a row that it stored there. And a process that lacks the placement's route, was cut off from Postgres for more than 20 minutes before the move, and still runs, keeps "no label" until Postgres answers it. It is no longer on the list, so the move does not wait for it. An end to "no label" without Postgres would stop every installation in a long outage of Postgres. So an operator compares the list with the pods that run before each group, and checks the server that was left again after it. The [runbook](../runbooks/clickhouse-placement-moves.md) has both steps.

10. **A read over every server runs between two moves.** Such a read asks each server on its own, so a switch between two of them could lose the rows of a group or keep old ones. It compares the records before and after, and runs again when they changed. It waits while a move is prepared, and says that it is not complete after 5 minutes. The settlement sweep then leaves open admissions to the next sweep.

11. **A placement is prepared before anyone starts there.** An older installation can have a table in another shape than the migrations make it now, with other partitions for example. A move finds rows by partition, so both servers need the same shape. Only an empty table can be made again. `clickhouse-move-group --prepare` does that for every table that differs and records it in `ClickHouseServerMove.preparedAt`. Without that record no sign-up starts on the placement, also with the switch on, and a warning names the task. A group's move checks the shapes again. A table that differs and holds rows stops both, and the message names it.
12. **A move ends with a second comparison of both servers.** The hold proves that they were equal at the switch. After it the driver still brings over late rows and repeats deletes, so it could take a row away again. Its last step counts what the server it left has and the new one lacks. Rows that the app deleted on the new server since the switch are named apart. Anything else fails the task with each table and its number of rows. A run with `--orgs` and the same organizations brings them over: without names, the command moves the next group. `--check` makes this comparison later and writes nothing. Without names it takes every organization that switched in the last run, which each switch records. Tables that only hold sums have no key to compare rows by: the hold compares them in full and nothing after it deletes from them.

## Alternatives

- **Only a list of those that stay.** An organization that signed up after the list was made, or that was left out of it by mistake, would move without anyone having decided it.
- **One record for each member.** A process would read hundreds of rows each second, and could see half of a group held.
- **A copy per organization, and one switch for many.** The copies would have to be kept in step with each other. One copy of a tenant list is what the driver has already.
- **A script beside the task that calls the move for each organization.** The checks of the list, the failures and the way back would live where no test runs them.

## Consequences

- The order is: every process on this release, the upgrade, `--prepare`, and then the switch for sign-ups or the first group. After a placement's database was made again, `--prepare` runs again.
- Before the first group of a real installation moves, one rehearsal of all of it has to pass: the undo of a move that was killed, the upgrade with organizations on the placement, and the way back.
- Every process must run this release, with the placement's variables, before the first group moves. The driver sees one that does not follow and switches nothing.
- With Postgres away for more than 5 minutes, a process with a route to a placement holds the writes of every organization without a server of its own. An API request then waits 18 seconds and answers 503. A worker's job stays in the queue and runs by itself once Postgres answers. An outage of less than 5 minutes changes nothing, and neither does a longer one for a process without such a route.
- An organization that stays after its rows were copied leaves that copy on the placement. No read counts it, because each asks which server serves the organization. The next move of that organization builds on it, and the placement's retention deletes it with the other rows. Purging it is a separate step.
- A copy takes rows with it that expired and that the shared server has not deleted yet. The placement deletes them by the same rule.
- The switch writes no LangWatchQL project keys. The placement has to read them from Postgres (`LWQL_PRIVATE_KEY_MAP` at `postgres`, its default).

## References

- [`specs/private-dataplane/clickhouse-placement-moves.feature`](../../../specs/private-dataplane/clickhouse-placement-moves.feature)
- [`specs/private-dataplane/clickhouse-live-switch.feature`](../../../specs/private-dataplane/clickhouse-live-switch.feature)
