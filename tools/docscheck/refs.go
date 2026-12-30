package docscheck

import (
	"encoding/json"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/langwatch/langwatch/pkg/docsscan"
)

// openAPIDocuments are the documents the API reference pages are built from.
const openAPIDocuments = "api-reference/openapi*.json"

// LoadSchemaRefs reads every $ref of the OpenAPI documents and resolves each one
// as the site does: lookupRef in apps/docs/src/features/api-reference/compile/openapi.ts.
func LoadSchemaRefs(root, docsDir string) ([]docsscan.SchemaRef, error) {
	paths, err := filepath.Glob(filepath.Join(root, docsDir, openAPIDocuments))
	if err != nil {
		return nil, fmt.Errorf("find the OpenAPI documents: %w", err)
	}
	var refs []docsscan.SchemaRef
	for _, path := range paths {
		found, err := documentRefs(root, path)
		if err != nil {
			return nil, err
		}
		refs = append(refs, found...)
	}
	return refs, nil
}

func documentRefs(root, path string) ([]docsscan.SchemaRef, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("read %s: %w", path, err)
	}
	var document any
	if err := json.Unmarshal(raw, &document); err != nil {
		return nil, fmt.Errorf("parse %s: %w", path, err)
	}
	file, err := filepath.Rel(root, path)
	if err != nil {
		return nil, fmt.Errorf("place %s: %w", path, err)
	}
	seen := map[string]bool{}
	collectRefs(document, seen)
	var refs []docsscan.SchemaRef
	for _, ref := range slices.Sorted(maps.Keys(seen)) {
		refs = append(refs, docsscan.SchemaRef{File: filepath.ToSlash(file), Ref: ref, Resolves: resolves(document, ref)})
	}
	return refs, nil
}

// collectRefs adds every $ref the site follows: it drops x- extensions and what
// stands beside a $ref.
func collectRefs(node any, seen map[string]bool) {
	if items, ok := node.([]any); ok {
		for _, item := range items {
			collectRefs(item, seen)
		}
		return
	}
	object, _ := node.(map[string]any)
	if ref, ok := object["$ref"].(string); ok {
		seen[ref] = true
		return
	}
	for key, child := range object {
		if !strings.HasPrefix(key, "x-") {
			collectRefs(child, seen)
		}
	}
}

func resolves(document any, ref string) bool {
	node := document
	for key := range strings.SplitSeq(strings.TrimPrefix(ref, "#/"), "/") {
		object, ok := node.(map[string]any)
		if !ok {
			return false
		}
		node = object[strings.ReplaceAll(strings.ReplaceAll(key, "~1", "/"), "~0", "~")]
	}
	return node != nil
}
