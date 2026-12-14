package pi

import (
	"bufio"
	"context"
	"encoding/json"
	"os"
	"testing"
	"time"
)

// The manager names the turn and carries the text; the wrapper decides whether
// it lands in the streaming turn or queues after it.
//
// @scenario "The worker protocol carries a steer for a named turn"
func TestAgent_SteerTurn_WritesOneSteerLine(t *testing.T) {
	readEnd, writeEnd, err := os.Pipe()
	if err != nil {
		t.Fatalf("pipe: %v", err)
	}
	t.Cleanup(func() {
		_ = readEnd.Close()
		_ = writeEnd.Close()
	})
	agent := NewAgent(time.Second)
	agent.stdin = writeEnd

	if err := agent.SteerTurn(context.Background(), "sess", "turn-1", "use US instead"); err != nil {
		t.Fatalf("SteerTurn: %v", err)
	}
	line, err := bufio.NewReader(readEnd).ReadString('\n')
	if err != nil {
		t.Fatalf("read command line: %v", err)
	}
	var got map[string]any
	if err := json.Unmarshal([]byte(line), &got); err != nil {
		t.Fatalf("command line is not JSON: %v (%q)", err, line)
	}
	want := map[string]any{"type": "steer", "turnId": "turn-1", "text": "use US instead"}
	if len(got) != len(want) {
		t.Fatalf("command = %v, want exactly %v", got, want)
	}
	for key, value := range want {
		if got[key] != value {
			t.Errorf("%s = %v, want %v", key, got[key], value)
		}
	}

	if err := agent.SteerTurn(context.Background(), "sess", "", "text"); err == nil {
		t.Error("a steer with no turn id was written")
	}
}
