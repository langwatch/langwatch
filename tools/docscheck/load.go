package docscheck

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"

	"github.com/langwatch/langwatch/pkg/docsscan"
)

// docsConfig is the part of docs.json the checks read. Navigation is held as
// raw JSON because the shape is recursive and open-ended — anchors hold tabs
// hold groups hold groups — and the checks only need the page strings, so
// walking the tree generically is both shorter and immune to a new division
// being introduced upstream.
type docsConfig struct {
	Navigation json.RawMessage     `json:"navigation"`
	Redirects  []docsscan.Redirect `json:"redirects"`
}

// pageExtensions are the extensions Mintlify serves as a page.
var pageExtensions = []string{".mdx", ".md"}

// nonContentDirs are directories under docs/ that hold no servable pages.
// Snippets are included by other pages rather than served, and the rest are
// assets or tooling.
var nonContentDirs = map[string]bool{
	"snippets":     true,
	"images":       true,
	"logo":         true,
	"media":        true,
	"scripts":      true,
	"node_modules": true,
}

// appVersion pulls appVersion out of a Helm Chart.yaml. The chart is small and
// the field is one line, so a line scan avoids taking a YAML dependency into a
// tool that needs nothing else from it.
var appVersion = regexp.MustCompile(`(?m)^appVersion:\s*"?(\d+\.\d+\.\d+)"?`)

// Load reads everything the rules need from the repository at root.
func Load(root, docsDir, chartPath string) (docsscan.Inputs, error) {
	var in docsscan.Inputs

	docsRoot := filepath.Join(root, docsDir)
	raw, err := os.ReadFile(filepath.Join(docsRoot, "docs.json"))
	if err != nil {
		return in, fmt.Errorf("read docs.json: %w", err)
	}
	var config docsConfig
	if err := json.Unmarshal(raw, &config); err != nil {
		return in, fmt.Errorf("parse docs.json: %w", err)
	}
	in.Redirects = config.Redirects
	in.NavPages, err = collectNavPages(config.Navigation)
	if err != nil {
		return in, fmt.Errorf("read navigation from docs.json: %w", err)
	}
	// Without this, an unreadable or absent navigation reads as "no page is
	// referenced", and the orphan rule then reports every page on the site.
	// Hundreds of findings whose real cause is one missing key is worse than no
	// check at all, so this exits 2 rather than 1.
	if len(in.NavPages) == 0 {
		return in, errors.New(
			"docs.json navigation references no pages at all — expected a `navigation` " +
				"key holding groups of `pages`; refusing to report every page as an orphan",
		)
	}

	content, err := walkContent(docsRoot, docsDir)
	if err != nil {
		return in, err
	}
	in.ContentPages = content.slugs
	in.VersionRefs = content.refs
	in.DocumentedCommands = content.commands
	in.DocumentedTools = content.tools
	in.PageAnchors = content.anchors
	in.BareAuthorizationKeys = content.auth
	in.SiteAssets, err = findAssets(docsRoot)
	if err != nil {
		return in, fmt.Errorf("walk %s: %w", docsDir, err)
	}

	chart, err := os.ReadFile(filepath.Join(root, chartPath))
	if err != nil {
		return in, fmt.Errorf("read chart: %w", err)
	}
	if match := appVersion.FindSubmatch(chart); match != nil {
		in.ChartVersion = string(match[1])
	} else {
		return in, fmt.Errorf("no appVersion in %s", chartPath)
	}

	return in, nil
}

// collectNavPages walks the navigation tree and returns every page string,
// duplicates included. A string anywhere under a "pages" key is a page
// reference; anything else is structure. Walking generically keeps this immune
// to a new navigation division being introduced upstream.
//
// The order is not meaningful: Go randomizes map iteration, so a group's
// position in the result varies between runs. Nothing may depend on it — Check
// sorts the findings it produces, which is what keeps the report stable.
func collectNavPages(raw json.RawMessage) ([]string, error) {
	if len(raw) == 0 {
		return nil, errors.New("no `navigation` key")
	}
	var root any
	if err := json.Unmarshal(raw, &root); err != nil {
		return nil, err
	}
	return appendNavPages(nil, root, false), nil
}

func appendNavPages(pages []string, node any, inPages bool) []string {
	switch value := node.(type) {
	case map[string]any:
		for key, child := range value {
			pages = appendNavPages(pages, child, key == "pages")
		}
	case []any:
		for _, child := range value {
			pages = appendNavPages(pages, child, inPages)
		}
	case string:
		if inPages {
			pages = append(pages, value)
		}
	}
	return pages
}

// contentPage is one servable page, held as both the slug Mintlify serves it
// under and the path to read it from.
type contentPage struct {
	slug string
	path string
	// rel is the path relative to the docs directory, for reporting.
	rel string
}

