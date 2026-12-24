package packagesuites

// JobsFor is every script the gate runs, unit by unit; an excluded package has none.
func JobsFor(units []*Unit, excluded map[string]string) []*Job {
	var jobs []*Job
	for _, unit := range units {
		if _, skip := excluded[unit.Pkg.Name]; skip {
			continue
		}
		for _, script := range unit.Scripts {
			jobs = append(jobs, &Job{Unit: unit, Script: script})
		}
	}
	return jobs
}

// Limits is how many jobs run at once, and which ones run alone.
type Limits struct {
	Concurrency int
	IsHeavy     func(*Job) bool
}

type settled struct {
	job    *Job
	status int
}

// pool runs jobs: a package one script at a time, integration and browser jobs one at a time
// between them, and a heavy job alone.
type pool struct {
	queue    []*Job
	busy     map[string]bool
	keys     map[*Job][]string
	running  int
	isHeavy  func(*Job) bool
	statuses map[*Job]int
	done     chan settled
}

// RunJobs runs every job, at most concurrency at once, in order where it can. Every job runs
// even after one fails; a run that panics counts as exit code 1.
func RunJobs(jobs []*Job, limits Limits, run func(*Job) int) map[*Job]int {
	concurrency, isHeavy := limits.Concurrency, limits.IsHeavy
	if isHeavy == nil {
		isHeavy = func(*Job) bool { return false }
	}
	p := &pool{
		queue: append([]*Job{}, jobs...), busy: map[string]bool{}, keys: map[*Job][]string{},
		isHeavy: isHeavy, statuses: map[*Job]int{}, done: make(chan settled, len(jobs)),
	}
	for len(p.queue) > 0 || p.running > 0 {
		p.startReady(concurrency, run)
		if p.running == 0 {
			break
		}
		p.settle(<-p.done)
		p.drain()
	}
	return p.statuses
}

// drain settles every other job that has already ended before the next start.
func (p *pool) drain() {
	for {
		select {
		case result := <-p.done:
			p.settle(result)
		default:
			return
		}
	}
}

func (p *pool) settle(result settled) {
	p.statuses[result.job] = result.status
	for _, key := range p.keys[result.job] {
		delete(p.busy, key)
	}
	delete(p.keys, result.job)
	p.running--
}

func (p *pool) startReady(concurrency int, run func(*Job) int) {
	for p.running < concurrency {
		index := p.firstStartable()
		if index == -1 {
			return
		}
		job := p.queue[index]
		p.queue = append(p.queue[:index:index], p.queue[index+1:]...)
		p.start(job, run)
	}
}

func (p *pool) start(job *Job, run func(*Job) int) {
	keys := p.keysOf(job)
	for _, key := range keys {
		p.busy[key] = true
	}
	p.keys[job] = keys
	p.running++
	go func() {
		status := 1
		defer func() {
			_ = recover()
			p.done <- settled{job: job, status: status}
		}()
		status = run(job)
	}()
}

func (p *pool) firstStartable() int {
	for i, job := range p.queue {
		if p.canStart(job) {
			return i
		}
	}
	return -1
}

// keysOf is the shard-wide keys a job holds while it runs: its package, `serial` for lane jobs
// (an integration and a browser run must never overlap, tasks#1178), and `heavy`.
func (p *pool) keysOf(job *Job) []string {
	keys := []string{"package:" + job.Pkg().Name}
	if LaneOf(job.Script) != laneShared {
		keys = append(keys, "serial")
	}
	if p.isHeavy(job) {
		keys = append(keys, "heavy")
	}
	return keys
}

// isEarliest is true for a package's earliest queued script, so its lanes keep their order.
func (p *pool) isEarliest(job *Job) bool {
	for _, queued := range p.queue {
		if queued.Pkg().Name == job.Pkg().Name {
			return queued == job
		}
	}
	return false
}

// canStart: a heavy job waits for the shard to drain; while one runs or waits as its package's
// next script, nothing light starts.
func (p *pool) canStart(job *Job) bool {
	if !p.isEarliest(job) {
		return false
	}
	if p.isHeavy(job) {
		return p.running == 0
	}
	if p.heavyWaiting() || p.busy["heavy"] {
		return false
	}
	for _, key := range p.keysOf(job) {
		if p.busy[key] {
			return false
		}
	}
	return true
}

func (p *pool) heavyWaiting() bool {
	for _, queued := range p.queue {
		if p.isHeavy(queued) && p.isEarliest(queued) {
			return true
		}
	}
	return false
}
