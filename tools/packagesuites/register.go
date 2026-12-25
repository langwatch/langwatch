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
// two names; the integration and browser scripts are extra lanes, never alternatives. A
// test:integration:<name> script is a second integration run of its package.
func ScriptsFor(scripts map[string]any) []string {
	declared := func(name string) bool { s, ok := scripts[name].(string); return ok && s != "" }
	var chosen []string
	if declared("test:unit") {
		chosen = append(chosen, "test:unit")
	} else if declared("test") {
		chosen = append(chosen, "test")
	}
	var integration []string
	for name := range scripts {
		if LaneOf(name) == laneIntegration && declared(name) {
			integration = append(integration, name)
		}
	}
	slices.Sort(integration)
	chosen = append(chosen, integration...)
	if declared(browserScript) {
		chosen = append(chosen, browserScript)
	}
	return chosen
}

// RegisterEntry is one line of the excluded register: scripts of a package another job runs.
type RegisterEntry struct {
	Name    string
	Scripts []string
	Reason  string
}

const registerShape = "<package>  <script> [<script>]  # which job runs it"

// ParseRegister reads the excluded register. The scripts are named one by one, so a script
// no job runs is never covered by an entry written for another one.
func ParseRegister(source, file string) ([]RegisterEntry, []string) {
	lines, errs := parseReasoned(source, file, registerShape)
	var entries []RegisterEntry
	for _, line := range lines {
		words := strings.Fields(line.subject)
		if len(words) < 2 {
			errs = append(errs, malformedLine(line, file, registerShape))
			continue
		}
		entries = append(entries, RegisterEntry{Name: words[0], Scripts: words[1:], Reason: line.reason})
	}
	return entries, errs
}

// reasonedLine is one `<subject>  # <reason>` line of a register.
type reasonedLine struct {
	subject, reason, text string
	number                int
}

// parseReasoned reads a register whose every line carries its reason: an unexplained entry
// stops being reviewable.
func parseReasoned(source, file, shape string) ([]reasonedLine, []string) {
	var lines []reasonedLine
	var errs []string
	for index, raw := range strings.Split(source, "\n") {
		text := strings.TrimSpace(raw)
		if text == "" || strings.HasPrefix(text, "#") {
			continue
		}
		subject, reason, _ := strings.Cut(text, "#")
		line := reasonedLine{subject: strings.TrimSpace(subject), reason: strings.TrimSpace(reason), text: text, number: index + 1}
		if line.subject == "" || line.reason == "" {
			errs = append(errs, malformedLine(line, file, shape))
			continue
		}
		lines = append(lines, line)
	}
	return lines, errs
}

func malformedLine(line reasonedLine, file, shape string) string {
	return fmt.Sprintf("::error file=%s,line=%d::'%s' is not '%s'.", file, line.number, line.text, shape)
}

// StaleEntries names what the register excludes that the gate would not run: a package the
// workspace no longer has, or a script its manifest no longer declares.
func StaleEntries(entries []RegisterEntry, discovered []Package) []string {
	var stale []string
	for _, entry := range entries {
		pkg := findPackage(discovered, entry.Name)
		if pkg == nil {
			stale = append(stale, entry.Name)
			continue
		}
		for _, script := range entry.Scripts {
			if !slices.Contains(pkg.Scripts, script) {
				stale = append(stale, entry.Name+" "+script)
			}
		}
	}
	return stale
}

// Exclude leaves each entry's scripts out of its package. A package with no script left is in
// the returned map with its reason; the others run what is left.
func Exclude(discovered []Package, entries []RegisterEntry) map[string]string {
	excluded := map[string]string{}
	for _, entry := range entries {
		pkg := findPackage(discovered, entry.Name)
		if pkg == nil {
			continue
		}
		left := slices.DeleteFunc(slices.Clone(pkg.Scripts), func(script string) bool {
			return slices.Contains(entry.Scripts, script)
		})
		if len(left) == 0 {
			excluded[entry.Name] = entry.Reason
			continue
		}
		pkg.Scripts = left
	}
	return excluded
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
