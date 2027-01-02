package docscheck

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/pkg/docsscan"
)

func danglingRefs(t *testing.T, document string) []docsscan.Finding {
	t.Helper()
	root := t.TempDir()
	folder := filepath.Join(root, "docs", "api-reference")
	require.NoError(t, os.MkdirAll(folder, 0o750))
	require.NoError(t, os.WriteFile(filepath.Join(folder, "openapi-a.json"), []byte(document), 0o600))
	refs, err := LoadSchemaRefs(root, "docs")
	require.NoError(t, err)
	return docsscan.Check(docsscan.Inputs{SchemaRefs: refs})
}

// @scenario "An OpenAPI reference that names nothing is reported"
func TestADanglingRefIsReported(t *testing.T) {
	findings := danglingRefs(t, `{
		"paths": {"/a": {"get": {"schema": [{"$ref": "#/components/schemas/Gone"}, {"$ref": "#/components/schemas/Gone"}]}}},
		"components": {"schemas": {"Kept": {"$ref": "other.json#/Kept"}}}}`)
	require.Len(t, findings, 2, "one finding for each distinct reference")
	for _, finding := range findings {
		assert.Equal(t, docsscan.DanglingRef, finding.Kind)
		assert.Equal(t, "docs/api-reference/openapi-a.json", finding.Where)
	}
	problems := findings[0].Problem + findings[1].Problem
	assert.Contains(t, problems, "#/components/schemas/Gone")
	assert.Contains(t, problems, "other.json#/Kept")
}

// @scenario "An OpenAPI reference that names nothing is reported"
func TestADanglingRefBehindAReferencedExtensionIsReported(t *testing.T) {
	findings := danglingRefs(t, `{
		"paths": {"/a": {"$ref": "#/components/schemas/x-Node"}},
		"components": {"schemas": {"x-Node": {"$ref": "#/components/schemas/Gone"}}}}`)
	require.Len(t, findings, 1)
	assert.Contains(t, findings[0].Problem, "#/components/schemas/Gone")
}

// @scenario "An OpenAPI reference that resolves is left alone"
func TestARefThatResolvesIsLeftAlone(t *testing.T) {
	assert.Empty(t, danglingRefs(t, `{
		"paths": {"/a/{b}": {"get": {"ok": true}}, "/c": {"$ref": "#/paths/~1a~1{b}"}},
		"x-internal": {"$ref": "#/nowhere"},
		"components": {"schemas": {"Node": {"properties": {"next": {"$ref": "#/components/schemas/Node"}}}}}}`))
}

// @scenario "Every reference of the published OpenAPI documents resolves"
func TestEveryRefOfTheRepositoryResolves(t *testing.T) {
	refs, err := LoadSchemaRefs("../..", "docs")
	require.NoError(t, err)
	assert.Greater(t, len(refs), 50)
	assert.Empty(t, docsscan.Check(docsscan.Inputs{SchemaRefs: refs}))
}
