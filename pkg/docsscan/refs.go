package docsscan

import "fmt"

// DanglingRef is a $ref of an OpenAPI document that names nothing in it. The
// docs site builds, and shows an empty schema there.
const DanglingRef Kind = "dangling-ref"

// SchemaRef is one distinct $ref of one OpenAPI document.
type SchemaRef struct {
	// File is the repository-relative path of the document.
	File string
	// Ref is the reference as written, for example "#/components/schemas/Trace".
	Ref string
	// Resolves reports whether the document holds something at that place.
	Resolves bool
}

func checkSchemaRefs(in Inputs) []Finding {
	var findings []Finding
	for _, ref := range in.SchemaRefs {
		if ref.Resolves {
			continue
		}
		findings = append(findings, Finding{
			Kind:    DanglingRef,
			Where:   ref.File,
			Problem: fmt.Sprintf("$ref %s names nothing in the document, so the site shows an empty schema", ref.Ref),
			Fix:     "add what it names, or correct the reference where the document is generated",
		})
	}
	return findings
}
