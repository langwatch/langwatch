package fileregistry

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/langwatch/langwatch/tools/thuishaven/domain"
)

func writeSelectionJSON(t *testing.T, dir, body string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(dir, ".haven.json"), []byte(body), 0o644); err != nil {
		t.Fatalf("write .haven.json: %v", err)
	}
}

// .haven.json is a file in the developer's worktree, so it gets hand-edited,
// hand-merged and truncated. Decoded straight into a Selection, every key it
// does not mention reads as false — so a file naming only the service someone
// turned on silently takes gateway and nlp off the stack, and the developer's
// next `haven up` runs an app with no NLP engine and no gateway for no stated
// reason.
//
// @scenario "A selection file that names only some services keeps the defaults for the rest"
func TestReadSelectionKeepsDefaultsForServicesTheFileNeverNames(t *testing.T) {
	s := New(t.TempDir())

	t.Run("given a file that states only the service it turns on", func(t *testing.T) {
		dir := t.TempDir()
		writeSelectionJSON(t, dir, `{"services":{"langy":true}}`)

		t.Run("when the selection is read", func(t *testing.T) {
			sel, ok := s.ReadSelection(dir)
			if !ok {
				t.Fatal("a file stating a service was treated as never written")
			}
			if !sel.Langy {
				t.Error("langy is off; the one thing the file states was ignored")
			}
			def := domain.DefaultSelection()
			if sel.Gateway != def.Gateway || sel.NLP != def.NLP {
				t.Errorf("gateway=%v nlp=%v, want the defaults %v/%v — an unnamed service is not a disabled one",
					sel.Gateway, sel.NLP, def.Gateway, def.NLP)
			}
		})
	})

	t.Run("given a file that turns a defaulted-on service off", func(t *testing.T) {
		dir := t.TempDir()
		writeSelectionJSON(t, dir, `{"services":{"nlp":false}}`)

		t.Run("when the selection is read", func(t *testing.T) {
			sel, ok := s.ReadSelection(dir)
			if !ok {
				t.Fatal("a file stating a service was treated as never written")
			}
			// Stated false has to survive, or "keep the defaults" would quietly
			// become "you may never turn anything off".
			if sel.NLP {
				t.Error("nlp is on; the file says false and stated beats default")
			}
			if !sel.Gateway {
				t.Error("gateway lost its default because a sibling key was stated")
			}
		})
	})

	t.Run("given a file that states no services at all", func(t *testing.T) {
		for name, body := range map[string]string{
			"empty object":        `{}`,
			"null services":       `{"services":null}`,
			"unrelated keys only": `{"note":"scratch"}`,
		} {
			t.Run("when the selection is read from "+name, func(t *testing.T) {
				dir := t.TempDir()
				writeSelectionJSON(t, dir, body)
				if _, ok := s.ReadSelection(dir); ok {
					t.Error("a file naming no service reported a selection; the caller must fall back to the default")
				}
			})
		}
	})

	t.Run("given no file at all", func(t *testing.T) {
		t.Run("when the selection is read", func(t *testing.T) {
			if _, ok := s.ReadSelection(t.TempDir()); ok {
				t.Error("a worktree that never chose reported a selection")
			}
		})
	})

	t.Run("given a half-written file", func(t *testing.T) {
		dir := t.TempDir()
		writeSelectionJSON(t, dir, `{"services":{"gateway":tr`)

		t.Run("when the selection is read", func(t *testing.T) {
			if _, ok := s.ReadSelection(dir); ok {
				t.Error("unparseable JSON reported a selection")
			}
		})
	})
}

