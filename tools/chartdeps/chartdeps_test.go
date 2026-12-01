package chartdeps

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"sync/atomic"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// chartArchive builds a minimal chart archive named name-version.tgz.
func chartArchive(t *testing.T, name, version string) []byte {
	t.Helper()
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	files := map[string]string{
		name + "/Chart.yaml":            fmt.Sprintf("apiVersion: v2\nname: %s\nversion: %s\n", name, version),
		name + "/templates/config.yaml": "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: " + name + "\n",
	}
	for path, body := range files {
		require.NoError(t, tw.WriteHeader(&tar.Header{Name: path, Mode: 0o644, Size: int64(len(body))}))
		_, err := tw.Write([]byte(body))
		require.NoError(t, err)
	}
	require.NoError(t, tw.Close())
	require.NoError(t, gz.Close())
	return buf.Bytes()
}

// fakeRepo serves index.yaml and one archive; failures makes the archive
// answer 618 that many times first, as GitHub's release CDN did.
type fakeRepo struct {
	server   *httptest.Server
	archive  []byte
	digest   string
	failures int32
	hits     atomic.Int32
}

func newFakeRepo(t *testing.T, failures int32) *fakeRepo {
	t.Helper()
	repo := &fakeRepo{archive: chartArchive(t, "sub", "1.2.3"), failures: failures}
	repo.digest = sha256Hex(repo.archive)
	mux := http.NewServeMux()
	mux.HandleFunc("/index.yaml", func(w http.ResponseWriter, _ *http.Request) {
		fmt.Fprintf(w, "apiVersion: v1\nentries:\n  sub:\n  - name: sub\n    version: 1.2.3\n    urls: [releases/sub-1.2.3.tgz]\n    digest: %s\n  - name: sub\n    version: 1.0.0\n    urls: [releases/sub-1.0.0.tgz]\n    digest: 00\n", repo.digest)
	})
	mux.HandleFunc("/releases/sub-1.2.3.tgz", func(w http.ResponseWriter, _ *http.Request) {
		if repo.hits.Add(1) <= repo.failures {
			w.WriteHeader(618)
			_, _ = io.WriteString(w, "jwt:expired")
			return
		}
		_, _ = w.Write(repo.archive)
	})
	repo.server = httptest.NewServer(mux)
	t.Cleanup(repo.server.Close)
	return repo
}

func (r *fakeRepo) dep() Dependency {
	return Dependency{Name: "sub", Version: "1.2.3", Repository: r.server.URL}
}

func testFetcher() Fetcher {
	return Fetcher{Client: http.DefaultClient, Attempts: 3, Backoff: 0, Log: io.Discard}
}

func TestRemoteDependenciesKeepsOnlyRepositoryCharts(t *testing.T) {
	dir := t.TempDir()
	chart := "apiVersion: v2\nname: top\nversion: 0.1.0\ndependencies:\n" +
		"  - {name: prometheus, version: 25.27.0, repository: https://example.test/charts}\n" +
		"  - {name: leaf, version: '>= 0.0.0', repository: file://../leaf}\n" +
		"  - {name: oci, version: 1.0.0, repository: oci://example.test/charts}\n"
	require.NoError(t, os.WriteFile(filepath.Join(dir, "Chart.yaml"), []byte(chart), 0o600))

	deps, err := RemoteDependencies(dir)

	require.NoError(t, err)
	assert.Equal(t, []Dependency{{Name: "prometheus", Version: "25.27.0", Repository: "https://example.test/charts"}}, deps)
}

// @scenario "A cold cache downloads the subchart once, checks it and caches it"
func TestEnsureDownloadsOnAMissAndReadsTheCacheAfter(t *testing.T) {
	repo := newFakeRepo(t, 0)
	cache := t.TempDir()

	first, err := testFetcher().Ensure(t.Context(), cache, repo.dep())
	require.NoError(t, err)
	assert.Equal(t, repo.digest, first.Digest)
	assert.Equal(t, "v2", first.APIVersion)

	repo.server.Close()
	second, err := testFetcher().Ensure(t.Context(), cache, repo.dep())
	require.NoError(t, err, "a cache hit must not touch the network")
	assert.Equal(t, first, second)
	assert.Equal(t, int32(1), repo.hits.Load())
}

// @scenario "A failed download is retried a bounded number of times"
func TestEnsureRetriesAFailedDownload(t *testing.T) {
	repo := newFakeRepo(t, 2)

	cached, err := testFetcher().Ensure(t.Context(), t.TempDir(), repo.dep())

	require.NoError(t, err)
	assert.Equal(t, repo.digest, cached.Digest)
	assert.Equal(t, int32(3), repo.hits.Load())
}

