# Putting a table's delete rule back after a retention repair

`stored-retention-repair` refuses to write while a table has a delete rule, so an operator takes the
rule off first (`ALTER TABLE t REMOVE TTL`) and puts it back when the repair is done.

**A plain `MODIFY TTL` deletes the repaired rows.** Each part stores the end date of its rows. While
a table has no rule, an update of `_retention_days` leaves that date as it was. When the rule is back
and the old date has passed, ClickHouse empties the part without reading the new days.
`materialize_ttl_after_modify = 0` does not prevent it, and neither does the default.

## Before the rule is taken off

Save each table's own rule. It is the text after `TTL` in this answer:

```sql
SELECT name, engine_full FROM system.tables WHERE database = currentDatabase() FORMAT TSVRaw;
```

## The order

One table at a time. `<rule>` is the `if(...)` with `_retention_days` in the table's saved text, and
`<condition>` its first argument, such as `_retention_days > 0`. The id indexes have another
condition: use each table's own.

1. **Read the overdue rows first**, and settle that these may go:

   ```sql
   SELECT countIf((<condition>) AND <rule> <= now()), count() FROM t;
   ```

   A server restart loses the pause of the next step, and the deletes then start by themselves.

2. Pause deletes, on every replica: `SYSTEM STOP TTL MERGES t`.
3. `ALTER TABLE t MODIFY SETTING materialize_ttl_recalculate_only = 1`, and check that every replica
   shows it in `engine_full`. Without it, step 5 deletes rows even while deletes are paused.
4. Put the rule back with the table's own condition added:

   ```sql
   ALTER TABLE t MODIFY TTL <rule> DELETE WHERE <condition> SETTINGS materialize_ttl_after_modify = 0;
   ```

   If the saved text also moves parts to another volume, keep that clause beside it.

5. `ALTER TABLE t MATERIALIZE TTL`, and wait until `system.mutations` shows it done on every replica.
   It gives each part its end date from its rows, and removes none.
6. Check on every replica that no part's end date is earlier than its rows'. This must answer 0:

   ```sql
   SELECT count() FROM (
     SELECT _part AS part, toDateTime(max(<rule>)) AS latest
     FROM t WHERE <condition> GROUP BY part
   ) AS r
   INNER JOIN (
     SELECT name, arrayMax(arrayPushBack(`rows_where_ttl_info.max`, toDateTime(0))) AS stored
     FROM system.parts WHERE active AND database = currentDatabase() AND table = 't'
   ) AS p ON p.name = r.part
   WHERE p.stored < r.latest;
   ```

7. `ALTER TABLE t RESET SETTING materialize_ttl_recalculate_only`.
8. Check that no server restarted since step 2, then let deletes run again, on every replica:
   `SYSTEM START TTL MERGES t`.

If a step fails, leave deletes paused, cancel an open `MATERIALIZE TTL` with `KILL MUTATION`, take the
rule off again and start over.

## After it

Do not switch on cold storage, and do not change a table's hot days, for a table that got its rule
back this way. Until a release keeps a table's stored delete rule, either one writes the whole TTL
again without the `DELETE WHERE` (`planTieredTTL` in
`packages/clickhouse-migrations/src/ttl.reconciler.ts`).

## What is tested

`stored-retention-rule-back.integration.test.ts` runs this order on one server, beside a table that
gets its rule back with a plain `MODIFY TTL` and loses its rows. The order on several replicas is
tested separately, not in this repository.
