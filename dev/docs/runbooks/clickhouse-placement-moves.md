# Move organizations to a ClickHouse placement

A placement is one database on a managed ClickHouse server that many organizations share. `pnpm task clickhouse-move-group` moves organizations there from the shared server in groups, while the app runs. [ADR-294](../adr/294-organizations-move-to-a-placement-in-groups.md) explains how.

Every command needs the variables of the app, `CLICKHOUSE_URL__<name>__placement_<name>` included. It also needs two that the app does not have:

- `CLICKHOUSE_COPY_TARGET_ADDRESS`: the managed server's native TLS address, as `host:port`. A way back needs it too.
- `CLICKHOUSE_ADMIN_URL__<name>__placement_<name>`: the same database with a user that may create users and databases.

## Before the first group

1. Run `pnpm task clickhouse-move-group --placement placement_<name> --prepare`.
2. Fill both lists: the organizations that may move, and those that stay. Each file has one organization id per line.

   ```bash
   pnpm task clickhouse-placement-list --list approved --file <path> --reason "<why>" --dry-run=false
   pnpm task clickhouse-placement-list --list held --file <path> --reason "<why>" --dry-run=false
   ```

   Without `--dry-run=false` the task prints the numbers and writes nothing.

## Before each group

1. Plan the group. This writes nothing:

   ```bash
   pnpm task clickhouse-move-group --placement placement_<name>
   ```

2. The plan prints `Processes on the serving list: api 4, worker 6`. Count the pods that run for each role.
3. Compare the numbers. Go on only when they are equal.

The move waits for every process on that list, and stops with the name of one that does not follow. It cannot wait for one that is not on the list. A process that lacks the placement's variable and was cut off from Postgres for more than 20 minutes is such a process. It would go on reading and writing on the shared server. If more pods run than the list has, find the pod that is not on it and restart it.

## Move the group

Run the same command with `--dry-run=false`. Do not deploy while it runs.

During the move it prints `Processes that follow the move: api 4, worker 6`. These are the processes that said that they follow it.

## After each group

1. Wait 30 minutes.
2. Check the group. This reads both servers and writes nothing:

   ```bash
   pnpm task clickhouse-move-group --placement placement_<name> --check
   ```

The check looks at every organization that switched in the last run, also when its group was split or when the run had several groups. The run prints this command with their names at its end. Name others with `--orgs <id,id>`. It finds by itself which way they moved. After a way back it looks for new rows on the placement.

- `No row is on the server they left that the new one lacks`: the group is done.
- `The check is not complete`: a delete changed the tables it names on the server that was left, or that server no longer knows its deletes. Compare those tables by hand.
- `rows_missing_on_the_new_server`: a process wrote to the server that was left after the move had ended. The message has each table and its number of rows. Find the process that wrote them and restart it. Then run the move again the same way (`--to=shared` for a way back) with `--orgs` and the same organizations: it brings the rows over. Without `--orgs` it would move the next group. A row that the app deleted while the check ran can be counted too: a second check does not find it.

Tables that only hold sums are not in the check, because their rows have no key to compare by.

## Move back

Wait 15 minutes after a switch. Then run the move with `--to=shared`. Only what changed since the switch is copied. The checks before and after a group are the same.

The placement takes the writes of the others again right after the switch. So a way back waits up to 20 minutes for a process that was not heard of, as a way out does.

## A move that stopped

Run it again: it goes on with the copy it has. When a group is split after a failure, the copy of the whole serves the first part, and each later part is copied in full.

An organization that fails again and again stays on the shared server. The task names it and goes on with the next group. Put it on the list of those that stay until the reason is known.

When a group switched and ended with rows missing, the run begins no other group. Do what is said above for `rows_missing_on_the_new_server` first.

To open the writes and leave the organizations where they are, run it with `--undo`. Writes that wait for a move open by themselves after 15 seconds at most, also when nothing runs the task any more.

- **A move to the placement:** `--undo` works while the placement is down. It opens the shared server first, by the record in PostgreSQL. It then says that the placement may keep leftovers. Run it again once the placement answers.
- **A move back:** the placement has to answer, because the move took the write rights of its app user. `--undo` fails with `placement_still_closed` until then. The other organizations of the placement write with a role of the move meanwhile. Run `--undo` again once the placement answers.
