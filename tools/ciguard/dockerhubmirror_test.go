package ciguard

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/pkg/ciscan"
)

func TestDockerHubMirrorHoldsOnThisRepository(t *testing.T) {
	root, err := ciscan.RepoRoot(".")
	require.NoError(t, err)

	problems, err := DockerHubMirrorProblems(root)
	require.NoError(t, err)
	assert.Empty(t, problems)
}

// dockerHubProblems runs the guard over a tree whose one workflow is the given job body.
func dockerHubProblems(t *testing.T, job string) string {
	t.Helper()
	root := t.TempDir()
	path := filepath.Join(root, ".github", "workflows", "ci.yml")
	require.NoError(t, os.MkdirAll(filepath.Dir(path), 0o750))
	require.NoError(t, os.WriteFile(path, []byte("on: push\njobs:\n  test:\n    runs-on: ubuntu-latest\n"+job), 0o600))
	problems, err := DockerHubMirrorProblems(root)
	require.NoError(t, err)

	return strings.Join(problems, "\n")
}

// @scenario "A service container names the mirror's copy of its image"
func TestServiceContainersNameTheMirror(t *testing.T) {
	service := "    services:\n      db:\n        image: IMAGE\n    steps:\n      - run: echo\n"

	for _, image := range []string{"postgres:16", "clickhouse/clickhouse-server:26", "docker.io/library/postgres:16"} {
		assert.Contains(t, dockerHubProblems(t, strings.Replace(service, "IMAGE", image, 1)), `service "db" pulls `+image)
	}
	for _, image := range []string{"mirror.gcr.io/library/postgres:16", "ghcr.io/acme/db:1"} {
		assert.Empty(t, dockerHubProblems(t, strings.Replace(service, "IMAGE", image, 1)))
	}
}

// @scenario "A job container names the mirror's copy of its image"
func TestJobContainersNameTheMirror(t *testing.T) {
	const steps = "    steps:\n      - run: echo\n"
	for name, job := range map[string]string{
		"name":         "    container: IMAGE\n",
		"mapping":      "    container:\n      image: IMAGE\n",
		"matrix entry": "    container: ${{ matrix.target.container || null }}\n    strategy:\n      matrix:\n        target:\n          - { container: \"\" }\n          - { container: IMAGE }\n",
		"matrix list":  "    container: ${{ matrix.image }}\n    strategy:\n      matrix:\n        image: [IMAGE]\n",
	} {
		t.Run(name, func(t *testing.T) {
			assert.Contains(t, dockerHubProblems(t, strings.Replace(job, "IMAGE", "\"alpine:3.19\"", 1)+steps), "the job container pulls alpine:3.19")
			assert.Empty(t, dockerHubProblems(t, strings.Replace(job, "IMAGE", "\"mirror.gcr.io/library/alpine:3.19\"", 1)+steps))
		})
	}
}

// @scenario "A job sends its Docker Hub pulls through the mirror before the first one"
func TestPullsRunAfterTheMirrorAction(t *testing.T) {
	const action = "      - uses: ./head/.github/actions/docker-hub-mirror\n"
	for name, step := range map[string]string{
		"run":            "      - run: docker run -d --name db postgres:16\n",
		"one of two":     "      - run: |\n          docker run -d --name a mirror.gcr.io/library/postgres:16\n          docker run -d \\\n            --name b redis:alpine\n",
		"variable":       "      - run: |\n          image=postgres:16\n          docker pull -q \"$image\"\n",
		"build":          "      - run: docker build -t app .\n",
		"create":         "      - run: docker create --name db postgres:16\n",
		"compose":        "      - run: docker compose -f compose.yml up -d\n",
		"buildx build":   "      - run: docker buildx build -t app .\n",
		"ClickHouse":     "      - run: bash .github/scripts/start-clickhouse-with-storage-policy.sh\n",
		"testcontainers": "      - run: go run ./cmd/packagesuites\n",
	} {
		t.Run(name, func(t *testing.T) {
			assert.Contains(t, dockerHubProblems(t, "    steps:\n"+step+action), "pulls from Docker Hub before ./.github/actions/docker-hub-mirror")
			assert.Empty(t, dockerHubProblems(t, "    steps:\n"+action+step))
		})
	}
	assert.Empty(t, dockerHubProblems(t, "    steps:\n      - run: |\n          pull() { docker pull -q \"$image\"; }\n          docker run -d --name db mirror.gcr.io/library/postgres:16\n"))
	assert.Empty(t, dockerHubProblems(t, "    steps:\n      - run: docker run -d langwatch/langevals:latest\n"))
	assert.Empty(t, dockerHubProblems(t, "    steps:\n      - run: docker buildx imagetools inspect postgres:16\n"))
	assert.Empty(t, dockerHubProblems(t, "    steps:\n      - run: echo '{\"registry-mirrors\":[\"https://mirror.gcr.io\"]}' | sudo tee /etc/docker/daemon.json\n      - run: docker build -t app .\n"))
	assert.NotEmpty(t, dockerHubProblems(t, "    steps:\n      - run: docker run -d langwatch/langevals:1.2\n"))
}

// @scenario "An image builder pulls through the mirror or logs in to Docker Hub"
func TestBuildersPullThroughTheMirror(t *testing.T) {
	steps := "    steps:\n      - uses: ./.github/actions/docker-hub-mirror\n      - uses: docker/setup-buildx-action@v4\n"

	assert.Contains(t, dockerHubProblems(t, steps), "needs a buildkitd-config-inline that names mirror.gcr.io")
	assert.Empty(t, dockerHubProblems(t, steps+"        with:\n          buildkitd-config-inline: |\n            [registry.\"docker.io\"]\n              mirrors = [\"mirror.gcr.io\"]\n"))
	assert.Empty(t, dockerHubProblems(t, steps+"      - uses: docker/login-action@v4\n        with:\n          username: langwatch\n"))
	assert.NotEmpty(t, dockerHubProblems(t, steps+"      - uses: docker/login-action@v4\n        with:\n          registry: ghcr.io\n"))
}
