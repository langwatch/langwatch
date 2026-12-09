// Package lambdaboot starts an evaluator's Lambda image under the AWS Lambda runtime
// interface emulator, with exactly the memory its function is given, and fails when
// start-up runs out of memory, leaves too little free, or the health check fails.
//
// Spec: specs/setup/langevals-lambda-memory.feature
package lambdaboot

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const (
	// BudgetsFile holds each evaluator's Lambda memory in MB.
	BudgetsFile = "infra/docker/langevals-lambda-memory.json"
	// EvaluatorNamePattern is the evaluator names langevals-ci builds its boot matrix from.
	EvaluatorNamePattern = "^[a-z_]+$"
	// lambdaFloorMB is the least memory AWS Lambda gives a function.
	lambdaFloorMB = 128
	emulatorPath  = "/aws-lambda-rie"
	invokePath    = "/2015-03-31/functions/function/invocations"
)

var (
	// ErrOutOfMemory is the image killed for memory before it answered.
	ErrOutOfMemory = errors.New("killed for running out of memory while starting")
	// ErrNoHeadroom is a start-up that left less than a sixth of the budget free.
	ErrNoHeadroom = errors.New("start-up leaves less than a sixth of the budget free")
	// ErrUnhealthy is a health check that did not answer 200.
	ErrUnhealthy = errors.New("the health check did not answer 200")
	// ErrBudgets is a disagreement between the budgets and the evaluators built.
	ErrBudgets = errors.New("evaluator memory budgets")
)

var evaluatorName = regexp.MustCompile(EvaluatorNamePattern)

// healthEvent is an API Gateway HTTP API event for GET /healthcheck.
var healthEvent = []byte(`{"version":"2.0","routeKey":"$default","rawPath":"/healthcheck","rawQueryString":"",` +
	`"headers":{"host":"localhost"},"requestContext":{"http":{"method":"GET","path":"/healthcheck",` +
	`"protocol":"HTTP/1.1","sourceIp":"127.0.0.1","userAgent":"lambdaboot"},"stage":"$default"},"isBase64Encoded":false}`)

// Budgets maps an evaluator to its Lambda memory in MB.
type Budgets map[string]int

// Runner runs a command and answers its standard output.
type Runner func(name string, args ...string) (string, error)

// Deps are the outside calls Boot makes.
type Deps struct {
	Run    Runner
	Invoke func(url string, body []byte) (string, error)
}

// Target is one evaluator image and the memory its function is given.
type Target struct {
	Evaluator string
	Image     string
	Emulator  string
	BudgetMB  int
}

type usage struct {
	peakBytes int64
	oomKills  int
}

// Boot starts the image under the emulator with the target's memory, sends one health
// check, and answers a one-line report, or an error wrapping ErrOutOfMemory,
// ErrNoHeadroom or ErrUnhealthy.
func Boot(deps Deps, t Target) (string, error) {
	command, err := imageCommand(deps.Run, t.Image)
	if err != nil {
		return "", err
	}
	id, err := deps.Run("docker", runArgs(t, command)...)
	if err != nil {
		return "", fmt.Errorf("%s: start the container: %w", t.Evaluator, err)
	}
	id = strings.TrimSpace(id)
	defer func() { _, _ = deps.Run("docker", "rm", "-f", id) }()
	port, err := deps.Run("docker", "port", id, "8080/tcp")
	if err != nil {
		return "", fmt.Errorf("%s: read the emulator's port: %w", t.Evaluator, err)
	}
	answer, invokeErr := deps.Invoke("http://"+firstLine(port)+invokePath, healthEvent)
	used, err := readUsage(deps.Run, id)
	if err != nil {
		if killed(deps.Run, id) {
			return "", fmt.Errorf("%s: %w under its %d MB budget", t.Evaluator, ErrOutOfMemory, t.BudgetMB)
		}
		return "", fmt.Errorf("%s: read the container's memory: %w", t.Evaluator, err)
	}
	if invokeErr != nil && used.oomKills == 0 {
		return "", fmt.Errorf("%s: %w: %w", t.Evaluator, ErrUnhealthy, invokeErr)
	}
	return judge(t, used, answer)
}