// A worktree's .haven.json may still carry the developer-tool lanes'
// pre-rename spellings. "storybook" still decodes onto design-system, and the
// new key wins when a file somehow states both. Mail-room's old "mail" shim
// is retired: that key now states the mail sink lane, so a pre-rename file's
// "mail": true reads as the sink (its default anyway) and the mail room is
// turned on again by hand.
//
// @scenario "A stored old-name developer-tool selection migrates on load"
func TestReadSelectionMigratesTheOldDeveloperToolNames(t *testing.T) {
	s := New(t.TempDir())

	t.Run("given a file written before the rename", func(t *testing.T) {
		dir := t.TempDir()
		writeSelectionJSON(t, dir, `{"services":{"storybook":true,"mail":true}}`)

		t.Run("when the selection is read", func(t *testing.T) {
			sel, ok := s.ReadSelection(dir)
			if !ok {
				t.Fatal("a file stating the old names was treated as never written")
			}
			if !sel.DesignSystem {
				t.Errorf("got %+v, want the design system read back on from its old key", sel)
			}
			if sel.MailRoom {
				t.Errorf("got %+v, want the mail room left off: the old \"mail\" spelling now states the sink", sel)
			}
			if !sel.Mail {
				t.Errorf("got %+v, want \"mail\": true read as the mail sink lane", sel)
			}
		})

		t.Run("when it is re-saved, the file switches to the new keys", func(t *testing.T) {
			sel, ok := s.ReadSelection(dir)
			if !ok {
				t.Fatal("a file stating the old names was treated as never written")
			}
			if err := s.WriteSelection(dir, sel); err != nil {
				t.Fatalf("WriteSelection: %v", err)
			}
			b, err := os.ReadFile(selectionPath(dir))
			if err != nil {
				t.Fatalf("read back: %v", err)
			}
			var raw struct {
				Services map[string]any `json:"services"`
			}
			if err := json.Unmarshal(b, &raw); err != nil {
				t.Fatalf("written file is not valid JSON: %v", err)
			}
			if _, stated := raw.Services["storybook"]; stated {
				t.Error("the re-saved file still carries the old \"storybook\" key")
			}
			if v, _ := raw.Services["mail"].(bool); !v {
				t.Error("the re-saved file does not state \"mail\": true for the sink lane")
			}
			if v, _ := raw.Services["design-system"].(bool); !v {
				t.Error("the re-saved file does not state \"design-system\": true")
			}
			if v, stated := raw.Services["mail-room"].(bool); !stated || v {
				t.Error("the re-saved file should state \"mail-room\": false under its own key")
			}
		})
	})

	t.Run("given a file naming both the old and the new key", func(t *testing.T) {
		dir := t.TempDir()
		writeSelectionJSON(t, dir, `{"services":{"storybook":false,"design-system":true}}`)

		t.Run("when the selection is read, the new key wins", func(t *testing.T) {
			sel, ok := s.ReadSelection(dir)
			if !ok {
				t.Fatal("a file stating a service was treated as never written")
			}
			if !sel.DesignSystem {
				t.Error("got design-system off, want the new key (true) to win over the old one (false)")
			}
		})
	})
}

// A file naming a service haven does not run keeps every other choice in it,
// and the next write leaves the unknown key out.
func TestReadSelectionIgnoresAServiceItDoesNotKnow(t *testing.T) {
	s, dir := New(t.TempDir()), t.TempDir()
	writeSelectionJSON(t, dir, `{"mode":"saas","services":{"nlp":false,"langy":true,"langevals":true}}`)

	want := domain.DefaultSelection()
	want.Mode, want.NLP, want.Langy = "saas", false, true
	got, ok := s.ReadSelection(dir)
	if !ok || got != want {
		t.Fatalf("read %+v, %v; want %+v", got, ok, want)
	}
	if err := s.WriteSelection(dir, got); err != nil {
		t.Fatal(err)
	}
	written, err := os.ReadFile(selectionPath(dir))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(written), "langevals") {
		t.Errorf("the re-saved file still names langevals:\n%s", written)
	}
}

// The read side keeps defaults for what a file does not state; the write side
// must never lean on that, or a service haven itself turned off would come back
// on the next read.
func TestWriteSelectionStatesEveryService(t *testing.T) {
	s := New(t.TempDir())

	t.Run("given a selection with everything off", func(t *testing.T) {
		dir := t.TempDir()
		off := domain.Selection{}

		t.Run("when it is written and read back", func(t *testing.T) {
			if err := s.WriteSelection(dir, off); err != nil {
				t.Fatalf("WriteSelection: %v", err)
			}

			b, err := os.ReadFile(selectionPath(dir))
			if err != nil {
				t.Fatalf("read back: %v", err)
			}
			var raw struct {
				Services map[string]any `json:"services"`
			}
			if err := json.Unmarshal(b, &raw); err != nil {
				t.Fatalf("written file is not valid JSON: %v", err)
			}
			for _, svc := range domain.SelectableServices {
				key := svc
				if svc == "payment" {
					key = "paymentsim" // stored under its own key; see store.go
				}
				if _, stated := raw.Services[key]; !stated {
					t.Errorf("written file omits %q, so reading it back would restore its default", svc)
				}
			}

			got, ok := s.ReadSelection(dir)
			if !ok {
				t.Fatal("a written selection read back as never written")
			}
			if got != off {
				t.Errorf("read back %+v, want %+v — a round trip must not change the stack", got, off)
			}
		})
	})

	t.Run("given a selection with everything on", func(t *testing.T) {
		dir := t.TempDir()
		on := domain.Selection{Gateway: true, NLP: true, Langy: true, IDP: true}

		t.Run("when it is written and read back", func(t *testing.T) {
			if err := s.WriteSelection(dir, on); err != nil {
				t.Fatalf("WriteSelection: %v", err)
			}
			got, ok := s.ReadSelection(dir)
			if !ok {
				t.Fatal("a written selection read back as never written")
			}
			if got != on {
				t.Errorf("read back %+v, want %+v", got, on)
			}
		})
	})
}

