package docscheck

import (
	"fmt"
	"io/fs"
	"path/filepath"
	"slices"

	"github.com/langwatch/langwatch/pkg/docsscan"
)

// SnippetRoots hold the setup examples the app's onboarding shows, the same
// examples as the integration pages.
var SnippetRoots = []string{
	"modules/onboarding/browser/src/ui/sections/observability/codegen/snippets",
	"modules/trace/browser/src/ui/sections/onboarding/observability/codegen/snippets",
}

// snippetRootsWith adds the snippets folder of the docs site at docsDir, which pages import.
func snippetRootsWith(docsDir string) []string {
	return append(slices.Clone(SnippetRoots), filepath.Join(docsDir, "snippets"))
}

// LoadSnippetAuthorizationKeys reads every snippet under roots for
// a bare Authorization key. A root the checkout lacks is an error, so a moved
// folder cannot drop out of the check unseen.
func LoadSnippetAuthorizationKeys(root string, roots []string) ([]docsscan.HeaderRef, error) {
	files, err := listSnippets(root, roots)
	if err != nil {
		return nil, err
	}
	var refs []docsscan.HeaderRef
	err = eachSource(root, files, func(file, text string) {
		refs = append(refs, docsscan.FindBareAuthorizationKeys(file, text)...)
	})
	return refs, err
}

// listSnippets lists every file under roots, relative to root, whatever its
// extension: a snippet is named `<name>.snippet.<language>`.
func listSnippets(root string, roots []string) ([]string, error) {
	var files []string
	for _, dir := range roots {
		err := filepath.WalkDir(filepath.Join(root, dir), func(path string, entry fs.DirEntry, err error) error {
			if err != nil || entry.IsDir() {
				return err
			}
			rel, err := filepath.Rel(root, path)
			files = append(files, rel)
			return err
		})
		if err != nil {
			return nil, fmt.Errorf("snippets %s: %w", dir, err)
		}
	}
	return files, nil
}
