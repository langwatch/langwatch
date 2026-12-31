package packagesuites

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
)

// Nx's affected list takes in every dependant of a package that a change touches in any way: its
// tests, its lint inputs, a file its tests read. Reached keeps the ones whose suites the change
// can reach. Spec: specs/ci/package-suites-reach.feature

// Graph is the part of the Nx project graph the reach is computed from.
type Graph struct {
	roots map[string]string
	// dependants are each project's direct dependants.
	dependants map[string][]string
	// runtime is what a project's dependants run of it, their test key's part of it.
	runtime map[string]*fileSet
	// testReads are the files outside its package a project's own tests read.
	testReads map[string]*fileSet
	// generates are the outside inputs of targets that write what dependants then run.
	generates map[string][]*fileSet
	// exportsTests are projects that export a file of their tests, which dependants import.
	exportsTests map[string]bool
	shared       *fileSet
}

type nxNode struct {
	Data struct {
		Root        string                       `json:"root"`
		NamedInputs map[string][]json.RawMessage `json:"namedInputs"`
		Targets     map[string]struct {
			Inputs []json.RawMessage `json:"inputs"`
		} `json:"targets"`
	} `json:"data"`
}

type nxGraph struct {
	Graph struct {
		Nodes        map[string]nxNode `json:"nodes"`
		Dependencies map[string][]struct {
			Target string `json:"target"`
		} `json:"dependencies"`
	} `json:"graph"`
}

type nxConfig struct {
	NamedInputs map[string][]json.RawMessage `json:"namedInputs"`
}

// onlyReads are the targets whose result no other package runs.
var onlyReads = regexp.MustCompile(`^(lint|typecheck|test)(:|$)`)

// everywhere are the root files whose reach only Nx knows, which it works out per package.
var everywhere = regexp.MustCompile(`^(package\.json|pnpm-lock\.yaml|\.npmrc|\.nvmrc|\.node-version|\.nxignore|patches/.*)$`)

var testFile = regexp.MustCompile(`\.(test|spec|stories)\.[a-z]+$`)

var testSupport = regexp.MustCompile(`(^|/)(__tests__|__fixtures__)/`)

// ReadGraph reads `nx graph --file` output beside the workspace's nx.json and manifests.
func ReadGraph(root, graphFile string) (*Graph, error) {
	var exported nxGraph
	if err := readJSON(graphFile, &exported); err != nil {
		return nil, err
	}
	var config nxConfig
	if err := readJSON(filepath.Join(root, "nx.json"), &config); err != nil {
		return nil, err
	}
	if len(exported.Graph.Nodes) == 0 || len(config.NamedInputs["sharedGlobals"]) == 0 || len(config.NamedInputs["runtimeReads"]) == 0 {
		return nil, fmt.Errorf("%s holds no projects, or nx.json no sharedGlobals and runtimeReads", graphFile)
	}
	g := &Graph{
		roots: map[string]string{}, dependants: map[string][]string{}, runtime: map[string]*fileSet{},
		testReads: map[string]*fileSet{}, generates: map[string][]*fileSet{}, exportsTests: map[string]bool{},
		shared: inputsOf(config.NamedInputs).files("", "sharedGlobals"),
	}
	for name, node := range exported.Graph.Nodes {
		g.addNode(filepath.Join(root, node.Data.Root, "package.json"), nodeOf{name, node, inputsOf(config.NamedInputs, node.Data.NamedInputs)})
	}
	for source, targets := range exported.Graph.Dependencies {
		for _, dependency := range targets {
			g.dependants[dependency.Target] = append(g.dependants[dependency.Target], source)
		}
	}
	return g, nil
}

// nodeOf is one project of the graph with its named inputs resolved over the workspace's.
type nodeOf struct {
	name   string
	node   nxNode
	inputs inputs
}

func (g *Graph) addNode(manifest string, project nodeOf) {
	name, at := project.name, project.node.Data.Root
	g.roots[at] = name
	g.runtime[name] = project.inputs.files(at, "runtimeReads")
	g.testReads[name] = project.inputs.files(at, "testReads")
	g.exportsTests[name] = exportsTestFiles(manifest)
	for target, spec := range project.node.Data.Targets {
		if onlyReads.MatchString(target) {
			continue
		}
		if outside := project.inputs.fileSet(at, spec.Inputs).outside(at); len(outside.include) > 0 {
			g.generates[name] = append(g.generates[name], outside)
		}
	}
}

func readJSON(file string, into any) error {
	raw, err := os.ReadFile(file)
	if err != nil {
		return err
	}
	if err := json.Unmarshal(raw, into); err != nil {
		return fmt.Errorf("%s: %w", file, err)
	}
	return nil
}

// testingEntry is an entry for tests, which may re-export support files under __tests__.
var testingEntry = regexp.MustCompile(`(^|/)testing(-[a-z-]+)?[/.]`)

// exportsTestFiles is true for a manifest whose exports name test support or an entry for tests.
func exportsTestFiles(manifest string) bool {
	var read struct {
		Exports any `json:"exports"`
	}
	return readJSON(manifest, &read) == nil && namesTestFile(read.Exports)
}

func namesTestFile(exported any) bool {
	switch value := exported.(type) {
	case string:
		return testSupport.MatchString(value) || testingEntry.MatchString(value)
	case []any:
		return slices.ContainsFunc(value, namesTestFile)
	case map[string]any:
		for _, item := range value {
			if namesTestFile(item) {
				return true
			}
		}
	}
	return false
}

