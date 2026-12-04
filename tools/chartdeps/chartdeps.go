// Package chartdeps builds a chart's dependencies with helm while keeping helm
// off the network: remote subcharts come from a local cache, filled on a miss
// by a bounded-retry download checked against the repository index digest,
// and helm reads them from a loopback mirror.
//
// Spec: specs/ci/helm-subchart-cache.feature
package chartdeps

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"strings"
	"time"

	"gopkg.in/yaml.v3"
)

// Dependency is one entry of a Chart.yaml dependencies list.
type Dependency struct {
	Name       string `yaml:"name"`
	Version    string `yaml:"version"`
	Repository string `yaml:"repository"`
}

// File is the cached archive name, the one helm itself writes into charts/.
func (d Dependency) File() string { return d.Name + "-" + d.Version + ".tgz" }

// CachePath is the archive's path relative to the cache, under a directory
// per repository URL, so the same name and version from another repository
// is a miss.
func (d Dependency) CachePath() string {
	return path.Join(sha256Hex([]byte(d.Repository))[:16], d.File())
}

// RemoteDependencies returns the chart's dependencies served from an http(s)
// chart repository; file:// subcharts and OCI references are left to helm.
func RemoteDependencies(chartDir string) ([]Dependency, error) {
	raw, err := os.ReadFile(filepath.Join(chartDir, "Chart.yaml"))
	if err != nil {
		return nil, err
	}
	var chart struct {
		Dependencies []Dependency `yaml:"dependencies"`
	}
	if err := yaml.Unmarshal(raw, &chart); err != nil {
		return nil, fmt.Errorf("parse Chart.yaml: %w", err)
	}
	var remote []Dependency
	for _, dep := range chart.Dependencies {
		if strings.HasPrefix(dep.Repository, "https://") || strings.HasPrefix(dep.Repository, "http://") {
			remote = append(remote, dep)
		}
	}
	return remote, nil
}

// Fetcher downloads with a bounded number of attempts.
type Fetcher struct {
	Client   *http.Client
	Attempts int
	Backoff  time.Duration
	Log      io.Writer
}

// Get returns the body of url, retrying any transport error or non-2xx answer
// (GitHub's release CDN has answered "618 jwt:expired") up to Attempts times.
func (f Fetcher) Get(ctx context.Context, rawURL string) ([]byte, error) {
	var lastErr error
	wait := f.Backoff
	for attempt := 1; attempt <= f.Attempts; attempt++ {
		body, err := f.once(ctx, rawURL)
		if err == nil {
			return body, nil
		}
		lastErr = err
		if attempt < f.Attempts {
			fmt.Fprintf(f.Log, "chartdeps: attempt %d/%d for %s failed: %v; retrying in %s\n", attempt, f.Attempts, rawURL, err, wait)
			time.Sleep(wait)
			wait *= 2
		}
	}
	return nil, fmt.Errorf("%s: %d attempts failed, last: %w", rawURL, f.Attempts, lastErr)
}

func (f Fetcher) once(ctx context.Context, rawURL string) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return nil, err
	}
	resp, err := f.Client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode > 299 {
		snippet, _ := io.ReadAll(io.LimitReader(resp.Body, 200))
		return nil, fmt.Errorf("status %d: %s", resp.StatusCode, strings.TrimSpace(string(snippet)))
	}
	return io.ReadAll(resp.Body)
}

// Cached is a subchart archive in the cache, with the metadata helm's index needs.
type Cached struct {
	Dependency
	Path       string
	Digest     string
	APIVersion string
}

// Ensure returns dep from cacheDir, downloading it on a miss. A hit is an
// archive whose sha256 matches the digest recorded beside it when it was
// downloaded; a miss resolves the archive through the repository index and
// refuses one whose sha256 differs from the index digest.
func (f Fetcher) Ensure(ctx context.Context, cacheDir string, dep Dependency) (Cached, error) {
	archive := filepath.Join(cacheDir, filepath.FromSlash(dep.CachePath()))
	if cached, err := load(archive, dep); err == nil {
		fmt.Fprintf(f.Log, "chartdeps: %s from the cache\n", dep.File())
		return cached, nil
	}
	chartURL, digest, err := resolve(ctx, dep, f)
	if err != nil {
		return Cached{}, err
	}
	body, err := f.Get(ctx, chartURL)
	if err != nil {
		return Cached{}, err
	}
	if got := sha256Hex(body); got != digest {
		return Cached{}, fmt.Errorf("%s: sha256 %s does not match the index digest %s", chartURL, got, digest)
	}
	if err := store(archive, body, digest); err != nil {
		return Cached{}, err
	}
	fmt.Fprintf(f.Log, "chartdeps: %s downloaded and cached\n", dep.File())
	return load(archive, dep)
}

