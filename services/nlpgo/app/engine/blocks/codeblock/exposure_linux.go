//go:build linux

// What a code block could read that it must not, decided by looking.
//
// A code block runs as the same user as the engine and, on AWS Lambda, as the
// Lambda Web Adapter extension beside it, with no namespace between them. Any
// of those processes that the kernel still counts as dumpable has its
// environment, memory and descriptors open to the code block through /proc, and
// on Lambda that environment carries the function role's credentials.
//
// The engine asks prctl(PR_SET_DUMPABLE, 0) to close its own files, which
// Lambda's seccomp refuses. The kernel offers a second way that needs no
// syscall at all: a process that execs a file its user cannot read is marked
// non-dumpable by exec itself. The image therefore ships the engine, the
// adapter and the interpreter execute-only, and this file checks the outcome
// rather than the route: whatever the platform allowed, is anything left open?
package codeblock

import (
	"bytes"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"syscall"

	"github.com/langwatch/langwatch/pkg/cloudcredentials"
)

// prGetDumpable is PR_GET_DUMPABLE; suidDumpUser is the value it returns for a
// process whose /proc files its own user can read.
const (
	prGetDumpable = 3
	suidDumpUser  = 1
)

// ambientCredentialVariables are the variables a cloud platform puts the
// workload's own identity in. A readable process holding one of them hands it
// to every code block, so finding one disables code blocks.
var ambientCredentialVariables = cloudcredentials.Names()

// credentialFileVariables and credentialFilePaths say where a workload
// identity file may be: the path a variable in the engine's environment names,
// or a path a platform mounts one at.
var (
	credentialFileVariables = cloudcredentials.FileNames()
	credentialFilePaths     = cloudcredentials.UsualFiles()
)

// detectExposure names the first thing a code block could read that it must
// not, or returns "" when there is none. python is the interpreter the
// executor starts; fenced says the runner keeps user code off the Lambda
// runtime API, which needs that interpreter execute-only.
func detectExposure(python string, fenced bool) string {
	if !processHidden() {
		return fmt.Sprintf("the engine's own process files are readable by user code: the platform refused prctl(PR_SET_DUMPABLE) (%s) and the engine's binary is readable; ship it execute-only (mode 0711)", errnoText(hideRefusal))
	}
	if hideRefusal != 0 {
		if path, readable := interpreterReadable(python); readable {
			return fmt.Sprintf("the interpreter cannot hide a run from user code: the platform refused prctl(PR_SET_DUMPABLE) (%s) and %s is readable; ship it execute-only (mode 0711)", errnoText(hideRefusal), path)
		}
	}
	if pid, name, found := readableCredentialHolder(); found {
		return credentialHolderExposure(pid, name)
	}
	if exposure := readableCredentialFile(); exposure != "" {
		return exposure
	}
	return fencedInterpreterExposure(python, fenced)
}

// credentialFileAdvice is the one way out of a readable identity file: the
// engine may need it, so code blocks go to a service that has none.
const credentialFileAdvice = "run code blocks on an NLP service without that workload identity"

// readableCredentialFile names a workload identity file this user can read.
// The engine's environment is hidden from user code, but a file it names is
// not: user code runs as the same user and could open it.
func readableCredentialFile() string {
	for _, name := range credentialFileVariables {
		if path := os.Getenv(name); path != "" && fileReadable(path) {
			return fmt.Sprintf("%s names %s, a cloud credential file user code can read; %s", name, path, credentialFileAdvice)
		}
	}
	for _, path := range credentialFilePaths {
		if fileReadable(path) {
			return fmt.Sprintf("%s is where a platform mounts a workload identity, and user code can read it; %s", path, credentialFileAdvice)
		}
	}
	return ""
}

// fileReadable reports whether path opens for reading as a regular file,
// following symlinks as a platform's mounted tokens use. The open does not
// block, so a FIFO with no writer cannot hold up the engine's start.
func fileReadable(path string) bool {
	fd, err := syscall.Open(path, syscall.O_RDONLY|syscall.O_CLOEXEC|syscall.O_NONBLOCK, 0)
	if err != nil {
		return false
	}
	file := os.NewFile(uintptr(fd), path)
	defer func() { _ = file.Close() }()
	info, err := file.Stat()
	return err == nil && info.Mode().IsRegular()
}

