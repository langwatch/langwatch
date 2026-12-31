package suiteweights

import (
	"errors"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const jobLog = "2026-10-28T11:55:47.3024497Z Shard 2/8: 28 of 236 packages, about 973s of suites.\n" +
	"2026-10-28T11:56:37.5236632Z ##[group]@langwatch/analytics-process (modules/analytics/process) — pnpm run test (50s)\n" +
	"2026-10-28T11:56:37.6Z  RUN  v5.0.1\n" +
	"2026-10-28T11:56:37.7Z ##[endgroup]\n" +
	"2026-10-28T12:02:19.0287095Z ##[group]@langwatch/analytics-process (modules/analytics/process) — pnpm run test:integration (342s)\n" +
	"2026-10-28T12:10:03.1754076Z ##[group]@langwatch/span-normalisation (packages/span-normalisation) — pnpm run test (4s)\n" +
	"2026-10-28T12:10:03.1765728Z ##[group]⏩ > nx run @langwatch/span-normalisation:test  [existing outputs match the cache, left as is]\n" +
	"2026-10-28T12:10:03.1889928Z \x1b[1mNx read the output from the cache instead of running the command for 1 out of 1 tasks.\x1b[22m\n" +
	"2026-10-28T12:11:00.0Z ##[group]@langwatch/cut-short (packages/cut-short) — pnpm run test (unfinished)\n"

// @scenario "A script's seconds are read from the job log"
func TestParseJobLogMeasuresEachScript(t *testing.T) {
	got := ParseJobLog(jobLog)

	assert.Equal(t, []Measurement{
		{Package: "@langwatch/analytics-process", Script: "test", Seconds: 50},
		{Package: "@langwatch/analytics-process", Script: "test:integration", Seconds: 342},
		{Package: "@langwatch/span-normalisation", Script: "test", Seconds: 4, Cached: true},
	}, got)
}

func m(pkg, script string, seconds float64, cached bool) Measurement {
	return Measurement{Package: pkg, Script: script, Seconds: seconds, Cached: cached}
}

// @scenario "A suite Nx replayed from its cache does not make it look cheap"
func TestWeighIgnoresCacheReplaysWhenARealRunExists(t *testing.T) {
	weights := Weigh([][]Measurement{
		{m("a", "test", 2, true)},
		{m("a", "test", 90, false)},
		{m("a", "test", 3, true)},
	}, nil)

	assert.InDelta(t, 90.0, weights["a"], 0.001)
}

// @scenario "A suite only ever replayed from the cache still has a weight"
func TestWeighFallsBackToReplaysWhenNothingRanForReal(t *testing.T) {
	weights := Weigh([][]Measurement{{m("a", "test", 4, true)}, {m("a", "test", 6, true)}}, nil)

	assert.InDelta(t, 5.0, weights["a"], 0.001)
}

// @scenario "A package only ever replayed from the cache keeps its committed weight"
func TestWeighKeepsTheCommittedWeightOfAPackageNoRunExecuted(t *testing.T) {
	previous := ParseWeights("# header\n@x/sims  28\n@x/ran  90  # note\n")

	weights := Weigh([][]Measurement{
		{m("@x/sims", "test", 2, true), m("@x/ran", "test", 40, false)},
		{m("@x/sims", "test", 3, true), m("@x/ran", "test", 50, false)},
	}, previous)

	assert.InDelta(t, 28.0, weights["@x/sims"], 0.001)
	assert.InDelta(t, 45.0, weights["@x/ran"], 0.001)
}

// @scenario "A package partly replayed from the cache never weighs less than its committed weight"
func TestWeighKeepsTheCommittedWeightWhenAScriptOnlyReplayed(t *testing.T) {
	previous := ParseWeights("@x/browser  176\n@x/process  371\n")

	weights := Weigh([][]Measurement{
		{m("@x/browser", "test", 4, true), m("@x/browser", "test:browser", 18, false)},
		{m("@x/process", "test", 4, true), m("@x/process", "test:integration", 800, false)},
	}, previous)

	assert.InDelta(t, 176.0, weights["@x/browser"], 0.001)
	assert.InDelta(t, 804.0, weights["@x/process"], 0.001)
}

func replayLine(pkg string, seconds string) string {
	return "##[group]" + pkg + " (dir) — pnpm run test (" + seconds + "s)\n" +
		"Nx read the output from the cache instead of running the command for 1 out of 1 tasks.\n"
}

// @scenario "A script the newest runs only replayed is measured in an older run"
func TestCollectLooksInOlderRunsForAScriptOnlyReplayed(t *testing.T) {
	src := fakeSource{
		runs: []int64{4, 3, 2, 1},
		jobs: map[int64][]Job{
			4: shards(4, "success"), 3: shards(3, "success"), 2: shards(2, "success"), 1: shards(1, "success"),
		},
		logs: map[int64]string{
			40: replayLine("@x/browser", "4") + logLine("@x/ran", "50"),
			30: replayLine("@x/browser", "3") + logLine("@x/ran", "40"),
			20: logLine("@x/browser", "90") + logLine("@x/ran", "999"),
			10: logLine("@x/browser", "500"),
		},
	}

	ids, older, measured, err := Collect(src, 2)

	require.NoError(t, err)
	assert.Equal(t, []int64{4, 3}, ids)
	assert.Equal(t, []int64{2}, older, "the search stops once every script ran for real")
	weights := Weigh(measured, ParseWeights("@x/browser  176\n"))
	assert.InDelta(t, 90.0, weights["@x/browser"], 0.001, "a real run lets the weight drop below the file's")
	assert.InDelta(t, 45.0, weights["@x/ran"], 0.001, "an older run adds only the replayed script")
}

// @scenario "A package's weight is the median of its runs, summed over its scripts"
func TestWeighSumsTheMedianOfEachScript(t *testing.T) {
	weights := Weigh([][]Measurement{
		{m("a", "test", 50, false), m("a", "test:integration", 274, false)},
		{m("a", "test", 40, false), m("a", "test:integration", 404, false)},
		{m("a", "test", 60, false), m("a", "test:integration", 300, false)},
	}, nil)

	assert.InDelta(t, 350.0, weights["a"], 0.001)
}

type fakeSource struct {
	runs []int64
	jobs map[int64][]Job
	logs map[int64]string
}

func (f fakeSource) MainRuns() ([]int64, error)    { return f.runs, nil }
func (f fakeSource) Jobs(run int64) ([]Job, error) { return f.jobs[run], nil }
func (f fakeSource) Log(job int64) (string, error) {
	if log, ok := f.logs[job]; ok {
		return log, nil
	}
	return "", errors.New("no such job")
}

func shards(first int64, conclusions ...string) []Job {
	jobs := []Job{{ID: first * 100, Name: "lint", Conclusion: "failure"}}
	for i, conclusion := range conclusions {
		jobs = append(jobs, Job{
			ID:         first*10 + int64(i),
			Name:       "package-suites (" + string(rune('1'+i)) + "/" + string(rune('0'+len(conclusions))) + ")",
			Conclusion: conclusion,
		})
	}
	return jobs
}

func logLine(pkg string, seconds string) string {
	return "##[group]" + pkg + " (dir) — pnpm run test (" + seconds + "s)\n"
}

// @scenario "A run with a failed shard is skipped"
func TestCollectSkipsARunWithAFailedShard(t *testing.T) {
	src := fakeSource{
		runs: []int64{3, 2, 1},
		jobs: map[int64][]Job{
			3: shards(3, "success", "failure"),
			2: shards(2, "success", "success"),
			1: shards(1, "success", "success"),
		},
		logs: map[int64]string{20: logLine("a", "10"), 21: logLine("b", "20"), 10: logLine("a", "30"), 11: logLine("b", "40")},
	}

	ids, older, measured, err := Collect(src, 2)

	require.NoError(t, err)
	assert.Equal(t, []int64{2, 1}, ids)
	assert.Empty(t, older)
	assert.Len(t, measured, 2)
	assert.Equal(t, []Measurement{m("a", "test", 10, false), m("b", "test", 20, false)}, measured[0])
}

// @scenario "One named run can be measured, a pull request's too"
func TestANamedPullRequestRunIsMeasured(t *testing.T) {
	runs, err := GitHub{Run: 42}.MainRuns()
	require.NoError(t, err)
	assert.Equal(t, []int64{42}, runs)

	jobs, complete := suiteJobs([]Job{
		{ID: 1, Name: "app / package-suites (1/2)", Conclusion: "success"},
		{ID: 2, Name: "app / package-suites (2/2)", Conclusion: "success"},
	})
	assert.True(t, complete)
	assert.Len(t, jobs, 2)
}

// @scenario "Too few green runs is an error rather than a thin file"
func TestCollectRefusesTooFewGreenRuns(t *testing.T) {
	src := fakeSource{
		runs: []int64{2, 1},
		jobs: map[int64][]Job{2: shards(2, "success", "cancelled"), 1: shards(1, "success")},
		logs: map[int64]string{10: logLine("a", "10")},
	}

	_, _, _, err := Collect(src, 2)

	require.Error(t, err)
	assert.Contains(t, err.Error(), "found 1")
}

// @scenario "Asking for no runs is an error rather than an empty file"
func TestCollectRefusesANonPositiveRunCount(t *testing.T) {
	for _, want := range []int{0, -1} {
		_, _, _, err := Collect(fakeSource{runs: []int64{1}}, want)

		require.Error(t, err)
	}
}

func TestARunMissingAShardIsNotComplete(t *testing.T) {
	_, ok := suiteJobs([]Job{{ID: 1, Name: "package-suites (1/8)", Conclusion: "success"}})

	assert.False(t, ok)
}

// @scenario "The file is written heaviest first and names its runs"
func TestRenderListsHeaviestFirstAndNamesTheRuns(t *testing.T) {
	out := Render(Weights{Packages: map[string]float64{"@x/b": 120.4, "@x/a": 120.2, "@x/c": 300, "@x/tiny": 9.4}}, []int64{11, 22}, []int64{7})

	var body []string
	for _, line := range strings.Split(out, "\n") {
		if line != "" && !strings.HasPrefix(line, "#") {
			body = append(body, line)
		}
	}
	assert.Equal(t, []string{"@x/c  300", "@x/a  120", "@x/b  120"}, body)
	assert.Contains(t, out, "runs 11, 22")
	assert.Contains(t, out, "measured in runs 7")
}

// @scenario "GitHub's listings are read strictly"
func TestParseIDsReadsOneRunPerLine(t *testing.T) {
	ids, err := parseIDs("101\n202\n\n")
	require.NoError(t, err)
	assert.Equal(t, []int64{101, 202}, ids)

	_, err = parseIDs("101\nnot-an-id\n")
	assert.Error(t, err)
}

// @scenario "GitHub's listings are read strictly"
func TestParseJobsReadsIDConclusionAndName(t *testing.T) {
	jobs, err := parseJobs("7\tsuccess\tpackage-suites (1/8)\n8\tfailure\tlint\twith a tab\n\n")
	require.NoError(t, err)
	assert.Equal(t, []Job{
		{ID: 7, Conclusion: "success", Name: "package-suites (1/8)"},
		{ID: 8, Conclusion: "failure", Name: "lint\twith a tab"},
	}, jobs)

	_, err = parseJobs("7\tsuccess\n")
	require.Error(t, err, "a short line is an error, not a skipped job")
	_, err = parseJobs("x\tsuccess\tlint\n")
	assert.Error(t, err)
}

const partsLog = "2026-12-12T12:30:13.1Z ##[group]@x/big (modules/big) — pnpm run test:integration --shard=1/3 (210s)\n" +
	"2026-12-12T12:31:13.1Z ##[group]@x/big (modules/big) — pnpm run test (40s)\n"

// @scenario "A split script's parts are measured as one script"
func TestParseJobLogReadsAPartsShard(t *testing.T) {
	assert.Equal(t, []Measurement{
		{Package: "@x/big", Script: "test:integration", Seconds: 210, Part: "1/3"},
		{Package: "@x/big", Script: "test", Seconds: 40},
	}, ParseJobLog(partsLog))
}

// @scenario "A split script's parts are measured as one script"
func TestWeighSumsAScriptsPartsWithinARun(t *testing.T) {
	part := func(seconds float64, of string) Measurement {
		return Measurement{Package: "@x/big", Script: "test:integration", Seconds: seconds, Part: of}
	}
	runs := [][]Measurement{
		{part(200, "1/3"), part(220, "2/3"), part(180, "3/3"), m("@x/big", "test", 40, false)},
		{part(250, "1/3"), part(250, "2/3"), part(250, "3/3"), m("@x/big", "test", 40, false)},
		{part(100, "1/3"), part(100, "2/3"), part(100, "3/3"), m("@x/big", "test", 40, false)},
	}

	assert.InDelta(t, 640.0, Weigh(runs, nil)["@x/big"], 0.001)
	split := ParseSplits("# heading\n@x/big  test:integration  3  # slowest\n")
	assert.Equal(t, map[Script]float64{{"@x/big", "test:integration"}: 600}, ScriptWeights(runs, split))
}

// @scenario "A split script's weight has its own line"
func TestRenderListsSplitScriptsAfterThePackages(t *testing.T) {
	out := Render(Weights{
		Packages: map[string]float64{"@x/big": 640},
		Scripts:  map[Script]float64{{"@x/big", "test:integration"}: 600.4},
	}, []int64{1}, nil)

	assert.True(t, strings.HasSuffix(out, "@x/big  640\n\n# Scripts .github/package-suites.split divides, measured whole.\n@x/big  test:integration  600\n"), out)
}

// @scenario "A cache replay named in a part's output does not mark the part as replayed"
func TestParseJobLogCountsAPartThatStartedACachedBuildAsRun(t *testing.T) {
	replay := "Nx read the output from the cache instead of running the command for 2 out of 2 tasks.\n"

	got := ParseJobLog("##[group]@x/api (apps/api) — pnpm run test:integration --shard=3/4 (374s)\n" + replay)

	assert.Equal(t, []Measurement{{Package: "@x/api", Script: "test:integration", Seconds: 374, Part: "3/4"}}, got)
}

// @scenario "Each part of a split script is measured on its own too"
// @scenario "Each part's weight has its own line"
func TestPartWeightsMeasuresEachPart(t *testing.T) {
	part := func(seconds float64, of string) Measurement {
		return Measurement{Package: "@x/big", Script: "test:integration", Seconds: seconds, Part: of}
	}
	script := Script{Package: "@x/big", Script: "test:integration"}
	runs := [][]Measurement{
		{part(150, "1/2"), part(600, "2/2"), m("@x/big", "test", 40, false)},
		{part(200, "1/2"), part(500, "2/2")},
		{part(90, "1/3"), part(95, "2/3"), part(99, "3/3")},
	}

	weights := PartWeights(runs, []Script{script})

	assert.Equal(t, map[ScriptPart]float64{{script, "1/2"}: 175, {script, "2/2"}: 550}, weights)
	out := Render(Weights{Scripts: map[Script]float64{script: 725}, Parts: weights}, []int64{1}, nil)
	assert.True(t, strings.HasSuffix(out, "@x/big  test:integration  725\n\n# Each part of those scripts, measured on its own.\n@x/big  test:integration  1/2  175\n@x/big  test:integration  2/2  550\n"), out)
}

// @scenario "A part that rounds to zero seconds gets no line"
func TestRenderLeavesOutAPartThatRoundsToZero(t *testing.T) {
	script := Script{Package: "@x/big", Script: "test:integration"}

	out := Render(Weights{Parts: map[ScriptPart]float64{{script, "1/2"}: 0.4, {script, "2/2"}: 550}}, []int64{1}, nil)
	assert.NotContains(t, out, "  1/2  ")
	assert.Contains(t, out, "@x/big  test:integration  2/2  550\n")

	empty := Render(Weights{Parts: map[ScriptPart]float64{{script, "1/2"}: 0}}, []int64{1}, nil)
	assert.NotContains(t, empty, "# Each part of those scripts")
}
