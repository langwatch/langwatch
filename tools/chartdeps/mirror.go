package chartdeps

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"time"

	"gopkg.in/yaml.v3"
)

// Mirror serves cached archives on loopback and writes the helm repository
// config and index cache that point the chart's repositories at it.
type Mirror struct {
	Dir    string
	server *http.Server
}

// StartMirror listens on 127.0.0.1 and lays out, under dir, a repositories.yaml
// naming each dependency's repository by its own URL (helm matches a
// dependency to a repository by URL) and an index whose single entry per
// dependency is served by the mirror.
func StartMirror(ctx context.Context, dir string, cached []Cached) (*Mirror, error) {
	var lc net.ListenConfig
	listener, err := lc.Listen(ctx, "tcp", "127.0.0.1:0")
	if err != nil {
		return nil, err
	}
	base := "http://" + listener.Addr().String()
	if err := writeRepositories(dir, base, cached); err != nil {
		_ = listener.Close()
		return nil, err
	}
	files := http.NewServeMux()
	served := map[string]bool{}
	for _, c := range cached {
		// Aliased entries of one chart share an archive and a route.
		if served[c.CachePath()] {
			continue
		}
		served[c.CachePath()] = true
		archive := c.Path
		files.HandleFunc("/"+c.CachePath(), func(w http.ResponseWriter, r *http.Request) { http.ServeFile(w, r, archive) })
	}
	m := &Mirror{Dir: dir, server: &http.Server{Handler: files, ReadHeaderTimeout: 10 * time.Second}}
	go func() {
		if err := m.server.Serve(listener); err != nil && !errors.Is(err, http.ErrServerClosed) {
			fmt.Fprintln(os.Stderr, "chartdeps: mirror:", err)
		}
	}()
	return m, nil
}

// Close stops the mirror.
func (m *Mirror) Close() error { return m.server.Shutdown(context.Background()) }

// Env is the helm environment that reads the mirror's repositories and index.
func (m *Mirror) Env() []string {
	return []string{
		"HELM_REPOSITORY_CONFIG=" + filepath.Join(m.Dir, "repositories.yaml"),
		"HELM_REPOSITORY_CACHE=" + filepath.Join(m.Dir, "repository"),
	}
}

type repoEntry struct {
	Name string `yaml:"name"`
	URL  string `yaml:"url"`
}

type mirrorVersion struct {
	APIVersion string   `yaml:"apiVersion"`
	Name       string   `yaml:"name"`
	Version    string   `yaml:"version"`
	URLs       []string `yaml:"urls"`
	Digest     string   `yaml:"digest"`
}

func writeRepositories(dir, base string, cached []Cached) error {
	indexes := map[string]map[string][]mirrorVersion{}
	names := map[string]string{}
	var repos []repoEntry
	for _, c := range cached {
		name, seen := names[c.Repository]
		if !seen {
			name = "mirror" + strconv.Itoa(len(names))
			names[c.Repository] = name
			repos = append(repos, repoEntry{Name: name, URL: c.Repository})
			indexes[name] = map[string][]mirrorVersion{}
		}
		if slices.ContainsFunc(indexes[name][c.Name], func(v mirrorVersion) bool { return v.Version == c.Version }) {
			continue
		}
		indexes[name][c.Name] = append(indexes[name][c.Name], mirrorVersion{
			APIVersion: c.APIVersion, Name: c.Name, Version: c.Version,
			URLs: []string{base + "/" + c.CachePath()}, Digest: c.Digest,
		})
	}
	if err := writeYAML(filepath.Join(dir, "repositories.yaml"), map[string]any{"apiVersion": "", "repositories": repos}); err != nil {
		return err
	}
	for name, entries := range indexes {
		index := map[string]any{"apiVersion": "v1", "entries": entries}
		if err := writeYAML(filepath.Join(dir, "repository", name+"-index.yaml"), index); err != nil {
			return err
		}
	}
	return nil
}

func writeYAML(target string, value any) error {
	raw, err := yaml.Marshal(value)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(target), 0o750); err != nil {
		return err
	}
	return os.WriteFile(target, raw, 0o600)
}

// HelmBuild runs `helm dependency build --skip-refresh` in chartDir against
// the mirror, so the only network helm sees is loopback. helm still writes
// Chart.lock and checks the archives' digests against the index.
func (m *Mirror) HelmBuild(ctx context.Context, chartDir string, out io.Writer) error {
	cmd := exec.CommandContext(ctx, "helm", "dependency", "build", "--skip-refresh", ".")
	cmd.Dir = chartDir
	cmd.Env = append(os.Environ(), m.Env()...)
	cmd.Stdout = out
	cmd.Stderr = out
	return cmd.Run()
}
