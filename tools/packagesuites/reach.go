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
	// folders are each project's root, by name.
	folders map[string]string
	// dependants are each project's direct dependants.
	dependants map[string][]string
	// runtime is what a project's dependants run of it, their test key's part of it.
	runtime map[string]*fileSet
	// testReads are the files outside its package a project's own tests read.
	testReads map[string]*fileSet
	// testsNotRead are the test files a testReads glob covers and the project never opens.
	testsNotRead map[string]*fileSet
	// generates are the outside inputs of targets that write what dependants then run.
	generates map[string][]*fileSet
	shared    *fileSet
	workspace string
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
		roots: map[string]string{}, folders: map[string]string{}, dependants: map[string][]string{}, runtime: map[string]*fileSet{},
		testReads: map[string]*fileSet{}, testsNotRead: map[string]*fileSet{}, generates: map[string][]*fileSet{},
		shared: inputsOf(config.NamedInputs).files("", "sharedGlobals"), workspace: root,
	}
	for name, node := range exported.Graph.Nodes {
		g.addNode(nodeOf{name, node, inputsOf(config.NamedInputs, node.Data.NamedInputs)})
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

func (g *Graph) addNode(project nodeOf) {
	name, at := project.name, project.node.Data.Root
	g.roots[at], g.folders[name] = name, at
	g.runtime[name] = project.inputs.files(at, "runtimeReads")
	g.testReads[name] = project.inputs.files(at, "testReads")
	g.testsNotRead[name] = project.inputs.files(at, "testsNotRead")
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

// Reached is every project whose suites a change to these files can reach, or false when only
// Nx's own list can say: a shared input, the lockfile, or a member the graph no longer holds.
func (g *Graph) Reached(changed []string) (map[string]bool, bool) {
	reached, spread := map[string]bool{}, map[string]bool{}
	support := changedSupport{graph: g, changed: changed, run: map[string]map[string]bool{}}
	for _, file := range changed {
		owner, owned := g.ownerOf(file)
		if everywhere.MatchString(file) || g.shared.matches(file) || g.leftTheGraph(file, owner) {
			return nil, false
		}
		if owned {
			reached[owner] = true
			if g.runtime[owner].matches(file) || support.isRun(owner, file) {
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
		if reads.names(file) || reads.matches(file) && !g.testsNotRead[name].matches(file) {
			reached[name] = true
		}
	}
	for name, sets := range g.generates {
		if slices.ContainsFunc(sets, func(set *fileSet) bool { return set.matches(file) }) {
			g.spread(name, spread)
		}
	}
}

// changedSupport answers which changed test support dependants run, walking each package once.
type changedSupport struct {
	graph   *Graph
	changed []string
	run     map[string]map[string]bool
}

// isRun is true for test support the package's dependants run, or whose package cannot be read.
func (s changedSupport) isRun(owner, file string) bool {
	if !testSupport.MatchString(file) || testFile.MatchString(file) {
		return false
	}
	run, walked := s.run[owner]
	if !walked {
		var err error
		if run, err = supportRun(filesOf(s.graph.workspace, s.graph.folders[owner]), s.graph.runtime[owner], s.changed); err != nil {
			run = nil
		}
		s.run[owner] = run
	}
	return run == nil || run[file]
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

// names is true for a file the set holds by its own path, not by a glob.
func (s *fileSet) names(file string) bool {
	return slices.ContainsFunc(s.include, func(p filePattern) bool { return p.text == file })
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
