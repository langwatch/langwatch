package ciguard

import (
	"fmt"
	"regexp"
	"slices"
	"strings"

	"github.com/langwatch/langwatch/pkg/ciscan"
)

// Spec: specs/ci/docker-hub-mirror.feature

const (
	dockerHubMirrorUse  = ".github/actions/docker-hub-mirror"
	dockerHubMirrorHost = "mirror.gcr.io"
)

// dockerHubDirectBuilds build the images production runs, so their base images come from
// Docker Hub itself.
var dockerHubDirectBuilds = []string{
	".github/workflows/publish-docker-ecr.yml",
	".github/workflows/publish-docker-private.yml",
}

var (
	dockerPullCommand = regexp.MustCompile(`\bdocker\s+(?:pull|run|build)\s[^\n]*`)
	// dockerPullScript matches the repository's script that starts a container itself.
	dockerPullScript = regexp.MustCompile(`\bstart-clickhouse-with-storage-policy\.sh\b`)
	// ownLatestImage is one of our own images at its moving tag, which the mirror can serve stale.
	ownLatestImage = regexp.MustCompile(`\slangwatch/[a-z-]+:latest\b`)
	namesRegistry  = regexp.MustCompile(`^(?:[^/]*[.:][^/]*|localhost|\$\{.*)/`)
)

// DockerHubMirrorProblems reports every job that pulls from Docker Hub past the mirror: a
// service image, a Docker command before the shared action, or a builder without the mirror.
func DockerHubMirrorProblems(root string) ([]string, error) {
	workflows, err := ciscan.LoadAll(root)
	if err != nil {
		return nil, err
	}
	var problems []string
	for _, w := range workflows {
		if slices.Contains(dockerHubDirectBuilds, w.Path) {
			continue
		}
		for _, name := range w.JobNames() {
			where := fmt.Sprintf("%s job %q", w.Path, name)
			services, err := hubServiceProblems(where, w.Jobs[name])
			if err != nil {
				return nil, err
			}
			problems = append(problems, services...)
			problems = append(problems, hubStepProblems(where, w.Jobs[name].Steps)...)
		}
	}

	return problems, nil
}

// hubServiceProblems reports service images on Docker Hub: they start before any step, so
// only the image name can send them to the mirror.
func hubServiceProblems(where string, job ciscan.Job) ([]string, error) {
	var problems []string
	for name := range job.Services {
		node := job.Services[name]
		var service struct {
			Image string `yaml:"image"`
		}
		if err := node.Decode(&service); err != nil {
			return nil, fmt.Errorf("%s service %q: %w", where, name, err)
		}
		if !namesRegistry.MatchString(service.Image) {
			problems = append(problems, fmt.Sprintf("%s: service %q pulls %s from Docker Hub; name its %s copy",
				where, name, service.Image, dockerHubMirrorHost))
		}
	}
	slices.Sort(problems)

	return problems, nil
}

// hubStepProblems reports the first step that pulls before the shared action or a Docker Hub
// login, and every builder that neither names the mirror nor runs in a job that logs in.
func hubStepProblems(where string, steps []ciscan.Step) []string {
	var problems []string
	covered := false
	logsIn := slices.ContainsFunc(steps, logsInToDockerHub)
	for i := range steps {
		step := &steps[i]
		covered = covered || strings.HasSuffix(step.Uses, dockerHubMirrorUse) || logsInToDockerHub(*step)
		if !covered && pullsFromDockerHub(step) {
			problems = append(problems, fmt.Sprintf("%s: step %q pulls from Docker Hub before ./%s",
				where, stepLabel(step, i), dockerHubMirrorUse))
			covered = true
		}
		config, _ := step.StringWith("buildkitd-config-inline")
		if setsUpBuildx(step) && !logsIn && !strings.Contains(config, dockerHubMirrorHost) {
			problems = append(problems, fmt.Sprintf("%s: step %q needs a buildkitd-config-inline that names %s, as its builder does not read the Docker daemon's mirror",
				where, stepLabel(step, i), dockerHubMirrorHost))
		}
	}

	return problems
}

func setsUpBuildx(step *ciscan.Step) bool {
	return strings.HasPrefix(step.Uses, "docker/setup-buildx-action@")
}

func logsInToDockerHub(step ciscan.Step) bool {
	return strings.HasPrefix(step.Uses, "docker/login-action@") && !step.Has("registry")
}

// pullsFromDockerHub reports a step that runs Docker on an image outside the mirror. An image
// held in "$image" counts as the mirror's when the script names the mirror.
func pullsFromDockerHub(step *ciscan.Step) bool {
	if setsUpBuildx(step) || dockerPullScript.MatchString(step.Run) || runsPackageSuites(step.Run) {
		return true
	}
	script := strings.ReplaceAll(step.Run, "\\\n", " ")

	return slices.ContainsFunc(dockerPullCommand.FindAllString(script, -1), func(command string) bool {
		if strings.Contains(command, `"$image"`) {
			command = script
		}

		return !strings.Contains(command, dockerHubMirrorHost+"/") && !ownLatestImage.MatchString(command)
	})
}