func load(archive string, dep Dependency) (Cached, error) {
	recorded, err := os.ReadFile(archive + ".sha256")
	if err != nil {
		return Cached{}, err
	}
	body, err := os.ReadFile(archive)
	if err != nil {
		return Cached{}, err
	}
	digest := strings.TrimSpace(string(recorded))
	if sha256Hex(body) != digest {
		return Cached{}, fmt.Errorf("%s: sha256 differs from the recorded digest", archive)
	}
	apiVersion, err := chartAPIVersion(body, dep)
	if err != nil {
		return Cached{}, err
	}
	return Cached{Dependency: dep, Path: archive, Digest: digest, APIVersion: apiVersion}, nil
}

// store writes the archive and its digest through temporary files, digest
// last, so an interrupted write never reads back as a hit.
func store(archive string, body []byte, digest string) error {
	if err := os.MkdirAll(filepath.Dir(archive), 0o750); err != nil {
		return err
	}
	if err := writeAtomic(archive, body); err != nil {
		return err
	}
	return writeAtomic(archive+".sha256", []byte(digest+"\n"))
}

// writeAtomic writes through a temporary file of its own, so two runs sharing
// the cache can fill the same entry at once.
func writeAtomic(target string, body []byte) error {
	tmp, err := os.CreateTemp(filepath.Dir(target), filepath.Base(target)+".*.tmp")
	if err != nil {
		return err
	}
	_, writeErr := tmp.Write(body)
	closeErr := tmp.Close()
	if err := errors.Join(writeErr, closeErr); err != nil {
		_ = os.Remove(tmp.Name())
		return err
	}
	if err := os.Rename(tmp.Name(), target); err != nil {
		_ = os.Remove(tmp.Name())
		return err
	}
	return nil
}

type indexEntry struct {
	Version string   `yaml:"version"`
	URLs    []string `yaml:"urls"`
	Digest  string   `yaml:"digest"`
}

// resolve finds the archive URL and digest of dep in its repository index.
func resolve(ctx context.Context, dep Dependency, fetch Fetcher) (chartURL, digest string, err error) {
	repo := strings.TrimSuffix(dep.Repository, "/")
	raw, err := fetch.Get(ctx, repo+"/index.yaml")
	if err != nil {
		return "", "", err
	}
	var index struct {
		Entries map[string][]indexEntry `yaml:"entries"`
	}
	if err := yaml.Unmarshal(raw, &index); err != nil {
		return "", "", fmt.Errorf("parse %s/index.yaml: %w", repo, err)
	}
	for _, entry := range index.Entries[dep.Name] {
		if entry.Version == dep.Version {
			return entryURL(repo, entry, dep)
		}
	}
	return "", "", fmt.Errorf("%s %s is not in %s/index.yaml", dep.Name, dep.Version, repo)
}

func entryURL(repo string, entry indexEntry, dep Dependency) (string, string, error) {
	if len(entry.URLs) == 0 || entry.Digest == "" {
		return "", "", fmt.Errorf("%s %s: the index entry has no URL or no digest", dep.Name, dep.Version)
	}
	base, err := url.Parse(repo + "/")
	if err != nil {
		return "", "", err
	}
	ref, err := url.Parse(entry.URLs[0])
	if err != nil {
		return "", "", err
	}
	return base.ResolveReference(ref).String(), strings.TrimPrefix(entry.Digest, "sha256:"), nil
}

// chartAPIVersion reads the apiVersion from the archive's own Chart.yaml, and
// checks the archive holds the chart and version it is named after.
func chartAPIVersion(body []byte, dep Dependency) (string, error) {
	raw, err := chartYAML(body, dep.Name)
	if err != nil {
		return "", err
	}
	var meta struct {
		APIVersion string `yaml:"apiVersion"`
		Name       string `yaml:"name"`
		Version    string `yaml:"version"`
	}
	if err := yaml.Unmarshal(raw, &meta); err != nil {
		return "", fmt.Errorf("%s: parse Chart.yaml: %w", dep.File(), err)
	}
	if meta.Name != dep.Name || meta.Version != dep.Version {
		return "", fmt.Errorf("%s holds %s %s", dep.File(), meta.Name, meta.Version)
	}
	return meta.APIVersion, nil
}

func chartYAML(body []byte, name string) ([]byte, error) {
	gz, err := gzip.NewReader(bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	tr := tar.NewReader(gz)
	want := path.Join(name, "Chart.yaml")
	for {
		header, err := tr.Next()
		if errors.Is(err, io.EOF) {
			return nil, fmt.Errorf("no %s in the archive", want)
		}
		if err != nil {
			return nil, err
		}
		if path.Clean(header.Name) == want {
			return io.ReadAll(io.LimitReader(tr, 1<<20))
		}
	}
}

func sha256Hex(body []byte) string {
	sum := sha256.Sum256(body)
	return hex.EncodeToString(sum[:])
}
