package backup

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"sync"
	"time"

	"go.uber.org/zap"

	"github.com/langwatch/langwatch/infra/clickhouse-serverless/internal/chclient"
)

// StandInAfter is how long the preferred runner must be gone before another
// replica starts a backup in its place. backup_log is local to the server that
// took the backup, so a stand-in cannot see the backups of a runner that is
// down: during a restart it would repeat a finished one, or fail for want of
// a full to chain on.
const StandInAfter = 15 * time.Minute

// Sidecar schedules backups in-process on the elected runner.
type Sidecar struct {
	Engine    *Engine
	Mode      SidecarMode
	Preferred int // BACKUP_RUNNER_ORDINAL
	Schedules map[Mode]*Schedule
	Metrics   *Metrics
	Log       *zap.Logger
	Now       func() time.Time
	// Tick is how often the sidecar re-elects and checks its schedules.
	Tick time.Duration
	// RefreshEvery is how often last-success times are re-read from backup_log.
	RefreshEvery time.Duration

	mu          sync.Mutex
	slots       map[Mode]Slot
	running     map[Mode]bool
	lastRefresh time.Time
	wasRunner   *bool
	standInFrom time.Time // when this server was elected in the preferred one's place
	flushed     bool
}

// Run ticks until ctx ends, then waits for its workers to stop waiting.
// Backups in flight carry on on the server; the next start adopts them.
func (s *Sidecar) Run(ctx context.Context) {
	s.slots, s.running = map[Mode]Slot{}, map[Mode]bool{}
	var wg sync.WaitGroup
	defer wg.Wait()
	for {
		s.TickOnce(ctx, &wg)
		select {
		case <-ctx.Done():
			return
		case <-time.After(s.Tick):
		}
	}
}

// TickOnce runs one pass: elect, refresh, then start what is owed.
func (s *Sidecar) TickOnce(ctx context.Context, wg *sync.WaitGroup) {
	if s.slots == nil {
		s.slots, s.running = map[Mode]Slot{}, map[Mode]bool{}
	}
	now := s.Now()
	store := s.Engine.Store

	// Every sidecar flushes once so its server has a backup_log for the
	// runner's cluster-wide lookup, which fails on a replica without one.
	if !s.flushed {
		if err := store.FlushLogs(ctx); err != nil {
			s.Log.Warn("SYSTEM FLUSH LOGS failed, retrying next tick", zap.Error(err))
		} else {
			s.flushed = true
		}
	}

	r, viewErr := store.Replicas(ctx)
	runner := IsRunner(r, s.Preferred, viewErr)
	s.Metrics.SetRunner(runner)
	if s.wasRunner == nil || *s.wasRunner != runner {
		s.Log.Info("backup runner election", zap.Bool("runner", runner), zap.Int("self", r.Self), zap.Ints("reachable", r.Reachable), zap.Int("replicas", r.Total), zap.Error(viewErr))
		s.wasRunner = &runner
	}
	standIn := runner && r.Total > 0 && r.Self != preferredPosition(r, s.Preferred)
	switch {
	case !standIn:
		s.standInFrom = time.Time{}
	case s.standInFrom.IsZero():
		s.standInFrom = now
		s.Log.Info("the preferred backup runner does not answer; standing in for it once it has been gone long enough",
			zap.Int("preferred", preferredPosition(r, s.Preferred)), zap.Duration("after", StandInAfter))
	}

	if s.lastRefresh.IsZero() || now.Sub(s.lastRefresh) >= s.RefreshEvery {
		if s.refresh(ctx, Modes...) {
			s.lastRefresh = now
		}
	}
	for _, mode := range Modes {
		if next, ok := s.Schedules[mode].Next(now); ok {
			s.Metrics.SetNext(mode, next)
		}
	}
	if !runner {
		for _, mode := range Modes {
			s.Metrics.SetOverrunning(mode, false)
		}
		return
	}

	inFlight, err := store.InFlight(ctx)
	if err != nil {
		s.Log.Warn("could not check for backups in flight", zap.Error(err))
	} else {
		s.reportOverrunning(inFlight, now)
	}
	if s.Mode != SidecarRun {
		inFlight = nil // observe mode never adopts
	}
	for _, mode := range Modes {
		s.mu.Lock()
		busy := s.running[mode]
		slot := s.slots[mode]
		s.mu.Unlock()
		if busy {
			continue
		}
		if b, ok := s.adoptable(mode, inFlight); ok {
			s.start(ctx, wg, mode, time.Time{}, func(ctx context.Context) Result {
				return s.Engine.Await(ctx, mode, b)
			})
			continue
		}
		if standIn && now.Sub(s.standInFrom) < StandInAfter {
			continue // a restart: the preferred runner catches up when it is back
		}
		fire, due := Due(s.Schedules[mode], now, s.Metrics.LastSuccess(mode), slot)
		if !due {
			continue
		}
		// Re-read before acting: a CronJob or another runner may have
		// finished this slot since the last refresh. A due run that cannot
		// read the history fails, so the failing alert sees it.
		if !s.refresh(ctx, mode) {
			s.Metrics.Finish(Result{Mode: mode, Outcome: Failed, Err: errors.New("could not read the backup history")}, now)
			continue
		}
		if _, due = Due(s.Schedules[mode], now, s.Metrics.LastSuccess(mode), slot); !due {
			continue
		}
		s.start(ctx, wg, mode, fire, func(ctx context.Context) Result {
			return s.Engine.Run(ctx, mode, RunOptions{Adopt: true, DryRun: s.Mode == SidecarObserve})
		})
	}
}

