package releasediff_test

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/tools/releasediff"
)

const (
	packageJSON = "sdks/typescript/package.json"
	source      = "sdks/typescript/src/index.ts"
)

// repository is a git repository whose first commit holds one component at 3.4.0.
type repository struct {
	t    *testing.T
	dir  string
	base string
}

func newRepository(t *testing.T) repository {
	t.Helper()
	repo := repository{t: t, dir: t.TempDir()}
	repo.git("init", "-q")
	repo.write(releasediff.VersionManifest, "{\"sdks/typescript\": \"3.4.0\", \"mcp\": \"1.0.0\"}\n")
	repo.write(packageJSON, "{\n  \"version\": \"3.4.0\",\n  \"zod\": \"4.1.0\"\n}\n")
	repo.write(source, "export const a = 1;\n")
	repo.base = repo.commit()
	return repo
}

func (r repository) git(args ...string) string {
	r.t.Helper()
	args = append([]string{"-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false"}, args...)
	cmd := exec.Command("git", args...)
	cmd.Dir = r.dir
	out, err := cmd.CombinedOutput()
	require.NoError(r.t, err, string(out))
	return string(out)
}

func (r repository) write(file, content string) {
	r.t.Helper()
	full := filepath.Join(r.dir, file)
	require.NoError(r.t, os.MkdirAll(filepath.Dir(full), 0o750))
	require.NoError(r.t, os.WriteFile(full, []byte(content), 0o600))
}

func (r repository) commit() string {
	r.t.Helper()
	r.git("add", "-A")
	r.git("commit", "-qm", "change", "--allow-empty", "--no-verify")
	return r.git("rev-parse", "HEAD")[:40]
}

// release writes what release-please writes for 3.5.0.
func (r repository) release() {
	r.t.Helper()
	r.write(releasediff.VersionManifest, "{\"sdks/typescript\": \"3.5.0\", \"mcp\": \"1.0.0\"}\n")
	r.write(packageJSON, "{\n  \"version\": \"3.5.0\",\n  \"zod\": \"4.1.0\"\n}\n")
	r.write("sdks/typescript/CHANGELOG.md", "# Changelog\n\n## 3.5.0\n")
	r.write("packages/upgrade/releases/3.5.0.json", "{\"steps\": []}\n")
}

func (r repository) beyond() []string {
	r.t.Helper()
	changes, err := releasediff.Repository(r.dir).Read(context.Background(), r.base, r.commit())
	require.NoError(r.t, err)
	require.NotEmpty(r.t, changes)
	beyond, err := releasediff.Beyond(changes)
	require.NoError(r.t, err)
	return beyond
}

// @scenario "Released versions, changelogs and the upgrade manifest make a release"
func TestAReleaseChangesNothingElse(t *testing.T) {
	repo := newRepository(t)
	repo.release()

	assert.Empty(t, repo.beyond())
}

// @scenario "A release pull request that changes anything else runs every job"
func TestAnythingBesideAReleaseIsNamed(t *testing.T) {
	cases := map[string]struct {
		change func(repository)
		want   string
	}{
		"a line of code": {
			change: func(r repository) { r.write(source, "export const a = 2;\n") },
			want:   source + ": line 1 changes more than a released version",
		},
		"a line beside the version": {
			change: func(r repository) {
				r.write(packageJSON, "{\n  \"version\": \"3.5.0\",\n  \"postinstall\": \"x\",\n  \"zod\": \"4.1.0\"\n}\n")
			},
			want: packageJSON + ": lines added or removed",
		},
		"a version the manifest does not move": {
			change: func(r repository) {
				r.write(packageJSON, "{\n  \"version\": \"3.5.0\",\n  \"zod\": \"4.2.0\"\n}\n")
			},
			want: packageJSON + ": line 3 changes more than a released version",
		},
		"more on the line of the version": {
			change: func(r repository) {
				r.write(packageJSON, "{\n  \"version\": \"3.5.0\", \"main\": \"x\",\n  \"zod\": \"4.1.0\"\n}\n")
			},
			want: packageJSON + ": line 2 changes more than a released version",
		},
		"an added file": {
			change: func(r repository) { r.write("sdks/typescript/src/new.ts", "") },
			want:   "sdks/typescript/src/new.ts: added",
		},
		"the upgrade manifest of another version": {
			change: func(r repository) { r.write("packages/upgrade/releases/3.6.0.json", "{}\n") },
			want:   "packages/upgrade/releases/3.6.0.json: added",
		},
		"a deleted file": {
			change: func(r repository) { require.NoError(r.t, os.Remove(filepath.Join(r.dir, source))) },
			want:   source + ": deleted, or not a regular file",
		},
		"an executable file": {
			change: func(r repository) {
				require.NoError(r.t, os.Chmod(filepath.Join(r.dir, source), 0o700)) //nolint:gosec // G302: the mode under test
			},
			want: source + ": deleted, or not a regular file",
		},
		"a changelog that is a link": {
			change: func(r repository) {
				require.NoError(r.t, os.Symlink("../src", filepath.Join(r.dir, filepath.Dir(source), "CHANGELOG.md")))
			},
			want: "sdks/typescript/src/CHANGELOG.md: deleted, or not a regular file",
		},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			repo := newRepository(t)
			repo.release()
			tc.change(repo)

			assert.Equal(t, []string{tc.want}, repo.beyond())
		})
	}
}

// @scenario "A release check that gives no answer runs every job"
func TestAReleaseThatCannotBeReadIsAnError(t *testing.T) {
	repo := newRepository(t)
	_, err := releasediff.Repository(repo.dir).Read(context.Background(), repo.base, "0000000000000000000000000000000000000001")
	require.Error(t, err)

	repo.write(releasediff.VersionManifest, "not json\n")
	changes, err := releasediff.Repository(repo.dir).Read(context.Background(), repo.base, repo.commit())
	require.NoError(t, err)
	_, err = releasediff.Beyond(changes)
	require.Error(t, err)
}
