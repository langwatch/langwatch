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

// waitForLeftEntry gives the steps that wait for old writers their full wait when a stopped process left its roster
// entry behind (killed, or its drain outran its budget): head may not run them before that entry is stale. It answers
// the reason it waited, or "" when no such entry holds them and the settle bound stands.
func (cell *run) waitForLeftEntry(ctx context.Context, settled func() bool) (string, error) {
	out, err := psql(ctx, cell.stores.psqlURL(), fmt.Sprintf(youngestSilentEntrySQL, int(rosterSilent.Seconds())))
	if err != nil {
		return "", err
	}
	seconds, err := strconv.ParseInt(strings.TrimSpace(out), 10, 64)
	if err != nil {
		return "", fmt.Errorf("the youngest silent roster entry: %w", err)
	}
	left := leftEntryWait(seconds)
	if left == 0 {
		return "", nil
	}
	reason := fmt.Sprintf("a stopped process left its roster entry, last written %d s earlier, so steps that wait for old writers could start %s later",
		seconds, left)
	return reason, waitFor(ctx, left+cell.options.SettleWithin, settled)
}

// leftEntryWait is how long an entry last written that many seconds ago still counts as a live writer; none is -1.
func leftEntryWait(silentSeconds int64) time.Duration {
	if silentSeconds < 0 {
		return 0
	}
	return max(0, rosterStaleAfter-time.Duration(silentSeconds)*time.Second)
}