// @scenario "A failed download is retried a bounded number of times"
func TestEnsureGivesUpAfterTheAttemptBound(t *testing.T) {
	repo := newFakeRepo(t, 100)
	cache := t.TempDir()

	_, err := testFetcher().Ensure(t.Context(), cache, repo.dep())

	require.Error(t, err)
	assert.Contains(t, err.Error(), "3 attempts failed")
	assert.Contains(t, err.Error(), "618")
	assert.Equal(t, int32(3), repo.hits.Load())
	assert.NoFileExists(t, filepath.Join(cache, filepath.FromSlash(repo.dep().CachePath())))
}

// @scenario "A damaged or mismatched archive is never used"
func TestEnsureRefusesAnArchiveThatDiffersFromTheIndexDigest(t *testing.T) {
	repo := newFakeRepo(t, 0)
	repo.digest = sha256Hex([]byte("another archive"))
	cache := t.TempDir()

	_, err := testFetcher().Ensure(t.Context(), cache, repo.dep())

	require.Error(t, err)
	assert.Contains(t, err.Error(), "does not match the index digest")
	assert.NoFileExists(t, filepath.Join(cache, filepath.FromSlash(repo.dep().CachePath())))
}

// @scenario "A damaged or mismatched archive is never used"
func TestEnsureDownloadsAgainWhenTheCachedArchiveIsDamaged(t *testing.T) {
	repo := newFakeRepo(t, 0)
	cache := t.TempDir()
	_, err := testFetcher().Ensure(t.Context(), cache, repo.dep())
	require.NoError(t, err)
	require.NoError(t, os.WriteFile(filepath.Join(cache, filepath.FromSlash(repo.dep().CachePath())), []byte("half a download"), 0o600))

	cached, err := testFetcher().Ensure(t.Context(), cache, repo.dep())

	require.NoError(t, err)
	assert.Equal(t, repo.digest, cached.Digest)
	assert.Equal(t, int32(2), repo.hits.Load())
}

func TestEnsureMissesForTheSameChartFromAnotherRepository(t *testing.T) {
	repo := newFakeRepo(t, 0)
	cache := t.TempDir()
	_, err := testFetcher().Ensure(t.Context(), cache, repo.dep())
	require.NoError(t, err)
	moved := repo.dep()
	moved.Repository = "http://127.0.0.1:1/charts"

	_, err = testFetcher().Ensure(t.Context(), cache, moved)

	require.Error(t, err, "an archive cached from another repository must not count as a hit")
}

func TestEnsureFailsForAVersionTheIndexLacks(t *testing.T) {
	repo := newFakeRepo(t, 0)
	dep := repo.dep()
	dep.Version = "9.9.9"

	_, err := testFetcher().Ensure(t.Context(), t.TempDir(), dep)

	require.Error(t, err)
	assert.Contains(t, err.Error(), "sub 9.9.9 is not in")
}

// TestHelmBuildsFromTheMirrorWithTheRepositoryDown runs the real helm with the
// upstream repository closed, so helm can only have read the mirror.
//
// @scenario "A warm cache builds the dependencies without the network"
func TestHelmBuildsFromTheMirrorWithTheRepositoryDown(t *testing.T) {
	if _, err := exec.LookPath("helm"); err != nil {
		t.Skip("helm is not installed")
	}
	repo := newFakeRepo(t, 0)
	cache := t.TempDir()
	cached, err := testFetcher().Ensure(t.Context(), cache, repo.dep())
	require.NoError(t, err)
	repo.server.Close()

	chartDir := t.TempDir()
	chart := fmt.Sprintf("apiVersion: v2\nname: top\nversion: 0.1.0\ndependencies:\n  - {name: sub, version: 1.2.3, repository: %q}\n", repo.dep().Repository)
	require.NoError(t, os.WriteFile(filepath.Join(chartDir, "Chart.yaml"), []byte(chart), 0o600))
	mirror, err := StartMirror(t.Context(), t.TempDir(), []Cached{cached})
	require.NoError(t, err)
	t.Cleanup(func() { _ = mirror.Close() })

	var out bytes.Buffer
	require.NoError(t, mirror.HelmBuild(t.Context(), chartDir, &out), out.String())

	built, err := os.ReadFile(filepath.Join(chartDir, "charts", "sub-1.2.3.tgz"))
	require.NoError(t, err)
	assert.Equal(t, repo.archive, built)
	assert.FileExists(t, filepath.Join(chartDir, "Chart.lock"))
}