// killed answers whether docker says the container was killed for memory: the
// emulator itself, so nothing is left to read.
func killed(run Runner, id string) bool {
	out, err := run("docker", "inspect", "-f", "{{.State.OOMKilled}}", id)
	return err == nil && strings.TrimSpace(out) == "true"
}

func judge(t Target, used usage, answer string) (string, error) {
	peakMB := used.peakBytes >> 20
	limitBytes := int64(t.BudgetMB) << 20 * 5 / 6
	limitMB := limitBytes >> 20
	switch {
	case used.oomKills > 0:
		return "", fmt.Errorf("%s: %w under its %d MB budget", t.Evaluator, ErrOutOfMemory, t.BudgetMB)
	case healthStatus(answer) != http.StatusOK:
		return "", fmt.Errorf("%s: %w; it answered %q", t.Evaluator, ErrUnhealthy, answer)
	case used.peakBytes > limitBytes:
		return "", fmt.Errorf("%s: %w: start-up peak %d MB of %d MB, the most allowed is %d MB",
			t.Evaluator, ErrNoHeadroom, peakMB, t.BudgetMB, limitMB)
	}
	return fmt.Sprintf("%s: start-up peak %d MB of %d MB (%d%%)", t.Evaluator, peakMB, t.BudgetMB, peakMB*100/int64(t.BudgetMB)), nil
}

func healthStatus(answer string) int {
	var reply struct {
		StatusCode int `json:"statusCode"`
	}
	if json.Unmarshal([]byte(answer), &reply) != nil {
		return 0
	}
	return reply.StatusCode
}

// imageCommand answers the image's own entrypoint and command, which the emulator runs.
func imageCommand(run Runner, image string) ([]string, error) {
	out, err := run("docker", "image", "inspect", "-f", "{{json .Config.Entrypoint}}|{{json .Config.Cmd}}", image)
	if err != nil {
		return nil, fmt.Errorf("inspect %s: %w", image, err)
	}
	entrypoint, cmd, found := strings.Cut(strings.TrimSpace(out), "|")
	if !found {
		return nil, fmt.Errorf("inspect %s: unexpected answer %q", image, out)
	}
	var command, rest []string
	if err := json.Unmarshal([]byte(entrypoint), &command); err != nil {
		return nil, fmt.Errorf("inspect %s entrypoint: %w", image, err)
	}
	if err := json.Unmarshal([]byte(cmd), &rest); err != nil {
		return nil, fmt.Errorf("inspect %s cmd: %w", image, err)
	}
	return append(command, rest...), nil
}

func runArgs(t Target, command []string) []string {
	memory := strconv.Itoa(t.BudgetMB) + "m"
	args := []string{
		"run", "-d",
		"--memory", memory, "--memory-swap", memory,
		"-e", "AWS_LAMBDA_FUNCTION_MEMORY_SIZE=" + strconv.Itoa(t.BudgetMB),
		"-v", t.Emulator + ":" + emulatorPath + ":ro",
		"-p", "127.0.0.1::8080",
		"--entrypoint", emulatorPath,
		t.Image,
	}
	return append(args, command...)
}

// readUsage reads the container's out-of-memory kills and the sum of its processes'
// peak resident memory. Not the cgroup's memory.peak: that counts page cache, which
// fills whatever room there is and would make the check depend on the runner.
// A missing kill count or peak is an error, never a zero that passes.
func readUsage(run Runner, id string) (usage, error) {
	out, err := run("docker", "exec", id, "sh", "-c", "cat /sys/fs/cgroup/memory.events; cat /proc/[0-9]*/status")
	if err != nil {
		return usage{}, err
	}
	kills, err := values(out, "oom_kill")
	if err != nil {
		return usage{}, err
	}
	peaks, err := values(out, "VmHWM:")
	if err != nil {
		return usage{}, err
	}
	if len(kills) != 1 || len(peaks) == 0 {
		return usage{}, fmt.Errorf("no cgroup v2 oom_kill count or no process peak (VmHWM) in %q", out)
	}
	used := usage{oomKills: int(kills[0])}
	for _, kB := range peaks {
		used.peakBytes += kB << 10
	}
	return used, nil
}

