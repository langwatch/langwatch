package ciguard

import (
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

// An execute-only interpreter is what hides a code block's process on AWS
// Lambda, and it also makes the engine keep every run in its process group,
// which refuses setsid and setpgid to user code. Elsewhere a readable one lets
// an engine under an init keep both, so only the lambda stage may ship it
// execute-only, and it must (specs/nlp-go/_shared/contract.md §7).

// interpreterMode is what a stage leaves the interpreter as.
type interpreterMode int

const (
	modeReadable interpreterMode = iota
	modeExecOnly
	// modeUnknown: a copy from outside this file without --chmod, or a chmod
	// that may not run, which this guard cannot resolve.
	modeUnknown
)

// ExecOnlyInterpreter reports a stage other than lambda that leaves the python
// interpreter execute-only, a lambda stage that does not, and a stage whose
// interpreter mode it cannot resolve. The last instruction naming the
// interpreter decides; a stage starts from its parent.
func ExecOnlyInterpreter(repoRoot string) ([]string, error) {
	body, err := os.ReadFile(filepath.Join(repoRoot, GoServicesDockerfile))
	if err != nil {
		return nil, err
	}
	var problems []string
	stages, modes := interpreterFinalModes(string(body))
	for _, stage := range stages {
		switch {
		case modes[stage] == modeUnknown:
			problems = append(problems, fmt.Sprintf("%s: stage %q sets the interpreter's mode in a way this guard cannot resolve; copy it with --chmod or from a stage of this file, and chmod it unconditionally", GoServicesDockerfile, stage))
		case modes[stage] == modeExecOnly && stage != LambdaStage:
			problems = append(problems, fmt.Sprintf("%s: stage %q ships the interpreter execute-only; only the %s stage may", GoServicesDockerfile, stage, LambdaStage))
		case modes[stage] != modeExecOnly && stage == LambdaStage:
			problems = append(problems, fmt.Sprintf("%s: the %s stage does not ship the interpreter execute-only (COPY --chmod=0711 .../python3.11)", GoServicesDockerfile, LambdaStage))
		}
	}
	if !slices.Contains(stages, LambdaStage) {
		problems = append(problems, fmt.Sprintf("%s: the %s stage does not ship the interpreter execute-only (COPY --chmod=0711 .../python3.11)", GoServicesDockerfile, LambdaStage))
	}

	return problems, nil
}

// interpreterFinalModes walks the stages in order and says, per stage, what
// the interpreter ends it as. Stage names are case-insensitive, as Docker's
// are, so they are kept lower-case; an unnamed stage goes by its index.
func interpreterFinalModes(dockerfile string) ([]string, map[string]interpreterMode) {
	var stages []string
	modes := map[string]interpreterMode{}
	stage := ""
	for _, line := range joinedInstructions(dockerfile) {
		fields := strings.Fields(line)
		if len(fields) == 0 {
			continue
		}
		if strings.EqualFold(fields[0], "FROM") {
			from := fromStage(fields[1:])
			stage = strings.ToLower(from.name)
			if stage == "" {
				stage = strconv.Itoa(len(stages))
			}
			stages = append(stages, stage)
			modes[stage] = modes[strings.ToLower(from.from)]
		} else if mode, names := instructionMode(fields, modes); names {
			modes[stage] = mode
		}
	}

	return stages, modes
}

// instructionMode judges one COPY or RUN: whether it names the interpreter,
// and if so what it leaves it as. modes holds the earlier stages'.
func instructionMode(fields []string, modes map[string]interpreterMode) (interpreterMode, bool) {
	switch strings.ToUpper(fields[0]) {
	case "COPY":
		return copiedInterpreterMode(fields[1:], modes)
	case "RUN":
		return chmodedInterpreterMode(fields[1:])
	}

	return modeReadable, false
}

// joinedInstructions splits a Dockerfile into instructions, joining a line
// that ends in a backslash with the next.
func joinedInstructions(dockerfile string) []string {
	var out []string
	current := ""
	for _, line := range strings.Split(dockerfile, "\n") {
		trimmed := strings.TrimSpace(line)
		if body, continued := strings.CutSuffix(trimmed, "\\"); continued {
			current += body + " "
			continue
		}
		out = append(out, current+trimmed)
		current = ""
	}

	return append(out, current)
}

// copiedInterpreterMode reads `COPY [--flag...] src... dst`: a copy that
// names the interpreter (as a source or the destination) takes its --chmod;
// without one it keeps the source's mode, known only for a stage of this file.
func copiedInterpreterMode(args []string, modes map[string]interpreterMode) (interpreterMode, bool) {
	chmod, source, names := "", "", false
	for _, arg := range args {
		if value, ok := strings.CutPrefix(arg, "--chmod="); ok {
			chmod = value
		} else if value, ok := strings.CutPrefix(arg, "--from="); ok {
			source = strings.ToLower(value)
		} else if !strings.HasPrefix(arg, "--") && namesInterpreter(arg) {
			names = true
		}
	}
	if !names {
		return modeReadable, false
	}
	if chmod != "" {
		return octalOrSymbolicMode(chmod), true
	}
	if mode, built := modes[source]; built && source != "" {
		return mode, true
	}

	return modeUnknown, true
}

// chmodedInterpreterMode reads a RUN for `chmod [flags] <mode> ...python3...`
// commands: the last one that names the interpreter decides. In a RUN that
// joins commands with ||, a chmod may not run, so the mode is unknown.
func chmodedInterpreterMode(args []string) (interpreterMode, bool) {
	mode, names := modeReadable, false
	for _, command := range shellCommands(args) {
		at := slices.IndexFunc(command, func(arg string) bool { return filepath.Base(arg) == "chmod" })
		if at < 0 {
			continue
		}
		operands := slices.DeleteFunc(slices.Clone(command[at+1:]), chmodFlag)
		if len(operands) > 1 && slices.ContainsFunc(operands[1:], namesInterpreter) {
			mode, names = octalOrSymbolicMode(operands[0]), true
		}
	}
	if names && slices.ContainsFunc(args, func(arg string) bool { return strings.Contains(arg, "||") }) {
		return modeUnknown, true
	}

	return mode, names
}

// shellCommands splits a RUN's words into its commands at &&, ||, | and ;.
func shellCommands(args []string) [][]string {
	var commands [][]string
	var current []string
	for _, arg := range args {
		word, ends := strings.CutSuffix(arg, ";")
		if word != "" && word != "&&" && word != "||" && word != "|" {
			current = append(current, word)
		}
		if ends || word == "&&" || word == "||" || word == "|" {
			commands, current = append(commands, current), nil
		}
	}

	return append(commands, current)
}

// chmodFlag is an option of chmod rather than its mode: a long option, or
// short ones (-R, -v, -c, -f). A symbolic mode such as -r is not.
var chmodFlag = regexp.MustCompile(`^(--.+|-[RvcfHLP]+)$`).MatchString

var interpreterName = regexp.MustCompile(`^python3(\.[0-9]+)?$`)

func namesInterpreter(path string) bool {
	return interpreterName.MatchString(filepath.Base(path))
}

// octalOrSymbolicMode is the interpreter mode a chmod argument leaves.
func octalOrSymbolicMode(mode string) interpreterMode {
	if executeOnly(mode) {
		return modeExecOnly
	}

	return modeReadable
}

// executeOnly is true for a mode others may execute but not read: octal with
// o+x and no o+r, or a symbolic one that takes read (and only read) from
// others (o-r, go-r, a-r).
func executeOnly(mode string) bool {
	if bits, err := strconv.ParseUint(mode, 8, 32); err == nil {
		return bits&0o005 == 0o001
	}
	who, what, ok := strings.Cut(mode, "-")

	return ok && strings.ContainsAny(who, "oa") && strings.Contains(what, "r") && !strings.Contains(what, "x")
}
