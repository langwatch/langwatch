package ciguard

import (
	"fmt"
	"regexp"
	"slices"
	"strings"

	"gopkg.in/yaml.v3"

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
	dockerPullCommand = regexp.MustCompile(`\bdocker(?:\s+|-)(?:(?:container\s+|image\s+)?(?:pull|run|build|create)|compose|buildx\s+(?:build|bake))\s[^\n]*`)
	// dockerPullScript matches the repository's script that starts a container itself.
	dockerPullScript = regexp.MustCompile(`\bstart-clickhouse-with-storage-policy\.sh\b`)
	// ownLatestImage is one of our own images at its moving tag, which the mirror can serve stale.
	ownLatestImage = regexp.MustCompile(`\slangwatch/[a-z-]+:latest\b`)
	// matrixImage is an image taken from the matrix; the group is the last key of its path.
	matrixImage   = regexp.MustCompile(`^\$\{\{\s*matrix\.(?:[\w-]+\.)*([\w-]+)`)
	namesRegistry = regexp.MustCompile(`^(?:[^/]*[.:][^/]*|localhost|\$\{.*)/`)
)

// DockerHubMirrorProblems reports every job that pulls from Docker Hub past the mirror: a
// container image, a Docker command before the mirror is set, or a builder without it.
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
			images, err := hubImageProblems(where, w.Jobs[name])
			if err != nil {
				return nil, err
			}
			problems = append(problems, images...)
			problems = append(problems, hubStepProblems(where, w.Jobs[name].Steps)...)
		}
	}

	return problems, nil
}

// hubImageProblems reports the job's container and service images on Docker Hub: they start
// before any step, so only the image name can send them to the mirror.
func hubImageProblems(where string, job ciscan.Job) ([]string, error) {
	nodes := map[string]yaml.Node{"the job container": job.Container}
	for name := range job.Services {
		nodes[fmt.Sprintf("service %q", name)] = job.Services[name]
	}
	var problems []string
	for label := range nodes {
		node := nodes[label]
		image, err := containerImage(&node)
		if err != nil {
			return nil, fmt.Errorf("%s: %s: %w", where, label, err)
		}
		for _, name := range matrixValues(&job.Strategy.Matrix, image) {
			if onDockerHub(name) {
				problems = append(problems, fmt.Sprintf("%s: %s pulls %s from Docker Hub; name its %s copy",
					where, label, name, dockerHubMirrorHost))
			}
		}
	}
	slices.Sort(problems)

	return problems, nil
}

// containerImage reads a container's image, written as a name or as a mapping with image.
func containerImage(node *yaml.Node) (string, error) {
	if node.Kind != yaml.MappingNode {
		return node.Value, nil
	}
	var container struct {
		Image string `yaml:"image"`
	}
	err := node.Decode(&container)

	return container.Image, err
}

// matrixValues resolves an image that is a matrix expression to every value the matrix gives
// its last key. Any other image comes back as it is.
func matrixValues(matrix *yaml.Node, image string) []string {
	match := matrixImage.FindStringSubmatch(image)
	if match == nil {
		return []string{image}
	}

	return valuesOf(matrix, match[1])
}

// valuesOf collects the scalars under every mapping key of that name, at any depth.
func valuesOf(node *yaml.Node, key string) []string {
	var values []string
	for i, child := range node.Content {
		isValue := node.Kind == yaml.MappingNode && i%2 == 1 && node.Content[i-1].Value == key
		switch {
		case isValue && child.Kind == yaml.ScalarNode:
			values = append(values, child.Value)
		case isValue && child.Kind == yaml.SequenceNode:
			values = append(values, scalarsOf(child)...)
		}
		values = append(values, valuesOf(child, key)...)
	}

	return values
}

func scalarsOf(list *yaml.Node) []string {
	var values []string
	for _, item := range list.Content {
		if item.Kind == yaml.ScalarNode {
			values = append(values, item.Value)
		}
	}

	return values
}

// onDockerHub reports an image name that Docker resolves to Docker Hub.
func onDockerHub(image string) bool {
	return image != "" && (strings.HasPrefix(image, "docker.io/") || !namesRegistry.MatchString(image))
}

// hubStepProblems reports the first step that pulls before the shared action or a Docker Hub
// login, and every builder that neither names the mirror nor runs in a job that logs in.
func hubStepProblems(where string, steps []ciscan.Step) []string {
	var problems []string
	covered := false
	logsIn := slices.ContainsFunc(steps, logsInToDockerHub)
	for i := range steps {
		step := &steps[i]
		covered = covered || setsDaemonMirror(step) || logsInToDockerHub(*step)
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

// setsDaemonMirror reports the shared action, or a script that writes the same daemon setting.
func setsDaemonMirror(step *ciscan.Step) bool {
	return strings.HasSuffix(step.Uses, dockerHubMirrorUse) ||
		strings.Contains(step.Run, "registry-mirrors") && strings.Contains(step.Run, dockerHubMirrorHost)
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
