package packagesuites

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

// ScriptsFor picks the scripts the gate runs. test:unit wins over test, the same suite under
// two names; the integration and browser scripts are extra lanes, never alternatives.
func ScriptsFor(scripts map[string]any) []string {
	declared := func(name string) bool { s, ok := scripts[name].(string); return ok && s != "" }
	var chosen []string
	if declared("test:unit") {
		chosen = append(chosen, "test:unit")
	} else if declared("test") {
		chosen = append(chosen, "test")
	}
	for _, lane := range []string{"test:integration", "test:browser"} {
		if declared(lane) {
			chosen = append(chosen, lane)
		}
	}
	return chosen
}

// RegisterEntry is one line of the excluded register.
type RegisterEntry struct{ Name, Reason string }

// ParseRegister reads the excluded register: `<package>  # <reason>` per line, the reason
// mandatory, because an unexplained entry stops being reviewable.
func ParseRegister(source, file string) ([]RegisterEntry, []string) {
	var entries []RegisterEntry
	var errs []string
	for index, raw := range strings.Split(source, "\n") {
		line := strings.TrimSpace(raw)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		name, reason, _ := strings.Cut(line, "#")
		name, reason = strings.TrimSpace(name), strings.TrimSpace(reason)
		if name == "" || reason == "" {
			errs = append(errs, fmt.Sprintf("::error file=%s,line=%d::'%s' is not '<package>  # why it is here'.", file, index+1, line))
			continue
		}
		entries = append(entries, RegisterEntry{Name: name, Reason: reason})
	}
	return entries, errs
}

// StaleEntries names register entries for packages the workspace no longer has.
func StaleEntries(entries []RegisterEntry, discovered []string) []string {
	var stale []string
	for _, entry := range entries {
		if !slices.Contains(discovered, entry.Name) {
			stale = append(stale, entry.Name)
		}
	}
	return stale
}

// PnpmProject is one entry of `pnpm list --recursive --depth -1 --json`.
type PnpmProject struct {
	Name string `json:"name"`
	Path string `json:"path"`
}

// Discover reads each project's manifest and keeps those that declare a suite, sorted by name.
func Discover(projects []PnpmProject, root string) ([]Package, error) {
	rootAbs, _ := filepath.Abs(root)
	var found []Package
	for _, project := range projects {
		pkg, err := discoverOne(project, root, rootAbs)
		if err != nil {
			return nil, err
		}
		if pkg != nil {
			found = append(found, *pkg)
		}
	}
	slices.SortStableFunc(found, func(a, b Package) int { return compareNames(a.Name, b.Name) })
	return found, nil
}

func discoverOne(project PnpmProject, root, rootAbs string) (*Package, error) {
	if project.Path == "" || project.Name == "" {
		return nil, nil
	}
	if abs, _ := filepath.Abs(project.Path); abs == rootAbs {
		return nil, nil
	}
	scripts, err := manifestScripts(filepath.Join(project.Path, "package.json"))
	if err != nil || scripts == nil {
		return nil, err
	}
	chosen := ScriptsFor(scripts)
	if len(chosen) == 0 {
		return nil, nil
	}
	dir, err := filepath.Rel(root, project.Path)
	if err != nil {
		return nil, err
	}
	return &Package{Name: project.Name, Dir: dir, Scripts: chosen}, nil
}

// manifestScripts is the manifest's scripts, nil when there is no manifest.
func manifestScripts(path string) (map[string]any, error) {
	data, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var manifest struct {
		Scripts map[string]any `json:"scripts"`
	}
	if err := json.Unmarshal(data, &manifest); err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	if manifest.Scripts == nil {
		return map[string]any{}, nil
	}
	return manifest.Scripts, nil
}

// ManifestScript is the body of one script in a package's manifest, empty when absent.
func ManifestScript(root string, pkg *Package, script string) string {
	scripts, _ := manifestScripts(filepath.Join(root, pkg.Dir, "package.json"))
	body, _ := scripts[script].(string)
	return body
}