// adoptable finds a same-mode backup in flight to wait for, after a restart.
// system.backups is cleared by a server restart, so any entry is live.
func (s *Sidecar) adoptable(mode Mode, inFlight []Backup) (Backup, bool) {
	for _, b := range inFlight {
		if b.Mode == mode {
			return b, true
		}
	}
	return Backup{}, false
}

// reportOverrunning flags each mode with a backup in flight for longer than
// STALE_BACKUP_HOURS, for the overrunning alert.
func (s *Sidecar) reportOverrunning(inFlight []Backup, now time.Time) {
	limit := time.Duration(s.Engine.Policy.StaleHours) * time.Hour
	for _, mode := range Modes {
		var oldest *Backup
		for i := range inFlight {
			b := &inFlight[i]
			if b.Mode == mode && now.Sub(b.Start) > limit && (oldest == nil || b.Start.Before(oldest.Start)) {
				oldest = b
			}
		}
		if s.Metrics.SetOverrunning(mode, oldest != nil) {
			s.Log.Warn("backup running longer than STALE_BACKUP_HOURS", zap.String("mode", string(mode)),
				zap.String("backup", oldest.Path), zap.String("host", oldest.Host), zap.Time("started", oldest.Start),
				zap.Int("stale_hours", s.Engine.Policy.StaleHours))
		}
	}
}

// refresh raises the last-success times from backup_log.
func (s *Sidecar) refresh(ctx context.Context, modes ...Mode) bool {
	for _, mode := range modes {
		_, last, err := s.Engine.Store.Summary(ctx, mode)
		if err != nil {
			s.Log.Warn("could not read backup history", zap.String("mode", string(mode)), zap.Error(err))
			return false
		}
		if !last.IsZero() {
			s.Metrics.ObserveSuccess(mode, last)
		}
	}
	return true
}

// start runs fn for mode in the background; fire is the slot it serves.
func (s *Sidecar) start(ctx context.Context, wg *sync.WaitGroup, mode Mode, fire time.Time, fn func(context.Context) Result) {
	now := s.Now()
	s.mu.Lock()
	s.running[mode] = true
	if !fire.IsZero() {
		s.slots[mode] = s.slots[mode].Record(fire, now, false)
	}
	s.mu.Unlock()
	s.Metrics.Begin(mode, now)
	wg.Add(1)
	go func() {
		defer wg.Done()
		var res Result
		// A backup bug must never take the sidecar, and so the pod, down.
		defer func() {
			if p := recover(); p != nil {
				res = Result{Mode: mode, Outcome: Failed, Err: fmt.Errorf("panic: %v", p)}
			}
			s.finish(mode, fire, res)
		}()
		res = fn(ctx)
	}()
}