// fencedInterpreterExposure names a readable interpreter where the runner
// fences the Lambda runtime API: hiding a run from it loads ctypes, whose
// types write memory past the fence.
func fencedInterpreterExposure(python string, fenced bool) string {
	if path, readable := interpreterReadable(python); fenced && readable {
		return fmt.Sprintf("the runner cannot keep user code off the Lambda runtime API: %s is readable, so every run would load ctypes to hide itself, and ctypes writes memory past the fence; ship it execute-only (mode 0711)", path)
	}
	return ""
}

// credentialHolderExposure names a readable holder and the advice that fits
// it. Shipping a binary execute-only helps only a process the image starts
// beside the engine (the Lambda adapter); a shell or IDE that started the
// engine, or a process in another PID namespace, needs something else.
func credentialHolderExposure(pid int, name string) string {
	held := fmt.Sprintf("process %d holds %s and its environment is readable by user code", pid, name)
	switch {
	case startedTheEngine(pid):
		return held + "; it started the engine, and /proc shows the environment it was started with, so unsetting " + name + " there is not enough: stop it, and start the engine from a process started without " + name
	case inAnotherPIDNamespace(pid):
		return held + "; it runs in another PID namespace, so stop it, or run the engine in a PID namespace of its own with its own /proc mounted"
	}
	return held + "; ship its binary execute-only (mode 0711)"
}

// startedTheEngine reports whether pid is an ancestor of this process.
func startedTheEngine(pid int) bool {
	for parent, hops := os.Getppid(), 0; parent > 0 && hops < maxAncestryHops; hops++ {
		if parent == pid {
			return true
		}
		entry, ok := readProcEntry(parent)
		if !ok {
			return false
		}
		parent = entry.ppid
	}
	return false
}

// inAnotherPIDNamespace reports whether pid's PID namespace differs from this
// process's. A namespace that cannot be read is not called another.
func inAnotherPIDNamespace(pid int) bool {
	theirs, err := os.Readlink(procPath(pid, "ns/pid"))
	if err != nil {
		return false
	}
	ours, err := os.Readlink(procPath(os.Getpid(), "ns/pid"))
	return err == nil && theirs != ours
}

// processHidden reports whether this process's /proc files are closed to its
// own user. PR_GET_DUMPABLE answers directly; where the platform refuses that
// too, the owner of the files does: the kernel hands them to root once the
// process is no longer dumpable.
func processHidden() bool {
	value, _, errno := syscall.Syscall(syscall.SYS_PRCTL, prGetDumpable, 0, 0)
	if errno == 0 {
		return value != suidDumpUser
	}
	var info syscall.Stat_t
	if err := syscall.Stat(procPath(os.Getpid(), "environ"), &info); err != nil {
		return false
	}
	return int(info.Uid) != os.Geteuid()
}

// interpreterReadable resolves the interpreter and reports whether this user
// can read it. One it cannot read is one exec marks non-dumpable, so the runner
// is hidden before any of its own code runs. A missing interpreter is not an
// exposure: every run then fails to start, which says so itself.
func interpreterReadable(python string) (string, bool) {
	path, err := exec.LookPath(python)
	if err != nil {
		return python, false
	}
	if resolved, err := filepath.EvalSymlinks(path); err == nil {
		path = resolved
	}
	return path, syscall.Access(path, 4 /* R_OK */) == nil
}

// readableCredentialHolder finds a process other than this one whose
// environment this user can read and which carries an ambient credential. The
// engine reads with the same user and no more privilege than a code block, so
// what it can open here a code block can open too.
func readableCredentialHolder() (int, string, bool) {
	self := os.Getpid()
	entries, err := os.ReadDir("/proc")
	if err != nil {
		return 0, "", false
	}
	for _, entry := range entries {
		pid, err := strconv.Atoi(entry.Name())
		if err != nil || pid == self {
			continue
		}
		raw, err := os.ReadFile(procPath(pid, "environ"))
		if err != nil {
			continue
		}
		if name, found := carriesAmbientCredential(raw, ambientCredentialVariables); found {
			return pid, name, true
		}
	}
	return 0, "", false
}

// carriesAmbientCredential reports the first of names set to a non-empty value
// in a NUL-separated environment block.
func carriesAmbientCredential(environ []byte, names []string) (string, bool) {
	for _, kv := range bytes.Split(environ, []byte{0}) {
		for _, name := range names {
			if bytes.HasPrefix(kv, []byte(name+"=")) && len(kv) > len(name)+1 {
				return name, true
			}
		}
	}
	return "", false
}
