package docscheck

import (
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/langwatch/langwatch/pkg/docsscan"
)

// AppLinkRoots are the folders that hold product source: the app, the
// enterprise modules, the emails, the SDKs and CLI, the MCP server and the
// services. Spec: specs/ci/docs-app-links-check.feature.
var AppLinkRoots = []string{"feature-map.json", "apps", "modules", "enterprise", "packages", "sdks", "mcp", "services", "plugins"}

// sourceExtensions are the files a docs link reaches a reader from.
// READMEs ship to npm and PyPI and notebooks are read as examples, so both count.
var sourceExtensions = []string{
	".ts", ".tsx", ".js", ".mjs", ".cjs", ".go", ".py", ".json", ".yaml", ".yml", ".md", ".mdx", ".ipynb",
}

// skippedDirs hold tests, installed packages and build output, plus the docs
// site's own code, whose addresses its own build checks.
var skippedDirs = map[string]bool{
	"node_modules": true, "dist": true, "build": true, "coverage": true, "vendor": true,
	"tests": true, "test": true, "__tests__": true, "testdata": true, "fixtures": true, "__fixtures__": true,
}

const docsSiteDir = "apps/docs"

// testFileMarks are the parts of a file name that make it a test or a story.
var testFileMarks = []string{".test.", ".spec.", ".stories.", "_test.go", "_test.py"}

// LoadAppLinks reads every docs link in product source under roots. A root
// the checkout lacks is an error: a renamed folder must not drop its links
// from the check unseen.
func LoadAppLinks(root string, roots []string) ([]docsscan.AppLink, error) {
	files, err := listSources(root, roots)
	if err != nil {
		return nil, err
	}
	// Two passes: the names given docs addresses first, then the links, so a
	// file using an imported constant is read whatever it is called.
	known := map[string]string{}
	ambiguous := map[string]bool{}
	if err := eachSource(root, files, func(file, text string) {
		addConstants(known, ambiguous, docsscan.DocsConstants(text))
	}); err != nil {
		return nil, err
	}
	for name := range ambiguous {
		delete(known, name)
	}
	var links []docsscan.AppLink
	err = eachSource(root, files, func(file, text string) {
		links = append(links, docsscan.FindAppLinks(file, text)...)
		links = append(links, docsscan.ConstantLinks(file, text, known)...)
	})
	return links, err
}

func listSources(root string, roots []string) ([]string, error) {
	var files []string
	for _, dir := range roots {
		if _, err := os.Stat(filepath.Join(root, dir)); err != nil {
			return nil, fmt.Errorf("product source %s: %w", dir, err)
		}
		found, err := findSources(root, dir)
		if err != nil {
			return nil, fmt.Errorf("walk %s: %w", dir, err)
		}
		files = append(files, found...)
	}
	return files, nil
}

func eachSource(root string, files []string, read func(file, text string)) error {
	for _, rel := range files {
		raw, err := os.ReadFile(filepath.Join(root, rel))
		if err != nil {
			return fmt.Errorf("read %s: %w", rel, err)
		}
		read(filepath.ToSlash(rel), string(raw))
	}
	return nil
}

// addConstants keeps every docs constant whose name means one address across
// the product; a name set to two addresses is left to each file's own.
func addConstants(known map[string]string, ambiguous map[string]bool, found map[string]string) {
	for name, target := range found {
		if seen, ok := known[name]; ok && seen != target {
			ambiguous[name] = true
		}
		known[name] = target
	}
}

// findSources lists the product source files under dir, relative to root.
func findSources(root, dir string) ([]string, error) {
	var files []string
	err := filepath.WalkDir(filepath.Join(root, dir), func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(root, path)
		if err != nil {
			return err
		}
		if entry.IsDir() {
			return skipSourceDir(filepath.ToSlash(rel), entry.Name())
		}
		if isProductSource(entry.Name()) {
			files = append(files, rel)
		}
		return nil
	})
	return files, err
}

func skipSourceDir(rel, name string) error {
	if rel == docsSiteDir || skippedDirs[name] || strings.HasPrefix(name, ".") {
		return fs.SkipDir
	}
	return nil
}

func isProductSource(name string) bool {
	if !slices.Contains(sourceExtensions, filepath.Ext(name)) {
		return false
	}
	// A changelog records the links a release had; rewriting it rewrites history.
	if strings.HasPrefix(name, "test_") || strings.HasPrefix(strings.ToUpper(name), "CHANGELOG") {
		return false
	}
	for _, mark := range testFileMarks {
		if strings.Contains(name, mark) {
			return false
		}
	}
	return true
}