func (s *Sidecar) finish(mode Mode, fire time.Time, res Result) {
	res.Mode = mode
	now := s.Now()
	s.Metrics.Finish(res, now)
	s.mu.Lock()
	s.running[mode] = false
	if slot := s.slots[mode]; !fire.IsZero() && slot.Fire.Equal(fire) {
		slot.LastFailed = res.Outcome == Failed
		s.slots[mode] = slot
	}
	s.mu.Unlock()
	fields := []zap.Field{zap.String("mode", string(mode)), zap.String("outcome", string(res.Outcome)), zap.String("backup", res.Backup.Path), zap.Duration("duration", res.Duration())}
	switch res.Outcome {
	case Failed:
		s.Log.Error("backup failed", append(fields, zap.Error(res.Err))...)
	case Succeeded:
		s.Log.Info("backup completed", append(fields, zap.Uint64("size_bytes", res.Backup.Bytes))...)
	}
}

// Await waits for a backup already in flight, as a run of mode.
func (e *Engine) Await(ctx context.Context, mode Mode, b Backup) Result {
	e.Log.Info("adopting a backup already in flight", zap.String("mode", string(mode)), zap.String("backup", b.Path), zap.String("host", b.Host))
	res := Result{Mode: mode, Started: e.Now(), Decision: Decision{Action: Adopt, Mode: mode, Adopt: &b}}
	return e.wait(ctx, res, b.ID)
}

// RunSidecar wires the backup sidecar from cfg and runs it until ctx ends.
// A bad configuration is logged and reported on /metrics, never fatal:
// the sidecar shares the pod with ClickHouse.
func RunSidecar(ctx context.Context, cfg Config, cfgErr error, log *zap.Logger) {
	log = log.With(zap.String("component", "backup"))
	metrics := NewMetrics(cfg.Sidecar, time.Now())
	go serveMetrics(ctx, cfg.MetricsListen, metrics, log)

	schedules := map[Mode]*Schedule{}
	creds, err := cfg.Credentials(false)
	cfgErr = errors.Join(cfgErr, err)
	if cfgErr == nil {
		for mode, expr := range map[Mode]string{Full: cfg.FullSchedule, Incremental: cfg.IncrementalSchedule} {
			s, err := ParseSchedule(expr)
			cfgErr = errors.Join(cfgErr, err)
			schedules[mode] = s
		}
	}
	if cfgErr != nil {
		metrics.SetConfigError(cfgErr)
		log.Error("backup sidecar configuration invalid; no backups will run", zap.Error(cfgErr))
		<-ctx.Done()
		return
	}

	client := &chclient.Client{BaseURL: cfg.BaseURL(), Creds: creds}
	engine := &Engine{
		Store:        &SQLStore{Client: client, Database: cfg.Database, Tables: Tables{Cluster: cfg.Cluster}},
		Policy:       cfg.Policy(),
		MaxBandwidth: cfg.MaxBandwidth,
		Log:          log,
		Now:          time.Now,
		KeepWaiting:  true,
	}
	log.Info("backup sidecar started", zap.String("state", string(cfg.Sidecar)), zap.String("database", cfg.Database),
		zap.String("full_schedule", cfg.FullSchedule), zap.String("incremental_schedule", cfg.IncrementalSchedule),
		zap.String("cluster", cfg.Cluster), zap.Int("runner_ordinal", cfg.RunnerOrdinal), zap.String("metrics", cfg.MetricsListen))
	(&Sidecar{
		Engine:       engine,
		Mode:         cfg.Sidecar,
		Preferred:    cfg.RunnerOrdinal,
		Schedules:    schedules,
		Metrics:      metrics,
		Log:          log,
		Now:          time.Now,
		Tick:         15 * time.Second,
		RefreshEvery: 5 * time.Minute,
	}).Run(ctx)
}

// serveMetrics keeps retrying a listen that fails rather than exiting.
func serveMetrics(ctx context.Context, listen string, m *Metrics, log *zap.Logger) {
	server := &http.Server{Addr: listen, Handler: m.Handler(), ReadHeaderTimeout: 5 * time.Second, WriteTimeout: 10 * time.Second}
	go func() {
		<-ctx.Done()
		shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = server.Shutdown(shutdown)
	}()
	for ctx.Err() == nil {
		if err := server.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Error("backup metrics listener failed, retrying", zap.String("listen", listen), zap.Error(err))
		}
		select {
		case <-ctx.Done():
		case <-time.After(30 * time.Second):
		}
	}
}
