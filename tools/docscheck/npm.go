package docscheck

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"path/filepath"
	"strings"
	"time"
)

// StalePublished names each published list whose version is not the one npm
// serves as latest: after a release, the docs check would read an old list.
func StalePublished(root string, paths SurfacePaths, latest func(pkg string) (string, error)) ([]string, error) {
	lists := []struct{ pkg, path string }{
		{"langwatch", paths.CLIPublished},
		{"@langwatch/mcp-server", paths.MCPPublished},
	}
	var stale []string
	for _, list := range lists {
		var published struct {
			Version string `json:"version"`
		}
		if err := readJSON(filepath.Join(root, list.path), &published); err != nil {
			return nil, err
		}
		onNpm, err := latest(list.pkg)
		if err != nil {
			return nil, err
		}
		if published.Version != onNpm {
			stale = append(stale, fmt.Sprintf(
				"%s is for %s %s, npm has %s. Write it again from the release (specs/ci/docs-commands-check.feature).",
				list.path, list.pkg, published.Version, onNpm))
		}
	}
	return stale, nil
}

// NpmLatest asks the npm registry for the version a package's latest tag points at.
func NpmLatest(pkg string) (string, error) {
	client := http.Client{Timeout: 30 * time.Second}
	url := "https://registry.npmjs.org/" + strings.Replace(pkg, "/", "%2f", 1) + "/latest"
	response, err := client.Get(url) //nolint:noctx // one request from a CLI with a timeout
	if err != nil {
		return "", fmt.Errorf("ask npm for %s: %w", pkg, err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return "", fmt.Errorf("ask npm for %s: status %d", pkg, response.StatusCode)
	}
	body, err := io.ReadAll(response.Body)
	if err != nil {
		return "", fmt.Errorf("read npm's answer for %s: %w", pkg, err)
	}
	var latest struct {
		Version string `json:"version"`
	}
	if err := json.Unmarshal(body, &latest); err != nil {
		return "", fmt.Errorf("read npm's answer for %s: %w", pkg, err)
	}
	return latest.Version, nil
}