// Reached is every project whose suites a change to these files can reach, or false when only
// Nx's own list can say: a shared input, the lockfile, or a member the graph no longer holds.
func (g *Graph) Reached(changed []string) (map[string]bool, bool) {
	reached, spread := map[string]bool{}, map[string]bool{}
	for _, file := range changed {
		owner, owned := g.ownerOf(file)
		if everywhere.MatchString(file) || g.shared.matches(file) || g.leftTheGraph(file, owner) {
			return nil, false
		}
		if owned {
			reached[owner] = true
			if g.isRunByDependants(owner, file) {
				g.spread(owner, spread)
			}
		}
		g.addReaders(file, reached, spread)
	}
	for name := range spread {
		reached[name] = true
	}
	return reached, true
}

func (g *Graph) addReaders(file string, reached, spread map[string]bool) {
	for name, reads := range g.testReads {
		if reads.matches(file) {
			reached[name] = true
		}
	}
	for name, sets := range g.generates {
		if slices.ContainsFunc(sets, func(set *fileSet) bool { return set.matches(file) }) {
			g.spread(name, spread)
		}
	}
}

// isRunByDependants is true for a file dependants run: what their test key holds of the package,
// and test support when the package exports some of it, which that key leaves out.
func (g *Graph) isRunByDependants(owner, file string) bool {
	if g.runtime[owner].matches(file) {
		return true
	}
	return g.exportsTests[owner] && testSupport.MatchString(file) && !testFile.MatchString(file)
}

// spread adds a project and everything that depends on it.
func (g *Graph) spread(name string, into map[string]bool) {
	if into[name] {
		return
	}
	into[name] = true
	for _, dependant := range g.dependants[name] {
		g.spread(dependant, into)
	}
}

// ownerOf is the project whose folder holds the file, the deepest one; the root project owns none.
func (g *Graph) ownerOf(file string) (string, bool) {
	for at := file; ; {
		cut := strings.LastIndexByte(at, '/')
		if cut < 0 {
			return "", false
		}
		at = at[:cut]
		if name, ok := g.roots[at]; ok {
			return name, true
		}
	}
}

// leftTheGraph is true for a changed manifest of a folder that is no project: a deleted member.
func (g *Graph) leftTheGraph(file, owner string) bool {
	dir, isManifest := strings.CutSuffix(file, "/package.json")
	return isManifest && (owner == "" || g.roots[dir] != owner)
}

// inputs resolves the named inputs of one project, its own over the workspace's.
type inputs map[string][]json.RawMessage

func inputsOf(layers ...map[string][]json.RawMessage) inputs {
	merged := inputs{}
	for _, layer := range layers {
		for name, value := range layer {
			merged[name] = value
		}
	}
	return merged
}

func (in inputs) files(at, name string) *fileSet { return in.fileSet(at, in[name]) }

// fileSet is the file patterns of a list of inputs. A `^` input is the dependencies' own.
func (in inputs) fileSet(at string, list []json.RawMessage) *fileSet {
	set := &fileSet{}
	in.expand(list, map[string]bool{}, func(pattern string) {
		pattern, negated := strings.CutPrefix(pattern, "!")
		pattern = strings.ReplaceAll(pattern, "{projectRoot}", at)
		pattern = strings.TrimPrefix(pattern, "{workspaceRoot}/")
		set.add(pattern, negated)
	})
	return set
}

func (in inputs) expand(list []json.RawMessage, seen map[string]bool, add func(string)) {
	for _, raw := range list {
		text := inputText(raw)
		if named, ok := in[text]; ok {
			if !seen[text] {
				seen[text] = true
				in.expand(named, seen, add)
			}
			continue
		}
		if strings.Contains(text, "{projectRoot}") || strings.Contains(text, "{workspaceRoot}/") {
			add(text)
		}
	}
}

// inputText is an input written as a string, or the file pattern an object names.
func inputText(raw json.RawMessage) string {
	var text string
	if json.Unmarshal(raw, &text) == nil {
		return text
	}
	var object struct {
		Fileset string `json:"fileset"`
		JSON    string `json:"json"`
	}
	if json.Unmarshal(raw, &object) != nil {
		return ""
	}
	return object.Fileset + object.JSON
}

// fileSet is patterns a file must match one of, and patterns it must match none of.
type fileSet struct{ include, exclude []filePattern }

type filePattern struct {
	text, prefix string
	pattern      *regexp.Regexp
}

func (s *fileSet) add(glob string, negated bool) {
	prefix := glob
	if at := strings.IndexAny(glob, "*?{["); at >= 0 {
		prefix = glob[:at]
	}
	compiled := filePattern{text: glob, prefix: prefix, pattern: globPattern(glob)}
	if negated {
		s.exclude = append(s.exclude, compiled)
		return
	}
	s.include = append(s.include, compiled)
}

func (s *fileSet) matches(file string) bool {
	matches := func(p filePattern) bool { return strings.HasPrefix(file, p.prefix) && p.pattern.MatchString(file) }
	return slices.ContainsFunc(s.include, matches) && !slices.ContainsFunc(s.exclude, matches)
}

// outside is the set without the patterns inside the folder.
func (s *fileSet) outside(at string) *fileSet {
	outside := &fileSet{exclude: s.exclude}
	for _, pattern := range s.include {
		if at == "." || !strings.HasPrefix(pattern.text, at+"/") {
			outside.include = append(outside.include, pattern)
		}
	}
	return outside
}
