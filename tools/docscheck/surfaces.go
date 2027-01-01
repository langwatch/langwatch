package docscheck

import (
	"encoding/json"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"

	"github.com/langwatch/langwatch/pkg/docsscan"
)

// SurfacePaths names the lists the command and tool rules read, relative to
// the repository root. The source lists are kept equal to the code by the
// packages' own tests; the published ones are the release tag's copy.
type SurfacePaths struct {
	Commands     string
	CLIPublished string
	Tools        string
	MCPPublished string
}

// toolList is the shape of mcp/typescript/tools.json.
type toolList struct {
	Tools []string `json:"tools"`
}

// LoadSurfaces reads the CLI's and the MCP server's lists, source and published.
func LoadSurfaces(root string, paths SurfacePaths) (*docsscan.Surfaces, error) {
	var surfaces docsscan.Surfaces
	var tools toolList
	reads := []struct {
		path string
		into any
	}{
		{paths.Commands, &surfaces.Commands},
		{paths.CLIPublished, &surfaces.CLIPublished},
		{paths.Tools, &tools},
		{paths.MCPPublished, &surfaces.MCPPublished},
	}
	for _, read := range reads {
		if err := readJSON(filepath.Join(root, read.path), read.into); err != nil {
			return nil, err
		}
	}
	surfaces.Tools = tools.Tools
	if len(surfaces.Commands) == 0 || len(surfaces.Tools) == 0 {
		return nil, fmt.Errorf("%s or %s lists nothing: refusing to report every command", paths.Commands, paths.Tools)
	}
	return &surfaces, nil
}

func readJSON(path string, into any) error {
	raw, err := os.ReadFile(path)
	if err != nil {
		return fmt.Errorf("read %s: %w", path, err)
	}
	if err := json.Unmarshal(raw, into); err != nil {
		return fmt.Errorf("parse %s: %w", path, err)
	}
	return nil
}

// LoadSkillMentions reads the commands and tool names written in the skills'
// sources, the text coding agents copy. Their compiled copies are skipped.
func LoadSkillMentions(root, skillsDir string) (commands, tools []docsscan.Mention, err error) {
	files, err := findSkillSources(filepath.Join(root, skillsDir))
	if err != nil {
		return nil, nil, fmt.Errorf("walk %s: %w", skillsDir, err)
	}
	for _, path := range files {
		raw, err := os.ReadFile(path)
		if err != nil {
			return nil, nil, fmt.Errorf("read %s: %w", path, err)
		}
		rel, err := filepath.Rel(root, path)
		if err != nil {
			return nil, nil, err
		}
		pageCommands, pageTools := docsscan.FindMentions(filepath.ToSlash(rel), string(raw))
		commands = append(commands, pageCommands...)
		tools = append(tools, pageTools...)
	}
	return commands, tools, nil
}

// findSkillSources lists the skill pages, leaving out the compiled copies.
func findSkillSources(dir string) ([]string, error) {
	var files []string
	err := filepath.WalkDir(dir, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.IsDir() && (entry.Name() == "_compiled" || entry.Name() == "node_modules") {
			return fs.SkipDir
		}
		if !entry.IsDir() && slices.Contains(pageExtensions, filepath.Ext(path)) {
			files = append(files, path)
		}
		return nil
	})
	return files, err
}
