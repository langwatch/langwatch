# Move organizations to a ClickHouse placement

A placement is one database on a managed ClickHouse server that many organizations share. `pnpm task clickhouse-move-group` moves organizations there from the shared server in groups, while the app runs. [ADR-294](../adr/294-organizations-move-to-a-placement-in-groups.md) explains how.

Every command needs the variables of the app, `CLICKHOUSE_URL__<name>__placement_<name>` included.

## Before the first group

1. Run `pnpm task clickhouse-move-group --placement placement_<name> --prepare`.
2. Fill both lists with `pnpm task clickhouse-placement-list`.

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

The check looks at the group that moved last. Name others with `--orgs <id,id>`. After a way back, add `--to=shared`.

- `No row is on the server they left that the new one lacks`: the group is done.
- `rows_missing_on_the_new_server`: a process wrote to the server that was left after the move had ended. The message has each table and its number of rows. Find the process that wrote them and restart it. Then run the move again with `--orgs` and the same organizations: it brings the rows over.

Tables that only hold sums are not in the check, because their rows have no key to compare by.

## Move back

Wait 15 minutes after a switch. Then run the move with `--to=shared`. Only what changed since the switch is copied.

## A move that stopped

Run it again: it goes on with the copy it has. To open the writes and leave the organizations where they are, run it with `--undo`.