// The durations file holds every command's estimate in one map, and each
// writer publishes the whole map. Without a lock across the read and the
// write, two runs finishing together each write a map built before the other's
// update, and the later writer drops the earlier one's key — which reads back
// as a command nobody has ever timed.
//
// @scenario "Timings survive several runs finishing at once"
func TestObserveDurationKeepsEveryKeyWhenRunsFinishTogether(t *testing.T) {
	t.Run("given many runs recording different commands at the same moment", func(t *testing.T) {
		store := New(t.TempDir())
		keys := []string{"unit", "integration", "typecheck", "lint", "oxlint", "tsgo"}

		var wg sync.WaitGroup
		for _, key := range keys {
			wg.Add(1)
			go func() {
				defer wg.Done()
				store.ObserveDuration(key, 30*time.Second)
			}()
		}
		wg.Wait()

		t.Run("every one of them is still there afterwards", func(t *testing.T) {
			for _, key := range keys {
				if store.ObservedDuration(key) == 0 {
					t.Fatalf("%q was overwritten by another writer, so it reads as never observed", key)
				}
			}
		})
	})
}

// @scenario "Reaping is recorded as it happens"
func TestReapEventsPersistBoundedNewestLast(t *testing.T) {
	s := New(t.TempDir())

	if got := s.ReapEvents(); len(got) != 0 {
		t.Fatalf("an absent record must read empty, got %d events", len(got))
	}
	for i := range domain.ReapEventCap + 5 {
		ev := domain.ReapEvent{At: time.Unix(int64(i), 0), Kind: "testcontainer", Target: "tc-ryuk", Reason: "leaked"}
		if err := s.AppendReapEvent(ev); err != nil {
			t.Fatalf("append: %v", err)
		}
	}

	events := s.ReapEvents()
	if len(events) != domain.ReapEventCap {
		t.Fatalf("record must cap at %d, got %d", domain.ReapEventCap, len(events))
	}
	if !events[len(events)-1].At.Equal(time.Unix(int64(domain.ReapEventCap+4), 0)) {
		t.Fatal("the newest event must survive the cap, oldest dropped")
	}
	if events[0].At.Equal(time.Unix(0, 0)) {
		t.Fatal("the oldest event past the cap must be dropped")
	}
}

// @scenario "haven machine slot explain shows each holder and waiter with class, age and effective priority"
func TestWaiterSnapshotsListsLiveRegistrations(t *testing.T) {
	s := New(t.TempDir())

	if got := s.WaiterSnapshots("checks"); got != nil {
		t.Fatalf("an empty registry must report no waiters, got %v", got)
	}

	queuedAt := time.Now().Add(-90 * time.Second)
	release, err := s.ClaimWaiter(os.Getpid(), "checks", WaiterClaim{
		Command:  "pnpm test:unit",
		Caller:   domain.SubAgent,
		AgentID:  "agent_7",
		QueuedAt: queuedAt,
	})
	if err != nil {
		t.Fatalf("claim: %v", err)
	}
	defer release()

	got := s.WaiterSnapshots("checks")
	if len(got) != 1 {
		t.Fatalf("expected 1 waiter, got %d", len(got))
	}
	if got[0].PID != os.Getpid() || got[0].Caller != domain.SubAgent || got[0].AgentID != "agent_7" {
		t.Fatalf("waiter snapshot lost its own fields: %+v", got[0])
	}
	if !got[0].QueuedAt.Equal(queuedAt) {
		t.Fatalf("queuedAt = %v, want %v", got[0].QueuedAt, queuedAt)
	}

	release()
	if got := s.WaiterSnapshots("checks"); len(got) != 0 {
		t.Fatalf("a released waiter must not still be listed, got %v", got)
	}
}

// @scenario "haven machine slot explain shows each holder and waiter with class, age and effective priority"
func TestWaiterSnapshotsDropsDeadAndExpiredEntries(t *testing.T) {
	s := New(t.TempDir())
	dir := s.waitersDir("checks")
	if err := os.MkdirAll(dir, 0o750); err != nil {
		t.Fatalf("mkdir: %v", err)
	}

	// A pid nothing alive uses.
	deadPID := 999999
	writeWaiterFixture(t, dir, deadPID, WaiterClaim{Command: "x", QueuedAt: time.Now()})

	// A live pid (this test process) whose marker is far older than the TTL.
	writeWaiterFixture(t, dir, os.Getpid(), WaiterClaim{Command: "x", QueuedAt: time.Now().Add(-3 * WaiterClaimTTL)})

	if got := s.WaiterSnapshots("checks"); len(got) != 0 {
		t.Fatalf("a dead pid and an expired marker must both be dropped, got %v", got)
	}
	if _, err := os.Stat(filepath.Join(dir, strconv.Itoa(deadPID)+".json")); !os.IsNotExist(err) {
		t.Fatal("a dead pid's marker must be swept as it is found")
	}
}

