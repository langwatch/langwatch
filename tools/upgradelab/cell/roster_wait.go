package cell

import (
	"context"
	"fmt"
	"strconv"
	"strings"
	"time"
)

// Head's own roster timings (packages/upgrade/src/gate/serving-roster-timing.ts): a process rewrites its entry every
// 15 s, and an entry counts as a live writer until it is rosterStaleAfter old.
const (
	rosterStaleAfter = 10 * time.Minute
	rosterSilent     = time.Minute
)

const youngestSilentEntrySQL = `SELECT coalesce(min(extract(epoch FROM (now() AT TIME ZONE 'UTC') - heartbeat_at))::bigint, -1) FROM mydb_upgrade_ledger._langwatch_serving_roster WHERE heartbeat_at < (now() AT TIME ZONE 'UTC') - interval '%d seconds'`

// youngestSilentEntryAge reads the age in seconds of the most recent silent roster entry; -1 means none.
func (cell *run) youngestSilentEntryAge(ctx context.Context) (int64, error) {
	out, err := psql(ctx, cell.stores.psqlURL(), fmt.Sprintf(youngestSilentEntrySQL, int(rosterSilent.Seconds())))
	if err != nil {
		return 0, err
	}
	seconds, err := strconv.ParseInt(strings.TrimSpace(out), 10, 64)
	if err != nil {
		return 0, fmt.Errorf("the youngest silent roster entry: %w", err)
	}
	return seconds, nil
}

// waitForSettlement gives steps waiting for old writers their full wait when a killed or drained
// process has left a roster entry that still counts as live.
func (cell *run) waitForSettlement(
	ctx context.Context,
	settled func() bool,
	entryAge func(context.Context) (int64, error),
	wait func(context.Context, time.Duration, func() bool) error,
) error {
	err := wait(ctx, cell.options.SettleWithin, settled)
	if err == nil || ctx.Err() != nil {
		return err
	}

	seconds, ageErr := entryAge(ctx)
	if ageErr != nil {
		cell.report.Notes = append(cell.report.Notes, "settle: "+ageErr.Error())
		return err
	}
	left := leftEntryWait(seconds)
	if left == 0 {
		return err
	}

	reason := fmt.Sprintf("a roster entry was last written %d s earlier and still counts as a live process, so steps that wait for old writers could start %s later",
		seconds, left)
	err = wait(ctx, left+cell.options.SettleWithin, settled)
	cell.report.Notes = append(cell.report.Notes, "settle: "+reason)
	return err
}

// leftEntryWait is how long an entry last written that many seconds ago still counts as a live writer; none is -1.
func leftEntryWait(silentSeconds int64) time.Duration {
	if silentSeconds < 0 {
		return 0
	}
	return max(0, rosterStaleAfter-time.Duration(silentSeconds)*time.Second)
}
