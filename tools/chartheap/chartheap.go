// Package chartheap checks the JavaScript heap ceiling the langwatch chart gives
// the app, the worker and the upgrade Jobs on the app image: three quarters of
// the memory limit when there is one, nothing of the chart's when there is none,
// and an operator's NODE_OPTIONS winning over both.
//
// Spec: specs/setup/helm-heap-ceiling.feature
package chartheap

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"sort"

	"gopkg.in/yaml.v3"
)

// Ceiling is the NODE_OPTIONS value the chart renders for a process with a memory limit.
const Ceiling = "--max-old-space-size-percentage=75"

// The workloads a check renders: two Deployments and the Jobs that run Node on the app image.
const (
	App            = "templates/app/deployment.yaml"
	Workers        = "templates/workers/deployment.yaml"
	Migrate        = "templates/app/migrate-pre-roll-job.yaml"
	OldWritersGone = "templates/app/old-writers-gone-hook.yaml"
	LwqlRender     = "templates/clickhouse/lwql-access-render.yaml"
)

// oldWritersGone turns on the one upgrade Job that is off by default.
const oldWritersGone = "    oldWritersGoneHook: true\n"

// Render renders one chart template with the given values files.
type Render func(template string, valuesFiles ...string) (string, error)

// Assertion checks the NODE_OPTIONS values one workload declares, in order.
type Assertion func(nodeOptions []string) error

// Check is one scenario: its title, the values it renders with, what NODE_OPTIONS each
// workload must hold and, where named, the memory limit of each of its containers.
type Check struct {
	Scenario string
	Values   string
	Expect   map[string]Assertion
	Memory   map[string]string
}

// Checks are the spec's scenarios in its order; the operator's scenario is checked from both lists.
var Checks = []Check{
	{
		Scenario: "The app and the worker with a memory limit get a heap of three quarters of it",
		Values: "app:\n  resources:\n    limits: { memory: 4Gi }\n" +
			"workers:\n  resources:\n    limits: { memory: 4Gi }\n",
		Expect: map[string]Assertion{App: onlyIs(Ceiling), Workers: onlyIs(Ceiling)},
	},
	{
		Scenario: "With no memory limit the app and the worker keep Node's own heap size",
		Values: "app:\n  resources:\n    requests: { cpu: 250m, memory: 2Gi }\n    limits: null\n" +
			"workers:\n  resources:\n    requests: { cpu: 250m, memory: 2Gi }\n    limits: null\n",
		Expect: map[string]Assertion{App: noneSet, Workers: noneSet},
	},
	{
		Scenario: "The operator's own Node options win",
		Values:   "workers:\n  extraEnvs:\n    - name: NODE_OPTIONS\n      value: \"--max-old-space-size=3000\"\n",
		Expect:   map[string]Assertion{App: onlyIs(Ceiling), Workers: onlyIs("--max-old-space-size=3000")},
	},
	{
		Scenario: "The operator's own Node options win",
		Values:   "app:\n  extraEnvs:\n    - name: NODE_OPTIONS\n      value: \"--max-old-space-size=2500\"\n",
		Expect: map[string]Assertion{
			App:     onlyIs("--max-old-space-size=2500"),
			Workers: onlyIs("--max-old-space-size=2500"),
		},
	},
	{
		Scenario: "The operator can turn the ceiling off",
		Values:   "app:\n  migrations:\n" + oldWritersGone + "global:\n  nodeHeapCeiling:\n    enabled: false\n",
		Expect: map[string]Assertion{
			App: noneSet, Workers: noneSet, Migrate: noneSet, OldWritersGone: noneSet, LwqlRender: noneSet,
		},
	},
	{
		Scenario: "The upgrade Jobs get a heap of three quarters of their own memory limit",
		Values:   "app:\n  migrations:\n" + oldWritersGone,
		Expect: map[string]Assertion{
			Migrate: onlyIs(Ceiling), OldWritersGone: onlyIs(Ceiling), LwqlRender: onlyIs(Ceiling),
		},
		Memory: map[string]string{Migrate: "4Gi", OldWritersGone: "1Gi", LwqlRender: "1Gi"},
	},
	{
		Scenario: "Trimming the app's memory leaves the migration Job's memory alone",
		Values:   "app:\n  resources:\n    limits: { memory: 2Gi }\n",
		Expect:   map[string]Assertion{App: onlyIs(Ceiling), Migrate: onlyIs(Ceiling)},
		Memory:   map[string]string{App: "2Gi", Migrate: "4Gi"},
	},
	{
		Scenario: "A raised app memory limit still reaches the migration Job",
		Values:   "app:\n  resources:\n    limits: { memory: 8Gi }\n",
		Expect:   map[string]Assertion{App: onlyIs(Ceiling), Migrate: onlyIs(Ceiling)},
		Memory:   map[string]string{App: "8Gi", Migrate: "8Gi"},
	},
	{
		Scenario: "An upgrade reusing values from before the migration Job's own resources sizes it by default",
		Values:   "app:\n  resources:\n    limits: { memory: 2Gi }\n  migrations:\n    resources: null\n",
		Expect:   map[string]Assertion{Migrate: onlyIs(Ceiling)},
		Memory:   map[string]string{Migrate: "4Gi"},
	},
	{
		Scenario: "The migration Job's own resources win over the app's",
		Values: "app:\n  resources:\n    limits: { memory: 8Gi }\n" +
			"  migrations:\n    resources:\n      limits: { memory: 6Gi }\n",
		Expect: map[string]Assertion{Migrate: onlyIs(Ceiling)},
		Memory: map[string]string{Migrate: "6Gi"},
	},
	{
		Scenario: "The operator's Node options reach the migration Job",
		Values: "app:\n  extraEnvs:\n    - name: NODE_OPTIONS\n      value: \"--max-old-space-size=2500\"\n" +
			"  migrations:\n" + oldWritersGone,
		Expect: map[string]Assertion{
			Migrate:        onlyIs("--max-old-space-size=2500"),
			OldWritersGone: onlyIs("--max-old-space-size=2500"),
		},
	},
	{
		Scenario: "A raised app memory limit still reaches the migration Job",
		Values:   "app:\n  resources:\n    limits: { memory: \"8e9\" }\n",
		Expect:   map[string]Assertion{Migrate: onlyIs(Ceiling)},
		Memory:   map[string]string{Migrate: "8e9"},
	},
}