// @scenario "A malformed entry from another branch cannot crash the queue"
func TestWaiterSnapshotsDropsAnUnparseableEntry(t *testing.T) {
	s := New(t.TempDir())
	dir := s.waitersDir("checks")
	if err := os.MkdirAll(dir, 0o750); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dir, strconv.Itoa(os.Getpid())+".json"), []byte("not json"), 0o644); err != nil {
		t.Fatalf("write: %v", err)
	}

	if got := s.WaiterSnapshots("checks"); len(got) != 0 {
		t.Fatalf("a malformed entry must be dropped rather than crash the reader, got %v", got)
	}
}

func writeWaiterFixture(t *testing.T, dir string, pid int, claim WaiterClaim) {
	t.Helper()
	b, err := json.Marshal(claim)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dir, strconv.Itoa(pid)+".json"), b, 0o644); err != nil {
		t.Fatalf("write: %v", err)
	}
}

func TestHolderSnapshotsListsLiveClaimsAndDropsStaleOnes(t *testing.T) {
	s := New(t.TempDir())
	if got := s.HolderSnapshots("checks"); got != nil {
		t.Fatalf("no holders registered, got %v", got)
	}
	release, err := s.ClaimHolder(os.Getpid(), "checks", HolderClaim{Label: "lint", StartedAt: time.Now()})
	if err != nil {
		t.Fatal(err)
	}
	got := s.HolderSnapshots("checks")
	if len(got) != 1 || got[0].PID != os.Getpid() || got[0].Label != "lint" {
		t.Fatalf("want the one live holder, got %v", got)
	}
	release()
	if got := s.HolderSnapshots("checks"); len(got) != 0 {
		t.Fatalf("a released holder must disappear, got %v", got)
	}
	expired, err := s.ClaimHolder(os.Getpid(), "checks", HolderClaim{Label: "old", StartedAt: time.Now().Add(-2 * HeavyRunClaimTTL)})
	if err != nil {
		t.Fatal(err)
	}
	defer expired()
	if got := s.HolderSnapshots("checks"); len(got) != 0 {
		t.Fatalf("a claim past the TTL must be dropped, got %v", got)
	}
}

// @scenario "Every haven stack runs paymentsim unless the worktree turned it off"
func TestReadSelectionIgnoresTheOptInEraPaymentKey(t *testing.T) {
	s := New(t.TempDir())
	dir := t.TempDir()
	writeSelectionJSON(t, dir, `{"services":{"payment":false}}`)
	if sel, _ := s.ReadSelection(dir); !sel.Payment {
		t.Error(`"payment": false from the opt-in era turned paymentsim off`)
	}
	writeSelectionJSON(t, dir, `{"services":{"paymentsim":false}}`)
	if sel, _ := s.ReadSelection(dir); sel.Payment {
		t.Error(`a stated "paymentsim": false (haven up -payment) was ignored`)
	}
}

// @scenario "The stack mode is not sticky"
// A file an older haven wrote with a saved mode reads as still, and the next write drops the keys.
func TestSelectionIgnoresAndDropsTheRetiredModes(t *testing.T) {
	s, dir := New(t.TempDir()), t.TempDir()
	writeSelectionJSON(t, dir, `{"held":true,"watch":true,"watch-ui":true,"bundled-ui":true,"dev-ui":true,"services":{}}`)
	got, ok := s.ReadSelection(dir)
	if !ok || !got.IsStill() || !got.IsBuiltUI() {
		t.Fatalf("a saved mode should read as still, got %+v ok=%v", got, ok)
	}
	if err := s.WriteSelection(dir, got); err != nil {
		t.Fatalf("WriteSelection: %v", err)
	}
	b, err := os.ReadFile(selectionPath(dir))
	if err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"held", `"watch"`, "watch-ui", "bundled-ui", "dev-ui"} {
		if strings.Contains(string(b), key) {
			t.Errorf("the next write kept %s:\n%s", key, b)
		}
	}
}

// @scenario "The ui, api and worker switch off and on as one"
func TestTheAppSwitchSticksAndAnOlderFileKeepsTheAppOn(t *testing.T) {
	s, dir := New(t.TempDir()), t.TempDir()
	off := domain.DefaultSelection()
	off.AppOff = true
	if err := s.WriteSelection(dir, off); err != nil {
		t.Fatal(err)
	}
	if got, ok := s.ReadSelection(dir); !ok || got != off {
		t.Errorf("read back %+v, want the app still off", got)
	}
	if err := os.WriteFile(selectionPath(dir), []byte(`{"services":{"mail":false}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if got, _ := s.ReadSelection(dir); got.AppOff {
		t.Error("a file written before the app switch turned the app off")
	}
}
