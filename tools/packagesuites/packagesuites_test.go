package packagesuites

import (
	"bytes"
	"errors"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func pkg(name string, scripts ...string) *Package {
	return &Package{Name: name, Dir: "packages/" + strings.TrimPrefix(name, "@fix/"), Scripts: scripts}
}

func whole(p *Package) *Unit { return &Unit{Name: p.Name, Pkg: p, Scripts: p.Scripts} }

func wholes(packages ...*Package) []*Unit {
	units := make([]*Unit, len(packages))
	for i, p := range packages {
		units[i] = whole(p)
	}
	return units
}

func names(units []*Unit) []string {
	out := make([]string, len(units))
	for i, u := range units {
		out[i] = u.Name
	}
	return out
}

func groupNames(groups [][]*Unit) [][]string {
	out := make([][]string, len(groups))
	for i, g := range groups {
		out[i] = names(g)
	}
	return out
}

func item(name string, scripts ...string) *Unit {
	return whole(pkg(name, scripts...))
}

func weigh(weights map[string]float64, fallback float64) func(*Unit) float64 {
	return func(u *Unit) float64 {
		if w, ok := weights[u.Name]; ok {
			return w
		}
		return fallback
	}
}

// @scenario "A package that declares an integration suite has it run"
func TestScriptsForRunsTestUnitOverTestAndEveryLane(t *testing.T) {
	assert.Equal(t, []string{"test:unit"}, ScriptsFor(map[string]any{"test": "vitest", "test:unit": "vitest run"}))
	assert.Equal(t, []string{"test"}, ScriptsFor(map[string]any{"test": "vitest run"}))
	assert.Empty(t, ScriptsFor(map[string]any{"build": "tsc"}))
	assert.Equal(t, []string{"test", "test:integration", "test:browser"},
		ScriptsFor(map[string]any{"test:browser": "b", "test:integration": "i", "test": "t"}))
}

// @scenario "A package whose only suite is an integration suite is still discovered"
func TestScriptsForDiscoversAnIntegrationOnlyPackage(t *testing.T) {
	assert.Equal(t, []string{"test:integration"}, ScriptsFor(map[string]any{"test:integration": "vitest run"}))
}

// @scenario "A package declaring the browser lane is discovered by CI"
func TestScriptsForDiscoversABrowserOnlyPackage(t *testing.T) {
	assert.Equal(t, []string{"test:browser"}, ScriptsFor(map[string]any{"test:browser": "vitest run"}))
}

func TestParseRegister(t *testing.T) {
	entries, errs := ParseRegister("# header\n\n@fix/a  test test:integration  # own workflow\n@fix/b  test\n@fix/c  # no script\n", "reg")
	assert.Equal(t, []RegisterEntry{{Name: "@fix/a", Scripts: []string{"test", "test:integration"}, Reason: "own workflow"}}, entries)
	assert.Equal(t, []string{
		"::error file=reg,line=4::'@fix/b  test' is not '<package>  <script> [<script>]  # which job runs it'.",
		"::error file=reg,line=5::'@fix/c  # no script' is not '<package>  <script> [<script>]  # which job runs it'.",
	}, errs)
	stale := StaleEntries([]RegisterEntry{{Name: "@fix/a", Scripts: []string{"test", "test:browser"}}, {Name: "@fix/gone", Scripts: []string{"test"}}}, []Package{*pkg("@fix/a", "test")})
	assert.Equal(t, []string{"@fix/a test:browser", "@fix/gone"}, stale)
}

func TestDiscoverSkipsTheRootAndProjectsWithoutAManifest(t *testing.T) {
	root := t.TempDir()
	writeManifest(t, root, "packages/b", `{"scripts":{"test":"vitest run"}}`)
	writeManifest(t, root, "packages/a", `{"scripts":{"test:integration":"vitest run"}}`)
	writeManifest(t, root, "packages/none", `{"scripts":{"build":"tsc"}}`)
	writeManifest(t, root, ".", `{"scripts":{"test":"nx"}}`)
	found, err := Discover([]PnpmProject{
		{Name: "root", Path: root}, {Name: "@fix/b", Path: filepath.Join(root, "packages", "b")},
		{Name: "@fix/a", Path: filepath.Join(root, "packages", "a")}, {Name: "@fix/none", Path: filepath.Join(root, "packages", "none")},
		{Name: "@fix/missing", Path: filepath.Join(root, "packages", "missing")},
	}, root)
	require.NoError(t, err)
	assert.Equal(t, []Package{
		{Name: "@fix/a", Dir: "packages/a", Scripts: []string{"test:integration"}},
		{Name: "@fix/b", Dir: "packages/b", Scripts: []string{"test"}},
	}, found)
}

func writeManifest(t *testing.T, root, dir, content string) {
	t.Helper()
	require.NoError(t, os.MkdirAll(filepath.Join(root, dir), 0o750))
	require.NoError(t, os.WriteFile(filepath.Join(root, dir, "package.json"), []byte(content), 0o600))
}

// @scenario "A failing integration suite fails the package and names the script"
func TestOutcomeBlamesTheFirstFailingScript(t *testing.T) {
	scripts := []string{"test", "test:integration", "test:browser"}
	failing := func(bad string) func(string) int {
		return func(s string) int {
			if s == bad {
				return 1
			}
			return 0
		}
	}
	assert.Equal(t, Outcome{Name: "a", Kind: "passed"}, OutcomeOf(Package{Name: "a", Scripts: scripts}, nil, failing("")))
	assert.Equal(t, Outcome{Name: "a", Kind: "failed", FailedScript: "test:integration"}, OutcomeOf(Package{Name: "a", Scripts: scripts}, nil, failing("test:integration")))
	assert.Equal(t, Outcome{Name: "a", Kind: "failed", FailedScript: "test:browser"}, OutcomeOf(Package{Name: "a", Scripts: scripts}, nil, failing("test:browser")))
	assert.Equal(t, []string{"::error::a failed (pnpm run test:integration). Fix it, or add it to .github/package-suites.excluded with a reason."},
		FailureAnnotations([]Outcome{{Name: "a", Kind: "failed", FailedScript: "test:integration"}, {Name: "b", Kind: "passed"}}))
}

// @scenario "An excluded package runs neither of its suites"
func TestAnExcludedPackageRunsNothingAndIsReported(t *testing.T) {
	excluded := map[string]string{"@fix/a": "own workflow"}
	a := pkg("@fix/a", "test", "test:integration")
	assert.Empty(t, JobsFor(wholes(a), excluded))
	assert.Equal(t, Outcome{Name: "@fix/a", Kind: "skipped", Reason: "own workflow"}, OutcomeOf(*a, excluded, nil))
	assert.Equal(t, []string{"not run: @fix/a — own workflow"}, ExclusionNotices([]*Package{a, pkg("@fix/b", "test")}, excluded))
}

func TestSummarizeNamesTheFailures(t *testing.T) {
	lines := Summarize([]Outcome{{Name: "a", Kind: "passed"}, {Name: "b", Kind: "failed"}, {Name: "c", Kind: "skipped"}})
	assert.Equal(t, []string{"### Package suites", "", "| outcome | count |", "| --- | --- |", "| passed | 1 |", "| failed | 1 |", "| excluded (registered, not run) | 1 |", "", "Failed: b"}, lines)
	assert.NotContains(t, strings.Join(Summarize([]Outcome{{Name: "a", Kind: "passed"}}), "\n"), "Failed")
}

// recorder runs jobs through the pool, recording what ran at once and in which order.
type recorder struct {
	mu       sync.Mutex
	running  []string
	overlaps [][]string
	events   []string
	peak     int
}

func (r *recorder) run(job *Job) int {
	id := job.Pkg().Name + " " + job.Script
	r.mu.Lock()
	r.running = append(r.running, id)
	r.overlaps = append(r.overlaps, append([]string{}, r.running...))
	r.events = append(r.events, "start "+id)
	r.peak = max(r.peak, len(r.running))
	r.mu.Unlock()
	time.Sleep(5 * time.Millisecond)
	r.mu.Lock()
	for i, other := range r.running {
		if other == id {
			r.running = append(r.running[:i:i], r.running[i+1:]...)
			break
		}
	}
	r.events = append(r.events, "end "+id)
	r.mu.Unlock()
	return 0
}

func pkgs(prefix string, scripts []string, letters ...string) []*Package {
	out := make([]*Package, len(letters))
	for i, l := range letters {
		out[i] = pkg(prefix+l, scripts...)
	}
	return out
}

// @scenario "A shard runs several suites at once"
func TestRunJobsRunsUpToTheConcurrency(t *testing.T) {
	r := &recorder{}
	statuses := RunJobs(JobsFor(wholes(pkgs("@fix/", []string{"test"}, "a", "b", "c", "d", "e")...), nil), Limits{Concurrency: 3}, r.run)
	assert.Equal(t, 3, r.peak)
	assert.Len(t, statuses, 5)
}

func assertAtMostOne(t *testing.T, overlaps [][]string, match func(string) bool) {
	t.Helper()
	for _, together := range overlaps {
		n := 0
		for _, id := range together {
			if match(id) {
				n++
			}
		}
		assert.LessOrEqual(t, n, 1, together)
	}
}

func isLane(id string) bool {
	return strings.HasSuffix(id, "test:integration") || strings.HasSuffix(id, "test:browser")
}

// @scenario "Only one integration suite runs at a time"
func TestRunJobsNeverOverlapsIntegrationSuites(t *testing.T) {
	r := &recorder{}
	all := append(pkgs("@fix/", []string{"test:integration"}, "a", "b", "c"), pkgs("@fix/", []string{"test"}, "d", "e")...)
	RunJobs(JobsFor(wholes(all...), nil), Limits{Concurrency: 3}, r.run)
	assertAtMostOne(t, r.overlaps, isLane)
	assert.Greater(t, r.peak, 1)
}

// @scenario "Only one browser suite runs at a time"
func TestRunJobsNeverOverlapsBrowserSuites(t *testing.T) {
	r := &recorder{}
	RunJobs(JobsFor(wholes(pkgs("@fix/", []string{"test:browser"}, "a", "b", "c")...), nil), Limits{Concurrency: 3}, r.run)
	assertAtMostOne(t, r.overlaps, isLane)
}

// @scenario "An integration suite and a browser suite never run at the same time"
func TestRunJobsNeverOverlapsAnIntegrationAndABrowserSuite(t *testing.T) {
	r := &recorder{}
	all := append(pkgs("@fix/i", []string{"test:integration"}, "a", "b"), pkgs("@fix/b", []string{"test:browser"}, "a", "b")...)
	all = append(all, pkgs("@fix/u", []string{"test"}, "a", "b")...)
	RunJobs(JobsFor(wholes(all...), nil), Limits{Concurrency: 3}, r.run)
	assertAtMostOne(t, r.overlaps, isLane)
	assert.Greater(t, r.peak, 1)
}

func heavyByName(job *Job) bool { return strings.Contains(job.Pkg().Name, "heavy") }

// @scenario "A heavy suite runs alone"
func TestRunJobsRunsAHeavySuiteAloneAndHeavyFirst(t *testing.T) {
	heavy := pkgs("@fix/heavy-", []string{"test", "test:integration"}, "a", "b")
	light := pkgs("@fix/light-", []string{"test"}, "c", "d", "e")
	r := &recorder{}
	RunJobs(JobsFor(wholes(append(append([]*Package{light[0]}, heavy...), light[1:]...)...), nil), Limits{Concurrency: 2, IsHeavy: heavyByName}, r.run)
	sawTwo := false
	for _, together := range r.overlaps {
		if strings.Contains(strings.Join(together, ","), "heavy") {
			assert.Len(t, together, 1, together)
		}
		sawTwo = sawTwo || len(together) == 2
	}
	assert.True(t, sawTwo)
	lastHeavy, firstLight := -1, -1
	for i, e := range r.events {
		if strings.HasPrefix(e, "start") && strings.Contains(e, "heavy") {
			lastHeavy = i
		}
		if firstLight == -1 && strings.Contains(e, "light") {
			firstLight = i
		}
	}
	assert.Less(t, lastHeavy, firstLight, r.events)
	assert.True(t, 99 < HeavySeconds && 100 >= HeavySeconds)
}

// @scenario "A shard starts its heaviest suites first"
func TestHeaviestFirstTiesByName(t *testing.T) {
	units := []*Unit{item("@fix/b", "test"), item("@fix/quick", "test"), item("@fix/a", "test"), item("@fix/slow", "test")}
	ordered := HeaviestFirst(units, weigh(map[string]float64{"@fix/b": 50, "@fix/slow": 300, "@fix/a": 50}, 5))
	assert.Equal(t, []string{"@fix/slow", "@fix/a", "@fix/b", "@fix/quick"}, names(ordered))
}

// @scenario "A package's own suites run one after another, in order"
func TestRunJobsKeepsAPackagesLanesInOrder(t *testing.T) {
	r := &recorder{}
	a := pkg("@fix/a", "test", "test:integration")
	b := pkg("@fix/b", "test:integration")
	RunJobs(JobsFor(wholes(b, a), nil), Limits{Concurrency: 3}, r.run)
	index := func(e string) int {
		for i, x := range r.events {
			if x == e {
				return i
			}
		}
		return -1
	}
	assert.Less(t, index("end @fix/a test"), index("start @fix/a test:integration"), r.events)
	assert.Less(t, index("end @fix/b test:integration"), index("start @fix/a test:integration"), r.events)
}

func TestRunJobsCountsAPanickingRunAsFailedAndRunsTheRest(t *testing.T) {
	jobs := JobsFor(wholes(pkg("@fix/a", "test"), pkg("@fix/b", "test")), nil)
	statuses := RunJobs(jobs, Limits{Concurrency: 2}, func(job *Job) int {
		if job.Pkg().Name == "@fix/a" {
			panic("spawn pnpm ENOENT")
		}
		return 0
	})
	assert.Equal(t, 1, statuses[jobs[0]])
	assert.Equal(t, 0, statuses[jobs[1]])
}

// fakeRunner is a Runner over scripted processes on a clock that moves 3s per reading.
type fakeRunner struct {
	runner *Runner
	out    *bytes.Buffer
	mu     sync.Mutex
	ends   map[string]chan int
	outs   map[string]io.Writer
}

func newFakeRunner(live bool) *fakeRunner {
	f := &fakeRunner{out: &bytes.Buffer{}, ends: map[string]chan int{}, outs: map[string]io.Writer{}}
	clock := time.Unix(0, 0)
	var clockMu sync.Mutex
	f.runner = &Runner{Live: live, Out: f.out, Now: func() time.Time {
		clockMu.Lock()
		defer clockMu.Unlock()
		clock = clock.Add(3 * time.Second)
		return clock
	}}
	f.runner.Start = func(job *Job, out io.Writer) (func() int, error) {
		end := make(chan int, 1)
		f.mu.Lock()
		f.ends[job.Pkg().Name], f.outs[job.Pkg().Name] = end, out
		f.mu.Unlock()
		return func() int { return <-end }, nil
	}
	return f
}

func (f *fakeRunner) started(name string) (io.Writer, chan int) {
	for {
		f.mu.Lock()
		end, ok := f.ends[name]
		out := f.outs[name]
		f.mu.Unlock()
		if ok {
			return out, end
		}
		time.Sleep(time.Millisecond)
	}
}

func jobOf(p *Package, script string) *Job { return &Job{Unit: whole(p), Script: script} }

// @scenario "A suite's output is printed as one group when it ends"
func TestRunnerPrintsEachSuiteAsOneGroup(t *testing.T) {
	f := newFakeRunner(false)
	var wg sync.WaitGroup
	statuses := make([]int, 2)
	for i, name := range []string{"@fix/a", "@fix/b"} {
		wg.Add(1)
		go func() { defer wg.Done(); statuses[i] = f.runner.Run(jobOf(pkg(name, "test"), "test")) }()
	}
	outA, endA := f.started("@fix/a")
	outB, endB := f.started("@fix/b")
	_, _ = io.WriteString(outA, "a1\n")
	_, _ = io.WriteString(outB, "b1\n")
	_, _ = io.WriteString(outA, "a2\n")
	endA <- 0
	endB <- 3
	wg.Wait()
	text := f.out.String()
	assert.Regexp(t, `::group::@fix/a \(packages/a\) — pnpm run test \(\d+s\)\na1\na2\n::endgroup::\n`, text)
	assert.Regexp(t, `::group::@fix/b \(packages/b\) — pnpm run test \(\d+s\)\nb1\n::endgroup::\n`, text)
	assert.Equal(t, []int{0, 3}, statuses)
}

// @scenario "A cancelled run prints what its unfinished suites said"
func TestRunnerFlushesUnfinishedSuitesOnce(t *testing.T) {
	f := newFakeRunner(false)
	done := make(chan int)
	go func() { done <- f.runner.Run(jobOf(pkg("@fix/a", "test"), "test")) }()
	out, end := f.started("@fix/a")
	_, _ = io.WriteString(out, "so far\n")
	f.runner.FlushUnfinished()
	f.runner.FlushUnfinished()
	end <- 1
	assert.Equal(t, 1, <-done)
	text := f.out.String()
	assert.Equal(t, 1, strings.Count(text, "::group::"), text)
	assert.Contains(t, text, "::group::@fix/a (packages/a) — pnpm run test (unfinished)\nso far\n::endgroup::\n")
}

// @scenario "Without a concurrency setting the suites run one at a time"
func TestRunnerStreamsWhenLiveAndParsesConcurrency(t *testing.T) {
	f := newFakeRunner(true)
	done := make(chan int)
	go func() { done <- f.runner.Run(jobOf(pkg("@fix/a", "test"), "test")) }()
	out, end := f.started("@fix/a")
	assert.Nil(t, out)
	end <- 0
	<-done
	assert.Equal(t, "::group::@fix/a (packages/a) — pnpm run test\n::endgroup::\n", f.out.String())
	concurrency, err := ParseConcurrency("")
	require.NoError(t, err)
	assert.Equal(t, 1, concurrency)
	concurrency, err = ParseConcurrency(" 4 ")
	require.NoError(t, err)
	assert.Equal(t, 4, concurrency)
}

func TestRunnerSettlesAScriptThatCannotStartAsFailed(t *testing.T) {
	for _, live := range []bool{false, true} {
		out := &bytes.Buffer{}
		r := &Runner{Live: live, Out: out, Now: time.Now, Start: func(*Job, io.Writer) (func() int, error) {
			return nil, errors.New("spawn pnpm ENOENT")
		}}
		assert.Equal(t, 1, r.Run(jobOf(pkg("@fix/a", "test"), "test")))
		assert.Contains(t, out.String(), "could not start pnpm run test: spawn pnpm ENOENT\n")
		assert.Contains(t, out.String(), "::endgroup::")
	}
}

// @scenario "A malformed concurrency value is refused"
func TestParseConcurrencyRefusesMalformed(t *testing.T) {
	for _, bad := range []string{"0", "-1", "2.5", "two"} {
		_, err := ParseConcurrency(bad)
		assert.ErrorContains(t, err, "PACKAGE_SUITES_CONCURRENCY", bad)
	}
}

// @scenario "A heavy unit suite running alone uses every core"
func TestWorkerEnvGivesAHeavyUnitSuiteEveryCore(t *testing.T) {
	assert.Equal(t, []string{"VITEST_MAX_WORKERS=4"}, WorkerEnvFor(jobOf(pkg("@fix/heavy", "test"), "test"), true, 4))
}

// @scenario "A heavy suite that needs a quiet CPU keeps the launcher's workers"
func TestWorkerEnvAddsNothingForQuietOrLaneOrLightSuites(t *testing.T) {
	assert.Empty(t, WorkerEnvFor(jobOf(pkg("@langwatch/design-system", "test"), "test"), true, 4))
	assert.Empty(t, WorkerEnvFor(jobOf(pkg("@fix/i", "test:integration"), "test:integration"), true, 4))
	assert.Empty(t, WorkerEnvFor(jobOf(pkg("@fix/b", "test:browser"), "test:browser"), true, 4))
	assert.Empty(t, WorkerEnvFor(jobOf(pkg("@fix/l", "test"), "test"), false, 4))
	assert.Empty(t, WorkerEnvFor(jobOf(pkg("@fix/h", "test"), "test"), true, 2))
}

// @scenario "A suite Nx caches runs through Nx"
func TestCommandForRunsACachedScriptThroughNx(t *testing.T) {
	assert.Equal(t, []string{"exec", "nx", "run-many", "--targets", "test:unit", "--projects", "@fix/a", "--excludeTaskDependencies", "--outputStyle=stream-without-prefixes"},
		CommandFor(jobOf(pkg("@fix/a", "test:unit"), "test:unit")))
}

// @scenario "An integration or browser suite runs uncached"
func TestCommandForRunsLanesThroughPnpm(t *testing.T) {
	assert.Equal(t, []string{"--filter", "@fix/a", "run", "test:integration"}, CommandFor(jobOf(pkg("@fix/a", "test:integration"), "test:integration")))
	assert.Equal(t, []string{"--filter", "@fix/a", "run", "test:browser"}, CommandFor(jobOf(pkg("@fix/a", "test:browser"), "test:browser")))
	assert.Equal(t, laneIntegration, LaneOf("test:integration"))
	assert.Equal(t, laneShared, LaneOf("test"))
}

// @scenario "Every package lands on exactly one shard"
func TestBalancePlacesEachPackageOnce(t *testing.T) {
	var items []*Unit
	for _, n := range []string{"a", "b", "c", "d", "e", "f", "g"} {
		items = append(items, item(n, "test"))
	}
	groups, _ := BalanceByWallTime(items, func(*Unit) float64 { return 1 }, Sharding{Concurrency: 2, Total: 3, FirstShardSeconds: 0})
	var placed []string
	for _, g := range groups {
		placed = append(placed, names(g)...)
	}
	assert.ElementsMatch(t, []string{"a", "b", "c", "d", "e", "f", "g"}, placed)
}

var mixed = map[string]float64{"slow": 600, "mid": 300, "a": 200, "b": 200, "c": 200}

func mixedItems() []*Unit {
	return []*Unit{item("a", "test"), item("b", "test"), item("c", "test"), item("mid", "test"), item("slow", "test")}
}

// @scenario "Shards are balanced by measured weight"
func TestBalancePlacesTheHeaviestFirstOnTheLightestShard(t *testing.T) {
	groups, _ := BalanceByWallTime(mixedItems(), weigh(mixed, DefaultWeightSeconds), Sharding{Concurrency: 2, Total: 2, FirstShardSeconds: 0})
	assert.Equal(t, [][]string{{"c", "slow"}, {"a", "b", "mid"}}, groupNames(groups))
}

// @scenario "Shards are balanced by the wall time each package adds"
func TestBalanceWeighsByWallTime(t *testing.T) {
	items := []*Unit{item("heavy", "test"), item("l1", "test"), item("l2", "test"), item("l3", "test"), item("l4", "test")}
	groups, walls := BalanceByWallTime(items, weigh(map[string]float64{"heavy": 200, "l1": 90, "l2": 90, "l3": 90, "l4": 90}, 0), Sharding{Concurrency: 2, Total: 2, FirstShardSeconds: 0})
	assert.Equal(t, [][]string{{"heavy"}, {"l1", "l2", "l3", "l4"}}, groupNames(groups))
	assert.Equal(t, []float64{200, 180}, walls)

	items = []*Unit{item("heavy", "test"), item("i1", "test:integration"), item("i2", "test:integration"), item("i3", "test:integration")}
	groups, walls = BalanceByWallTime(items, weigh(map[string]float64{"heavy": 150, "i1": 90, "i2": 90, "i3": 90}, 0), Sharding{Concurrency: 2, Total: 2, FirstShardSeconds: 0})
	assert.Equal(t, [][]string{{"heavy", "i3"}, {"i1", "i2"}}, groupNames(groups))
	assert.Equal(t, []float64{240, 180}, walls)

	load := WithPackage(Load{}, 60, []string{"test", "test:integration", "test:browser"})
	assert.Equal(t, Load{Shared: 60, Integration: 20, Browser: 20}, load)
	assert.InDelta(t, 30.0, WallTimeOf(load, 2), 1e-9)
}

// @scenario "Every shard computes the same split"
func TestBalanceIgnoresArrivalOrder(t *testing.T) {
	sorted := func(items []*Unit) [][]string {
		groups, _ := BalanceByWallTime(items, weigh(mixed, DefaultWeightSeconds), Sharding{Concurrency: 2, Total: 3, FirstShardSeconds: 0})
		out := groupNames(groups)
		for _, g := range out {
			slicesSort(g)
		}
		return out
	}
	forward := mixedItems()
	backward := mixedItems()
	for i, j := 0, len(backward)-1; i < j; i, j = i+1, j-1 {
		backward[i], backward[j] = backward[j], backward[i]
	}
	assert.Equal(t, sorted(forward), sorted(backward))
}

func slicesSort(list []string) {
	for i := range list {
		for j := i + 1; j < len(list); j++ {
			if list[j] < list[i] {
				list[i], list[j] = list[j], list[i]
			}
		}
	}
}

// @scenario "A package with no recorded weight still lands on a shard"
func TestAnUnweighedPackageTakesTheDefault(t *testing.T) {
	weights, errs := ParseWeights("known  100\n", "weights")
	require.Empty(t, errs)
	newA := pkg("new-a", "test")
	weightOf := UnitWeigher(weights, nil)
	assert.InDelta(t, DefaultWeightSeconds, weightOf(whole(newA)), 1e-9)
	groups, _ := BalanceByWallTime(wholes(pkg("known", "test"), newA, pkg("new-b", "test")), weightOf, Sharding{Concurrency: 2, Total: 2, FirstShardSeconds: 0})
	assert.ElementsMatch(t, []string{"known", "new-a", "new-b"}, append(names(groups[0]), names(groups[1])...))
}

// @scenario "A malformed weights file is refused"
func TestParseWeightsReadsAndRefuses(t *testing.T) {
	weights, errs := ParseWeights("# header\n\n@fix/a  12.5  # note\n@fix/b 3\n", "weights")
	require.Empty(t, errs)
	assert.Equal(t, map[string]float64{"@fix/a": 12.5, "@fix/b": 3}, weights.Packages)
	assert.Equal(t, []string{"@fix/a", "@fix/b"}, weights.Order)
	for _, bad := range []string{"@fix/a", "@fix/a  0", "@fix/a  ten", "@fix/a  Infinity", "@fix/a  1\n@fix/a  2"} {
		_, errs := ParseWeights(bad, "weights")
		assert.Len(t, errs, 1, bad)
	}
}

// @scenario "A malformed shard value is refused"
func TestParseShard(t *testing.T) {
	shard, err := ParseShard("")
	require.NoError(t, err)
	assert.Equal(t, Shard{Index: 1, Total: 1}, shard)
	shard, err = ParseShard("3/8")
	require.NoError(t, err)
	assert.Equal(t, Shard{Index: 3, Total: 8}, shard)
	for _, bad := range []string{"0/8", "9/8", "3", "a/b", " "} {
		_, err := ParseShard(bad)
		assert.ErrorContains(t, err, "PACKAGE_SUITES_SHARD", bad)
	}
}

// @scenario "A pull request runs only the suites its change reaches"
func TestParseOnlyKeepsTheNamedPackages(t *testing.T) {
	only, err := ParseOnly(`["@fix/a","@fix/c"]`)
	require.NoError(t, err)
	reached := narrow([]Package{*pkg("@fix/a", "test"), *pkg("@fix/b", "test"), *pkg("@fix/c", "test")}, only)
	assert.Equal(t, []string{"@fix/a", "@fix/c"}, []string{reached[0].Name, reached[1].Name})
	for _, bad := range []string{"null", "{}", "[1]", "@fix/a"} {
		_, err := ParseOnly(bad)
		assert.ErrorContains(t, err, "PACKAGE_SUITES_ONLY", bad)
	}
}

// @scenario "Without an affected list every suite runs"
func TestWithoutAnAffectedListNothingIsNarrowed(t *testing.T) {
	only, err := ParseOnly("  ")
	require.NoError(t, err)
	assert.Nil(t, only)
	assert.Len(t, narrow([]Package{*pkg("@fix/a", "test"), *pkg("@fix/b", "test")}, only), 2)
}

// @scenario "A pull request balances over only the packages it reaches"
func TestBalanceOverTheReachedPackagesOnly(t *testing.T) {
	items := []*Unit{item("big", "test"), item("small-a", "test"), item("small-b", "test")}
	groups, _ := BalanceByWallTime(items, weigh(map[string]float64{"big": 300}, 100), Sharding{Concurrency: 2, Total: 2, FirstShardSeconds: 0})
	assert.Equal(t, [][]string{{"big"}, {"small-a", "small-b"}}, groupNames(groups))
}

// @scenario "A split register line names a package, a script and its part count"
func TestParseSplitsReadsALine(t *testing.T) {
	splits, errs := ParseSplits("# header\n\n@fix/big  test:integration  3  # note\n", "split")
	require.Empty(t, errs)
	assert.Equal(t, []Split{{Name: "@fix/big", Script: "test:integration", Parts: 3}}, splits)
}

// @scenario "A malformed split register is refused"
func TestParseSplitsRefusesBadLines(t *testing.T) {
	for _, bad := range []string{"@fix/big  test:integration", "@fix/big  test:integration  1", "@fix/big  test:integration  three", "@fix/big  test  2\n@fix/big  test  3"} {
		_, errs := ParseSplits(bad, "split")
		assert.Len(t, errs, 1, bad)
	}
}

// @scenario "A split naming a script no package runs is refused"
func TestSplitProblems(t *testing.T) {
	discovered := []Package{*pkg("@fix/big", "test", "test:integration")}
	bodies := map[string]string{"test": "nx run-many -t test", "test:integration": "vitest run --config x"}
	bodyOf := func(_ *Package, script string) string { return bodies[script] }
	assert.Equal(t, []string{
		"'@fix/gone  test:integration' is split, but no workspace package by that name runs that script. Delete the line, or fix the name.",
		"'@fix/big  test:browser' is split, but no workspace package by that name runs that script. Delete the line, or fix the name.",
		"'@fix/big  test' is split, but the script does not end in 'vitest run'.",
	}, SplitProblems([]Split{{"@fix/gone", "test:integration", 2}, {"@fix/big", "test:browser", 2}, {"@fix/big", "test", 2}, {"@fix/big", "test:integration", 2}}, discovered, bodyOf))
}

func splitFixture() (*Package, []*Unit, func(*Unit) float64) {
	big := pkg("@fix/big", "test", "test:integration")
	units := UnitsFor([]*Package{big, pkg("@fix/small", "test")}, []Split{{Name: "@fix/big", Script: "test:integration", Parts: 3}}, nil)
	weights := Weights{Packages: map[string]float64{"@fix/big": 960}, Scripts: map[string]float64{"@fix/big\ttest:integration": 900}}
	return big, units, UnitWeigher(weights, nil)
}

// @scenario "A split script runs as parts the balancer places apart"
func TestUnitsForSplitsAScriptIntoParts(t *testing.T) {
	_, units, weightOf := splitFixture()
	assert.Equal(t, []string{"@fix/big", "@fix/big test:integration 1/3", "@fix/big test:integration 2/3", "@fix/big test:integration 3/3", "@fix/small"}, names(units))
	assert.Equal(t, []string{"test"}, units[0].Scripts)
	assert.Nil(t, units[0].Part)
	assert.Equal(t, &Part{Index: 2, Total: 3}, units[2].Part)
	groups, _ := BalanceByWallTime(units, weightOf, Sharding{Concurrency: 2, Total: 3, FirstShardSeconds: 0})
	for _, group := range groups {
		parts := 0
		for _, unit := range group {
			if unit.Part != nil {
				parts++
			}
		}
		assert.Equal(t, 1, parts)
	}
}

// @scenario "A part weighs its share of the script"
func TestUnitWeigherSharesAScript(t *testing.T) {
	_, units, weightOf := splitFixture()
	var got []float64
	for _, unit := range units {
		got = append(got, weightOf(unit))
	}
	assert.Equal(t, []float64{60, 300, 300, 300, DefaultWeightSeconds}, got)
	even := UnitWeigher(Weights{Packages: map[string]float64{"@fix/big": 600}}, nil)
	assert.Equal(t, []float64{300, 100}, []float64{even(units[0]), even(units[1])})
	weights, errs := ParseWeights("@fix/big  960\n@fix/big  test:integration  900\n", "weights")
	require.Empty(t, errs)
	assert.Equal(t, map[string]float64{"@fix/big": 960}, weights.Packages)
	assert.Equal(t, map[string]float64{"@fix/big\ttest:integration": 900}, weights.Scripts)
}

// @scenario "A part with a measured line of its own weighs that"
func TestUnitWeigherReadsAPartsOwnLine(t *testing.T) {
	_, units, _ := splitFixture()
	source := "@fix/big  960\n@fix/big  test:integration  900\n@fix/big  test:integration  3/3  600\n@fix/big  test:integration  1/2  450\n"
	weights, errs := ParseWeights(source, "weights")
	require.Empty(t, errs)
	weightOf := UnitWeigher(weights, nil)

	assert.Equal(t, []float64{60, 300, 300, 600}, []float64{weightOf(units[0]), weightOf(units[1]), weightOf(units[2]), weightOf(units[3])})
	_, errs = ParseWeights("@fix/big  test:integration  3/3  600\n@fix/big  test:integration  3/3  500\n", "weights")
	assert.Len(t, errs, 1)
}

// @scenario "A part runs its script with vitest's shard argument, uncached"
func TestCommandForRunsAPartThroughPnpmWithItsShard(t *testing.T) {
	big, units, _ := splitFixture()
	jobs := JobsFor(units, nil)
	assert.Equal(t, []string{"--filter", "@fix/big", "run", "test:integration", "--shard=1/3"}, CommandFor(jobs[1]))
	cachedPart := &Job{Unit: &Unit{Name: "x", Pkg: big, Scripts: []string{"test"}, Part: &Part{Index: 2, Total: 2}}, Script: "test"}
	assert.Equal(t, []string{"--filter", "@fix/big", "run", "test", "--shard=2/2"}, CommandFor(cachedPart))
	assert.Empty(t, PartArgs(nil))
}

// @scenario "A part's log group and report name its shard"
func TestAPartsGroupAndReportNameItsShard(t *testing.T) {
	_, units, _ := splitFixture()
	f := newFakeRunner(false)
	done := make(chan int)
	go func() { done <- f.runner.Run(&Job{Unit: units[2], Script: "test:integration"}) }()
	_, end := f.started("@fix/big")
	end <- 0
	<-done
	assert.Contains(t, f.out.String(), "::group::@fix/big (packages/big) — pnpm run test:integration --shard=2/3 (3s)\n")
	assert.Equal(t, "%40fix%2Fbig__test~integration.shard-2-3.json", ReportFileName("@fix/big", "test:integration", units[2].Part))
	assert.Equal(t, "%40fix%2Fbig__test~integration.json", ReportFileName("@fix/big", "test:integration", nil))
}

func TestAnExcludedSplitPackageStaysWhole(t *testing.T) {
	excluded := map[string]string{"@fix/big": "own workflow"}
	units := UnitsFor([]*Package{pkg("@fix/big", "test", "test:integration")}, []Split{{Name: "@fix/big", Script: "test:integration", Parts: 3}}, excluded)
	assert.Equal(t, []string{"@fix/big"}, names(units))
	assert.Empty(t, JobsFor(units, excluded))
}

// @scenario "Shard 1 gets fewer suites for the steps it runs after them"
func TestFirstShardSeconds(t *testing.T) {
	items := []*Unit{item("a", "test:integration"), item("b", "test:integration"), item("c", "test:integration")}
	groups, walls := BalanceByWallTime(items, func(*Unit) float64 { return 100 }, Sharding{Concurrency: 2, Total: 2, FirstShardSeconds: 150})
	assert.Equal(t, [][]string{{"c"}, {"a", "b"}}, groupNames(groups))
	assert.Equal(t, []float64{250, 200}, walls)
	seconds, err := ParseFirstShardSeconds("")
	require.NoError(t, err)
	assert.Zero(t, seconds)
	seconds, err = ParseFirstShardSeconds("240")
	require.NoError(t, err)
	assert.InDelta(t, 240.0, seconds, 1e-9)
	for _, bad := range []string{"-1", "2.5", "four"} {
		_, err := ParseFirstShardSeconds(bad)
		assert.ErrorContains(t, err, "PACKAGE_SUITES_FIRST_SHARD_SECONDS", bad)
	}
}

// @scenario "The suite runner shuffles only scripts that end in vitest"
func TestVitestArgsForTakesOnlyAVitestRunEnding(t *testing.T) {
	extra := []string{"--sequence.shuffle", "--sequence.seed=12"}
	args, ok := VitestArgsFor("vitest run --passWithNoTests", extra, "/r/a.json")
	assert.True(t, ok)
	assert.Equal(t, append(append([]string{}, extra...), "--reporter=default", "--reporter=json", "--outputFile.json=/r/a.json"), args)
	args, ok = VitestArgsFor("playwright install chromium && vitest run --config vitest.browser.config.ts", extra, "")
	assert.True(t, ok)
	assert.Equal(t, extra, args)
	args, ok = VitestArgsFor("FOO=1 vitest run", nil, "")
	assert.True(t, ok)
	assert.Empty(t, args)
	for _, body := range []string{"playwright test", "nx run-many -t test", "vitest"} {
		_, ok := VitestArgsFor(body, extra, "")
		assert.False(t, ok, body)
	}
}

// @scenario "A suite's report name says which package and script to rerun"
func TestReportFileNameHasNoColon(t *testing.T) {
	assert.Equal(t, "%40langwatch%2Ftrace_process__test~integration.json", ReportFileName("@langwatch/trace_process", "test:integration", nil))
	assert.Equal(t, "%40langwatch%2Fa__test_ci~unit.json", ReportFileName("@langwatch/a", "test_ci:unit", nil))
	assert.Equal(t, "a!~*'()__test.json", ReportFileName("a!~*'()", "test", nil))
}

func TestCompareNamesFollowsLocaleCompare(t *testing.T) {
	assert.Negative(t, compareNames("@langwatch/a_b", "@langwatch/a-b"))
	assert.Negative(t, compareNames("a", "B"))
}

func emptyPlan() *Plan {
	return &Plan{
		Excluded: map[string]string{}, Shard: Shard{Index: 1, Total: 1}, Concurrency: 1,
		WeightOf: func(*Unit) float64 { return 0 }, Groups: [][]*Unit{{}}, Walls: []float64{0},
	}
}

func TestExecuteFailsWhenTheStepSummaryCannotBeWritten(t *testing.T) {
	dir := t.TempDir()
	run := func(summary string) (int, string) {
		out, errOut := &bytes.Buffer{}, &bytes.Buffer{}
		code := Execute(emptyPlan(), Execution{Env: Env{StepSummary: summary}, Out: out, ErrOut: errOut, Cores: 1})
		return code, errOut.String()
	}
	code, errText := run(filepath.Join(dir, "summary.md"))
	assert.Equal(t, 0, code, errText)
	written, err := os.ReadFile(filepath.Join(dir, "summary.md"))
	require.NoError(t, err)
	assert.Contains(t, string(written), "### Package suites")

	code, errText = run(dir)
	assert.Equal(t, 1, code)
	assert.Contains(t, errText, "::error::could not write the step summary")
}

// registerRoot is a workspace with one package and the excluded register.
func registerRoot(t *testing.T) (string, Inputs) {
	t.Helper()
	root := t.TempDir()
	writeManifest(t, root, filepath.Join("packages", "a"), `{"scripts":{"test":"vitest run"}}`)
	require.NoError(t, os.MkdirAll(filepath.Join(root, ".github"), 0o750))
	require.NoError(t, os.WriteFile(filepath.Join(root, ".github", "package-suites.excluded"), []byte("# none\n"), 0o600))
	in := Inputs{Root: root, Out: io.Discard, ListProjects: func() ([]PnpmProject, error) {
		return []PnpmProject{{Name: "@fix/a", Path: filepath.Join(root, "packages", "a")}}, nil
	}}
	return root, in
}

func TestPrepareTreatsAMissingRegisterAsEmpty(t *testing.T) {
	_, in := registerRoot(t)
	plan, err := Prepare(in)
	require.NoError(t, err)
	assert.Equal(t, [][]string{{"@fix/a"}}, groupNames(plan.Groups))
}

func TestPrepareRefusesARegisterItCannotRead(t *testing.T) {
	for _, name := range []string{"package-suites.split", "package-suites.weights"} {
		root, in := registerRoot(t)
		require.NoError(t, os.MkdirAll(filepath.Join(root, ".github", name), 0o750))
		_, err := Prepare(in)
		require.Error(t, err, name)
		assert.Contains(t, strings.Join(FailureLines(err), "\n"), "::error file=.github/"+name+"::cannot read it", name)
	}
}

// spawnRecorder is a fake Spawn: it records each command and exits with the code given per package.
type spawnRecorder struct {
	mu    sync.Mutex
	calls [][]string
	codes map[string]int
}

func (s *spawnRecorder) spawn(args, _ []string, _ io.Writer) (func() int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.calls = append(s.calls, args)
	code := 0
	for name, c := range s.codes {
		if slices.Contains(args, name) {
			code = c
		}
	}
	return func() int { return code }, nil
}

// huntRoot is a workspace whose @fix/a splits its integration script in two and whose
// @fix/b browser script is not vitest.
func huntRoot(t *testing.T, env Env) *Plan {
	t.Helper()
	root := t.TempDir()
	writeManifest(t, root, filepath.Join("packages", "a"), `{"scripts":{"test":"vitest run","test:integration":"vitest run --config int"}}`)
	writeManifest(t, root, filepath.Join("packages", "b"), `{"scripts":{"test:browser":"playwright test"}}`)
	require.NoError(t, os.MkdirAll(filepath.Join(root, ".github"), 0o750))
	require.NoError(t, os.WriteFile(filepath.Join(root, ".github", "package-suites.excluded"), []byte("# none\n"), 0o600))
	require.NoError(t, os.WriteFile(filepath.Join(root, ".github", "package-suites.split"), []byte("@fix/a  test:integration  2\n"), 0o600))
	plan, err := Prepare(Inputs{Root: root, Env: env, Out: io.Discard, ListProjects: func() ([]PnpmProject, error) {
		return []PnpmProject{
			{Name: "@fix/a", Path: filepath.Join(root, "packages", "a")},
			{Name: "@fix/b", Path: filepath.Join(root, "packages", "b")},
		}, nil
	}})
	require.NoError(t, err)
	return plan
}

// @scenario "A failing integration suite fails the package and names the script"
func TestExecuteFailsTheRunWhenASuiteExitsNonZero(t *testing.T) {
	env := Env{Concurrency: "2"}
	plan := huntRoot(t, env)
	spawned := &spawnRecorder{codes: map[string]int{"@fix/a": 2}}
	out, errOut := &bytes.Buffer{}, &bytes.Buffer{}
	code := Execute(plan, Execution{Env: env, Spawn: spawned.spawn, Cores: 1, Out: out, ErrOut: errOut})
	assert.Equal(t, 1, code)
	assert.Contains(t, out.String(), "::error::@fix/a failed (pnpm run test).")
	assert.Contains(t, out.String(), "::error::@fix/a failed (pnpm run test:integration --shard=1/2).")
	assert.Contains(t, errOut.String(), "::error::3 package suite(s) failed and are not registered.")
	assert.Contains(t, spawned.calls, []string{"exec", "nx", "run-many", "--targets", "test", "--projects", "@fix/a", "--excludeTaskDependencies", "--outputStyle=stream-without-prefixes"})
}

// @scenario "The suite runner shuffles only scripts that end in vitest"
// @scenario "A part's log group and report name its shard"
func TestExecuteInTheHuntShufflesVitestScriptsAndSkipsTheRest(t *testing.T) {
	reports := t.TempDir()
	env := Env{Concurrency: "2", VitestArgs: " --sequence.shuffle  --sequence.seed=7 ", ReportDir: reports}
	plan := huntRoot(t, env)
	spawned := &spawnRecorder{}
	out := &bytes.Buffer{}
	code := Execute(plan, Execution{Env: env, Spawn: spawned.spawn, Cores: 1, Out: out, ErrOut: io.Discard})
	assert.Equal(t, 0, code)
	report := func(script string, part *Part) string {
		return "--outputFile.json=" + filepath.Join(reports, ReportFileName("@fix/a", script, part))
	}
	extra := []string{"--sequence.shuffle", "--sequence.seed=7", "--reporter=default", "--reporter=json"}
	assert.ElementsMatch(t, [][]string{
		append(append([]string{"--filter", "@fix/a", "run", "test"}, extra...), report("test", nil)),
		append(append([]string{"--filter", "@fix/a", "run", "test:integration", "--shard=1/2"}, extra...), report("test:integration", &Part{Index: 1, Total: 2})),
		append(append([]string{"--filter", "@fix/a", "run", "test:integration", "--shard=2/2"}, extra...), report("test:integration", &Part{Index: 2, Total: 2})),
	}, spawned.calls)
	assert.Contains(t, out.String(), "not a vitest script, not run in the flaky-test hunt: @fix/b test:browser")
	assert.Contains(t, out.String(), "All 4 package suites passed.")
}

func TestPrintPlanPrintsEveryShard(t *testing.T) {
	plan := huntRoot(t, Env{Shard: "1/3", Concurrency: "2"})
	out := &bytes.Buffer{}
	PrintPlan(plan, out)
	for _, line := range []string{"Shard 1/3: ", "Shard 2/3: ", "Shard 3/3: "} {
		assert.Contains(t, out.String(), line)
	}
	assert.Contains(t, out.String(), "  @fix/a test:integration 1/2 (")
	assert.Contains(t, out.String(), "  @fix/b (")
}