// Run renders each workload the check names, with its values written to a file under dir.
func (c Check) Run(render Render, dir string) error {
	path := filepath.Join(dir, "values.yaml")
	if err := os.WriteFile(path, []byte(c.Values), 0o600); err != nil {
		return err
	}
	templates := make([]string, 0, len(c.Expect))
	for template := range c.Expect {
		templates = append(templates, template)
	}
	sort.Strings(templates)
	for _, template := range templates {
		if err := c.runTemplate(render, template, path); err != nil {
			return fmt.Errorf("%s: %w", template, err)
		}
	}
	return nil
}

func (c Check) runTemplate(render Render, template, valuesPath string) error {
	manifest, err := render(template, valuesPath)
	if err != nil {
		return fmt.Errorf("render: %w", err)
	}
	doc, err := firstWorkload(manifest)
	if err != nil {
		return err
	}
	if err := c.Expect[template](containerNodeOptions(doc)); err != nil {
		return err
	}
	if want, ok := c.Memory[template]; ok {
		for _, container := range doc.Spec.Template.Spec.Containers {
			if got := container.Resources.Limits.Memory; got != want {
				return fmt.Errorf("container %s: want memory limit %q, got %q", container.Name, want, got)
			}
		}
	}
	return nil
}

// NodeOptions lists every NODE_OPTIONS value the first Deployment's or Job's containers
// declare, in order; Kubernetes takes the last of duplicate names.
func NodeOptions(manifest string) ([]string, error) {
	doc, err := firstWorkload(manifest)
	if err != nil {
		return nil, err
	}
	return containerNodeOptions(doc), nil
}

func firstWorkload(manifest string) (workload, error) {
	decoder := yaml.NewDecoder(bytes.NewBufferString(manifest))
	for {
		var doc workload
		err := decoder.Decode(&doc)
		if errors.Is(err, io.EOF) {
			return workload{}, errors.New("no Deployment or Job in the rendered manifest")
		}
		if err != nil {
			return workload{}, fmt.Errorf("parse manifest: %w", err)
		}
		if doc.Kind == "Deployment" || doc.Kind == "Job" {
			return doc, nil
		}
	}
}

type workload struct {
	Kind string `yaml:"kind"`
	Spec struct {
		Template struct {
			Spec struct {
				Containers []struct {
					Name string `yaml:"name"`
					Env  []struct {
						Name  string `yaml:"name"`
						Value string `yaml:"value"`
					} `yaml:"env"`
					Resources struct {
						Limits struct {
							Memory string `yaml:"memory"`
						} `yaml:"limits"`
					} `yaml:"resources"`
				} `yaml:"containers"`
			} `yaml:"spec"`
		} `yaml:"template"`
	} `yaml:"spec"`
}

func containerNodeOptions(doc workload) []string {
	var options []string
	for _, container := range doc.Spec.Template.Spec.Containers {
		for _, env := range container.Env {
			if env.Name == "NODE_OPTIONS" {
				options = append(options, env.Value)
			}
		}
	}
	return options
}

// onlyIs asserts a single NODE_OPTIONS entry: server-side apply refuses a duplicate env name.
func onlyIs(want string) func([]string) error {
	return func(options []string) error {
		if len(options) != 1 || options[0] != want {
			return fmt.Errorf("want only NODE_OPTIONS %q, got %q", want, options)
		}
		return nil
	}
}

func noneSet(options []string) error {
	if len(options) > 0 {
		return fmt.Errorf("want no NODE_OPTIONS, got %q", options)
	}
	return nil
}

// HelmRender renders one template of the chart at chartDir with helm on PATH, on the
// chart's own storage default so the migration Job, which only local-filesystem stored
// objects need, renders too.
func HelmRender(chartDir string) Render {
	return func(template string, valuesFiles ...string) (string, error) {
		args := []string{
			"template", "lw", chartDir,
			"--set", "autogen.enabled=true",
			"--set", "langyagent.chartManaged=false",
			"--set", "workers.enabled=true",
			"--show-only", template,
		}
		for _, file := range valuesFiles {
			args = append(args, "-f", file)
		}
		var stderr bytes.Buffer
		cmd := exec.CommandContext(context.Background(), "helm", args...)
		cmd.Stderr = &stderr
		out, err := cmd.Output()
		if err != nil {
			return "", fmt.Errorf("helm template: %w: %s", err, stderr.String())
		}
		return string(out), nil
	}
}