// content is what the rules read from the pages: their slugs, the release
// versions they name, and the commands and tool names they tell people to use.
type content struct {
	slugs    []string
	refs     []docsscan.VersionRef
	commands []docsscan.Mention
	tools    []docsscan.Mention
	auth     []docsscan.HeaderRef
	// anchors is each page's heading anchors, by slug.
	anchors map[string][]string
}

// walkContent reads every servable page.
//
// The walk collects paths and the reading happens afterwards rather than in the
// callback: a filesystem operation on a path handed to a WalkDir callback is
// open to symlink TOCTOU (gosec G122), and separating the two also keeps each
// half simple enough to follow.
func walkContent(docsRoot, docsDir string) (content, error) {
	var out content
	found, err := findContentPages(docsRoot)
	if err != nil {
		return out, fmt.Errorf("walk %s: %w", docsDir, err)
	}

	docs, err := os.OpenRoot(docsRoot)
	if err != nil {
		return out, fmt.Errorf("open %s: %w", docsDir, err)
	}
	defer func() { _ = docs.Close() }()

	out.slugs = make([]string, 0, len(found))
	out.anchors = make(map[string][]string, len(found))
	for _, page := range found {
		out.slugs = append(out.slugs, page.slug)
		contents, err := os.ReadFile(page.path)
		if err != nil {
			return out, fmt.Errorf("read %s: %w", page.rel, err)
		}
		file := filepath.ToSlash(filepath.Join(docsDir, page.rel))
		out.refs = append(out.refs, docsscan.FindVersionRefs(file, string(contents))...)
		commands, tools := docsscan.FindMentions(file, string(contents))
		out.commands = append(out.commands, commands...)
		out.tools = append(out.tools, tools...)
		out.auth = append(out.auth, docsscan.FindBareAuthorizationKeys(file, string(contents))...)
		out.anchors[page.slug] = docsscan.HeadingAnchors(withSnippets(docs, string(contents)))
	}
	return out, nil
}

func findContentPages(docsRoot string) ([]contentPage, error) {
	var found []contentPage
	err := filepath.WalkDir(docsRoot, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(docsRoot, path)
		if err != nil {
			return err
		}
		if entry.IsDir() {
			return skipNonContentDir(rel, entry)
		}
		if !isContentFile(entry) {
			return nil
		}
		extension := filepath.Ext(rel)
		found = append(found, contentPage{
			slug: filepath.ToSlash(strings.TrimSuffix(rel, extension)),
			path: path,
			rel:  rel,
		})
		return nil
	})
	return found, err
}

func skipNonContentDir(rel string, entry fs.DirEntry) error {
	if rel == "." {
		return nil
	}
	if nonContentDirs[rel] || strings.HasPrefix(entry.Name(), ".") {
		return fs.SkipDir
	}
	return nil
}

func isContentFile(entry fs.DirEntry) bool {
	extension := filepath.Ext(entry.Name())
	if !slices.Contains(pageExtensions, extension) {
		return false
	}
	// A README is repository documentation, not a published page.
	return !strings.EqualFold(entry.Name(), "README"+extension)
}

// snippetImport is a page importing a snippet it renders as a component.
var snippetImport = regexp.MustCompile(`(?m)^import\s+(\w+)\s+from\s+["'](/snippets/[^"']+\.mdx?)["'];?`)

// withSnippets puts each imported snippet where the page renders it, so the
// snippet's headings count as the page's, as they do on the site. The read
// goes through an os.Root, so a path in a page cannot leave docs/.
func withSnippets(docs *os.Root, page string) string {
	for _, match := range snippetImport.FindAllStringSubmatch(page, -1) {
		raw, err := docs.ReadFile(strings.TrimPrefix(match[2], "/"))
		if err != nil {
			continue
		}
		use := regexp.MustCompile(`<` + match[1] + `\s*/>`)
		page = use.ReplaceAllLiteralString(page, string(raw))
	}
	return page
}

// findAssets lists the files the docs build publishes as they are: every
// file under docs/ that is not a page, outside tooling and dot folders.
func findAssets(docsRoot string) ([]string, error) {
	var assets []string
	err := filepath.WalkDir(docsRoot, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.IsDir() {
			return assetDir(path == docsRoot, entry.Name())
		}
		if slices.Contains(pageExtensions, filepath.Ext(entry.Name())) {
			return nil
		}
		rel, err := filepath.Rel(docsRoot, path)
		assets = append(assets, filepath.ToSlash(rel))
		return err
	})
	return assets, err
}

func assetDir(isRoot bool, name string) error {
	if !isRoot && (name == "node_modules" || name == "scripts" || strings.HasPrefix(name, ".")) {
		return fs.SkipDir
	}
	return nil
}
