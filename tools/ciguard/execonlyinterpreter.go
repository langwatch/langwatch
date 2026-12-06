package ciguard

import (
	"encoding/json"
	"fmt"
	"os"
	"path"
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

// copiedInterpreterMode reads `COPY [--flag...] src... dst`, JSON form too: a
// copy whose destination is the interpreter, or a directory a source named
// the interpreter lands in, takes its --chmod; without one it keeps the
// source's mode, known only for a stage of this file.
func copiedInterpreterMode(args []string, modes map[string]interpreterMode) (interpreterMode, bool) {
	chmod, source := "", ""
	var operands []string
	for _, arg := range args {
		if value, ok := strings.CutPrefix(arg, "--chmod="); ok {
			chmod = value
		} else if value, ok := strings.CutPrefix(arg, "--from="); ok {
			source = strings.ToLower(value)
		} else if !strings.HasPrefix(arg, "--") {
			operands = append(operands, arg)
		}
	}
	operands, readable := copyOperands(operands)
	if !readable {
		return modeUnknown, true
	}
	if !copiesOverInterpreter(operands) {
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

// copyOperands decodes a JSON-form operand list; false when one that names
// the interpreter cannot be decoded.
func copyOperands(operands []string) ([]string, bool) {
	if len(operands) == 0 || !strings.HasPrefix(operands[0], "[") {
		return operands, true
	}
	var decoded []string
	if err := json.Unmarshal([]byte(strings.Join(operands, " ")), &decoded); err != nil {
		return nil, !slices.ContainsFunc(operands, func(arg string) bool { return strings.Contains(arg, "python3") })
	}

	return decoded, true
}

// copiesOverInterpreter reports whether a copy writes the interpreter: its
// destination names it, or the destination is a directory (a trailing slash,
// several sources, or a directory the interpreter lives in) and a source names
// the interpreter or is such a directory.
func copiesOverInterpreter(operands []string) bool {
	if len(operands) < 2 {
		return false
	}
	sources, destination := operands[:len(operands)-1], operands[len(operands)-1]
	if namesInterpreter(destination) {
		return true
	}
	directory := strings.HasSuffix(destination, "/") || len(sources) > 1 || holdsInterpreter(destination)

	return directory && slices.ContainsFunc(sources, func(source string) bool {
		return namesInterpreter(source) || holdsInterpreter(source)
	})
}

// holdsInterpreter reports whether path is a directory an interpreter lives
// in, or one above it, so copying it copies the interpreter.
func holdsInterpreter(dir string) bool {
	return slices.Contains([]string{"/", "/bin", "/usr", "/usr/bin", "/usr/local", "/usr/local/bin"}, path.Clean(dir))
}

// chmodedInterpreterMode reads a RUN for `chmod [flags] <mode> ...python3...`
// commands: the last one that names the interpreter decides. In a RUN that
// joins commands with || or backgrounds one with &, a chmod may not run or may
// finish last, so the mode is unknown.
func chmodedInterpreterMode(args []string) (interpreterMode, bool) {
	mode, names := modeReadable, false
	for _, command := range shellCommands(args) {
		at := slices.IndexFunc(command, func(arg string) bool { return !envAssignment(arg) })
		if at < 0 || filepath.Base(command[at]) != "chmod" {
			continue
		}
		operands := slices.DeleteFunc(slices.Clone(command[at+1:]), chmodFlag)
		if len(operands) > 1 && slices.ContainsFunc(operands[1:], namesInterpreter) {
			mode, names = octalOrSymbolicMode(operands[0]), true
		}
	}
	if names && conditionalOrBackground.MatchString(strings.Join(args, " ")) {
		return modeUnknown, true
	}

	return mode, names
}

// conditionalOrBackground finds || or a lone & in a RUN.
var conditionalOrBackground = regexp.MustCompile(`\|\||(^|[^&])&([^&]|$)`)

// envAssignment is a NAME=value word before a command.
var envAssignment = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*=`).MatchString

// shellCommands splits a RUN's words into its commands at &&, ||, |, & and ;,
// with or without spaces around them.
func shellCommands(args []string) [][]string {
	var commands [][]string
	for _, command := range shellOperator.Split(strings.Join(args, " "), -1) {
		var words []string
		for _, word := range strings.Fields(command) {
			words = append(words, shellQuotes.Replace(word))
		}
		commands = append(commands, words)
	}

	return commands
}

// shellQuotes removes the quoting a word may carry anywhere in it.
var shellQuotes = strings.NewReplacer(`"`, "", `'`, "", `\`, "")

var shellOperator = regexp.MustCompile(`&&|\|\||;|\||&`)

// chmodFlag is an option of chmod rather than its mode: a long option, or
// short ones (-R, -v, -c, -f). A symbolic mode such as -r is not.
var chmodFlag = regexp.MustCompile(`^(--.+|-[RvcfHLP]+)$`).MatchString

var interpreterName = regexp.MustCompile(`^python3(\.[0-9]+)?$`)

func namesInterpreter(path string) bool {
	return interpreterName.MatchString(filepath.Base(path))
}

// octalOrSymbolicMode is the interpreter mode a chmod argument leaves: octal,
// or symbolic clauses applied to a readable start; one it cannot read is
// unknown.
func octalOrSymbolicMode(mode string) interpreterMode {
	if bits, err := strconv.ParseUint(mode, 8, 32); err == nil {
		if bits&0o005 == 0o001 {
			return modeExecOnly
		}
		return modeReadable
	}

	return symbolicMode(mode)
}

// symbolicMode applies comma-separated symbolic clauses to a readable start.
func symbolicMode(mode string) interpreterMode {
	others := othersBits{read: true, execute: true}
	for _, clause := range strings.Split(mode, ",") {
		parts := symbolicClause.FindStringSubmatch(clause)
		if parts == nil {
			return modeUnknown
		}
		if parts[1] != "" && !strings.ContainsAny(parts[1], "oa") {
			continue
		}
		if strings.Contains(parts[3], "X") {
			return modeUnknown // X depends on the owner's and group's bits, which this does not model
		}
		others = others.apply(parts[2], parts[3])
	}
	if others.execute && !others.read {
		return modeExecOnly
	}

	return modeReadable
}

// symbolicClause is one chmod clause: who, the operator, and the permissions.
var symbolicClause = regexp.MustCompile(`^([ugoa]*)([-+=])([rwxXst]*)$`)

// othersBits is the read and execute permission others hold.
type othersBits struct{ read, execute bool }

// apply is one clause's operator applied to others' bits.
func (b othersBits) apply(op, perms string) othersBits {
	r, x := strings.Contains(perms, "r"), strings.Contains(perms, "x")
	switch op {
	case "+":
		return othersBits{read: b.read || r, execute: b.execute || x}
	case "-":
		return othersBits{read: b.read && !r, execute: b.execute && !x}
	}

	return othersBits{read: r, execute: x}
}
