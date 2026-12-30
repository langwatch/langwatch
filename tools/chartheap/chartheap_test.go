package chartheap

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

// helmRender renders the real chart, skipping when helm or the chart's
// dependencies are not on this machine; the chart workflow runs cmd/chartheap
// with both.
func helmRender(t *testing.T) Render {
	t.Helper()
	if _, err := exec.LookPath("helm"); err != nil {
		t.Skip("helm is not installed")
	}
	chart, err := filepath.Abs("../../charts/langwatch")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(chart, "charts")); err != nil {
		t.Skip("chart dependencies are not built (helm dependency build charts/langwatch)")
	}
	return HelmRender(chart)
}

func runScenario(t *testing.T, index int) {
	t.Helper()
	if err := Checks[index].Run(helmRender(t), t.TempDir()); err != nil {
		t.Fatal(err)
	}
}

// @scenario "The app and the worker with a memory limit get a heap of three quarters of it"
func TestLimitGivesThreeQuarterHeap(t *testing.T) { runScenario(t, 0) }

// @scenario "With no memory limit the app and the worker keep Node's own heap size"
func TestNoLimitMeansNoCeiling(t *testing.T) { runScenario(t, 1) }

// @scenario "The operator's own Node options win"
func TestOperatorNodeOptionsWin(t *testing.T) {
	runScenario(t, 2)
	runScenario(t, 3)
}

// @scenario "The operator can turn the ceiling off"
func TestOperatorCanTurnTheCeilingOff(t *testing.T) { runScenario(t, 4) }

// @scenario "The upgrade Jobs get a heap of three quarters of their own memory limit"
func TestUpgradeJobsGetThreeQuarterHeap(t *testing.T) { runScenario(t, 5) }

// @scenario "Trimming the app's memory leaves the migration Job's memory alone"
func TestMigrationJobKeepsItsOwnMemory(t *testing.T) { runScenario(t, 6) }

// @scenario "A raised app memory limit still reaches the migration Job"
func TestRaisedAppMemoryReachesTheMigrationJob(t *testing.T) {
	runScenario(t, 7)
	runScenario(t, 11)
}

// @scenario "An upgrade reusing values from before the migration Job's own resources sizes it by default"
func TestReusedValuesWithoutMigrationResourcesGetTheDefault(t *testing.T) { runScenario(t, 8) }

// @scenario "The migration Job's own resources win over the app's"
func TestMigrationJobOwnResourcesWin(t *testing.T) { runScenario(t, 9) }

// @scenario "The operator's Node options reach the migration Job"
func TestOperatorNodeOptionsReachTheMigrationJob(t *testing.T) { runScenario(t, 10) }

func TestNodeOptionsReadsTheDeploymentInOrder(t *testing.T) {
	manifest := `---
kind: ConfigMap
---
kind: Deployment
spec:
  template:
    spec:
      containers:
        - name: workers
          env:
            - name: OTHER
              value: x
            - name: NODE_OPTIONS
              value: first
            - name: NODE_OPTIONS
              value: second
`
	got, err := NodeOptions(manifest)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 || got[0] != "first" || got[1] != "second" {
		t.Fatalf("got %q", got)
	}
}

func TestNodeOptionsRefusesAManifestWithoutADeployment(t *testing.T) {
	if _, err := NodeOptions("kind: ConfigMap\n"); err == nil {
		t.Fatal("want an error")
	}
}

func TestAssertionsRejectTheWrongValue(t *testing.T) {
	if Checks[0].Expect[Workers]([]string{Ceiling, Ceiling}) == nil {
		t.Fatal("a duplicate ceiling passed where the chart's must be the only one")
	}
	if Checks[0].Expect[Workers]([]string{"--max-old-space-size-percentage=50"}) == nil {
		t.Fatal("a 50 percent ceiling passed")
	}
	if Checks[0].Expect[App](nil) == nil {
		t.Fatal("an app without a ceiling passed where one belongs")
	}
	if Checks[1].Expect[App]([]string{Ceiling}) == nil {
		t.Fatal("a ceiling passed where none belongs")
	}
	if Checks[2].Expect[Workers]([]string{Ceiling, "--max-old-space-size=3000"}) == nil {
		t.Fatal("a duplicate NODE_OPTIONS passed where the operator's must be the only one")
	}
}

func TestEveryHeapScenarioOfTheDeploymentsExpectsBoth(t *testing.T) {
	for _, check := range Checks[:5] {
		if check.Expect[App] == nil || check.Expect[Workers] == nil {
			t.Fatalf("%q does not say what both deployments hold", check.Scenario)
		}
	}
}

func TestEveryMemoryExpectationHasItsWorkloadRendered(t *testing.T) {
	for _, check := range Checks {
		for template := range check.Memory {
			if check.Expect[template] == nil {
				t.Fatalf("%q names a memory limit for %s without rendering it", check.Scenario, template)
			}
		}
	}
}

func TestNodeOptionsReadsAJob(t *testing.T) {
	manifest := `---
kind: Job
spec:
  template:
    spec:
      containers:
        - name: migrate
          env:
            - name: NODE_OPTIONS
              value: job
`
	got, err := NodeOptions(manifest)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 || got[0] != "job" {
		t.Fatalf("got %q", got)
	}
}
