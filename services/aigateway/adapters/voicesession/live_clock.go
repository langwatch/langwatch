package voicesession

import (
	"time"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// liveClock is the gateway's own measure of an OpenAI Live session on Azure. It
// stands in when Azure's seconds stop coming, and for the time since its last
// statement when the socket drops.
type liveClock struct {
	startedAt  time.Time
	lastStated time.Time
	// endedAt is when Azure closed the session or its socket ended.
	endedAt time.Time
	closed  bool
}

func (c *liveClock) note(event Event, now time.Time) {
	if event.Started && c.startedAt.IsZero() {
		c.startedAt, c.lastStated = now, now
	}
	if event.HasSeconds {
		c.lastStated = now
	}
	if event.Closed {
		c.end(now)
	}
	c.closed = c.closed || (event.Closed && event.HasSeconds)
}

// end stops the clock. The first end counts.
func (c *liveClock) end(at time.Time) {
	if c.endedAt.IsZero() {
		c.endedAt = at
	}
}

// seconds is how long the session has run, up to its end.
func (c *liveClock) seconds(now time.Time) float64 {
	if !c.endedAt.IsZero() {
		now = c.endedAt
	}
	return now.Sub(c.startedAt).Seconds()
}

// liveClockRuns reports whether the clock may stand in for the vendor's seconds: Azure
// started the session and has not stated its final duration.
func (s *session) liveClockRuns() bool {
	return s.Credential.ProviderID == domain.ProviderAzure && !s.clock.startedAt.IsZero() && !s.clock.closed
}

// checkLiveClock bills the gateway's own clock while Azure states no seconds,
// so the key's budget still ends the session.
func (s *session) checkLiveClock(now time.Time) {
	if s.liveClockRuns() && now.Sub(s.clock.lastStated) >= s.manager.timing.LiveSilence {
		s.meter.Estimate(s.clock.seconds(now))
	}
}

// settleLiveClock completes the bill of a session on Azure whose socket ended
// before Azure stated the final duration.
func (s *session) settleLiveClock(now time.Time) {
	if s.liveClockRuns() {
		s.meter.Estimate(s.clock.seconds(now))
	}
}