// values answers the number after name on every line that starts with it.
func values(out, name string) ([]int64, error) {
	var found []int64
	for _, line := range strings.Split(out, "\n") {
		fields := strings.Fields(line)
		if len(fields) < 2 || fields[0] != name {
			continue
		}
		value, err := strconv.ParseInt(fields[1], 10, 64)
		if err != nil {
			return nil, fmt.Errorf("%q: %w", line, err)
		}
		found = append(found, value)
	}
	return found, nil
}

func firstLine(s string) string {
	line, _, _ := strings.Cut(strings.TrimSpace(s), "\n")
	return line
}

// ReadBudgets reads the evaluator memory budgets.
func ReadBudgets(path string) (Budgets, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var file struct {
		Evaluators Budgets `json:"evaluators"`
	}
	if err := json.Unmarshal(raw, &file); err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	return file.Evaluators, nil
}

// CheckCoverage fails unless every built evaluator, and only those, has a budget of at
// least Lambda's floor, under a name langevals-ci's boot matrix keeps.
func CheckCoverage(budgets Budgets, built []string) error {
	var problems []string
	for _, name := range built {
		if _, ok := budgets[name]; !ok {
			problems = append(problems, name+" is built but has no budget")
		}
	}
	for name, mb := range budgets {
		problems = append(problems, budgetProblems(name, mb, built)...)
	}
	if len(problems) > 0 {
		slices.Sort(problems)
		return fmt.Errorf("%w: %s", ErrBudgets, strings.Join(problems, "; "))
	}
	return nil
}

func budgetProblems(name string, mb int, built []string) []string {
	var problems []string
	if !slices.Contains(built, name) {
		problems = append(problems, name+" has a budget but is not built")
	}
	if mb < lambdaFloorMB {
		problems = append(problems, fmt.Sprintf("%s has %d MB, under Lambda's %d MB", name, mb, lambdaFloorMB))
	}
	if !evaluatorName.MatchString(name) {
		problems = append(problems, fmt.Sprintf("%s is not a name langevals-ci boots (%s)", name, EvaluatorNamePattern))
	}
	return problems
}

// ExecRunner runs commands on this machine, answering stderr in the error.
func ExecRunner(name string, args ...string) (string, error) {
	var stderr bytes.Buffer
	cmd := exec.CommandContext(context.Background(), name, args...)
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		return "", errors.Join(err, errors.New(strings.TrimSpace(stderr.String())))
	}
	return string(out), nil
}

// HTTPInvoke posts an event to the emulator; start-up runs inside this one call.
// Only a connection refused, reset or closed before any answer is tried again:
// once an answer has started, another attempt would start the runtime twice.
func HTTPInvoke(url string, body []byte) (string, error) {
	client := &http.Client{Timeout: 5 * time.Minute}
	for attempt := 1; ; attempt++ {
		answer, err := post(client, url, body)
		if err == nil || !droppedBeforeAnswer(err) || attempt == 10 {
			return answer, err
		}
		time.Sleep(time.Second)
	}
}

// errNoAnswer marks a failure before any byte of the answer arrived.
var errNoAnswer = errors.New("no answer")

func droppedBeforeAnswer(err error) bool {
	return errors.Is(err, errNoAnswer) &&
		(errors.Is(err, syscall.ECONNREFUSED) || errors.Is(err, syscall.ECONNRESET) || errors.Is(err, io.EOF))
}

func post(client *http.Client, url string, body []byte) (string, error) {
	req, err := http.NewRequestWithContext(context.Background(), http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		return "", err
	}
	resp, err := client.Do(req)
	if err != nil {
		return "", fmt.Errorf("%w: %w", errNoAnswer, err)
	}
	defer resp.Body.Close()
	answer, err := io.ReadAll(resp.Body)
	return string(answer), err
}
