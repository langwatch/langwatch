package docscheck

import (
	"encoding/json"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/langwatch/langwatch/pkg/docsscan"
)

const openAPIFile = "openapiLangWatch.json"

func loadAPIPaths(root, docsDir string) (docsscan.APIPaths, error) {
	reference := filepath.Join(docsDir, "api-reference")
	input := docsscan.APIPaths{Document: filepath.ToSlash(filepath.Join(reference, openAPIFile))}
	repo, err := os.OpenRoot(root)
	if err != nil {
		return input, fmt.Errorf("open repository: %w", err)
	}
	defer func() { _ = repo.Close() }()

	dir, err := repo.OpenRoot(docsDir)
	if err != nil {
		return input, fmt.Errorf("open %s: %w", docsDir, err)
	}
	defer func() { _ = dir.Close() }()

	input.Paths, err = readOpenAPIPaths(dir, filepath.Join("api-reference", openAPIFile), input.Document)
	if err != nil {
		return input, err
	}
	pages, err := listAPIPathPages(dir.FS())
	if err != nil {
		return input, fmt.Errorf("walk %s: %w", docsDir, err)
	}
	for _, page := range pages {
		file := filepath.ToSlash(filepath.Join(docsDir, page))
		raw, err := dir.ReadFile(page)
		if err != nil {
			return input, fmt.Errorf("read %s: %w", file, err)
		}
		input.Refs = append(input.Refs, docsscan.FindAPIPaths(file, string(raw))...)
	}
	return input, nil
}

func readOpenAPIPaths(dir *os.Root, path, name string) ([]string, error) {
	raw, err := dir.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("read %s: %w", name, err)
	}
	var document struct {
		Paths map[string]map[string]json.RawMessage `json:"paths"`
	}
	if err := json.Unmarshal(raw, &document); err != nil {
		return nil, fmt.Errorf("parse %s: %w", name, err)
	}
	var paths []string
	for path, item := range document.Paths {
		if strings.HasPrefix(path, "x-") {
			continue
		}
		if !strings.HasPrefix(path, "/") || item == nil {
			return nil, fmt.Errorf("invalid path item %q in %s", path, name)
		}
		paths = append(paths, path)
	}
	if len(paths) == 0 {
		return nil, fmt.Errorf("%s has no paths", name)
	}
	return paths, nil
}

func listAPIPathPages(dir fs.FS) ([]string, error) {
	var pages []string
	err := fs.WalkDir(dir, ".", func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.Type().IsRegular() && slices.Contains(pageExtensions, filepath.Ext(path)) {
			pages = append(pages, path)
		}
		return nil
	})
	return pages, err
}
