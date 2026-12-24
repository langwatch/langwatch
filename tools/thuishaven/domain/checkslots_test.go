package domain

import (
	"testing"
	"time"
)

const checkGiB = uint64(1) << 30

// @scenario "haven derives the same limit the JavaScript queue would"
func TestResolveCheckSlots(t *testing.T) {
	// @scenario "The default limit is derived from the machine"
	t.Run("given no explicit limit on a developer machine", func(t *testing.T) {
		cases := []struct {
			name string
			ram  uint64
			cpus int
			want int
		}{
			{"18 GiB / 11 cores: memory allows 3, cores allow 2", 18 * checkGiB, 11, 2},
			{"64 GiB / 16 cores: memory allows 10, cores allow 4", 64 * checkGiB, 16, 4},
			{"a small machine never resolves below one", 4 * checkGiB, 2, 1},
		}
		for _, c := range cases {
			t.Run(c.name, func(t *testing.T) {
				slots, source := ResolveCheckSlots(CheckMachine{TotalRAMBytes: c.ram, NumCPU: c.cpus, Pressure: Green}, CheckEnv{})
				if slots != c.want || source != "machine" {
					t.Fatalf("got %d from %q, want %d from machine", slots, source, c.want)
				}
			})
		}
	})

	// @scenario "An explicit limit is honored"
	// @scenario "The limit can be turned off"
	t.Run("given an explicit CHECK_SLOTS", func(t *testing.T) {
		if slots, source := ResolveCheckSlots(CheckMachine{TotalRAMBytes: 18 * checkGiB, NumCPU: 11, Pressure: Green}, CheckEnv{CheckSlots: "5", CI: "true"}); slots != 5 || source != "CHECK_SLOTS" {
			t.Fatalf("an explicit limit must win, even under CI: got %d from %q", slots, source)
		}
		if slots, _ := ResolveCheckSlots(CheckMachine{TotalRAMBytes: 18 * checkGiB, NumCPU: 11, Pressure: Green}, CheckEnv{CheckSlots: "off", CI: ""}); slots != 0 {
			t.Fatalf("off must disable the gate, got %d", slots)
		}
		if slots, source := ResolveCheckSlots(CheckMachine{TotalRAMBytes: 18 * checkGiB, NumCPU: 11, Pressure: Green}, CheckEnv{CheckSlots: "bananas", CI: ""}); slots != 2 || source != "machine" {
			t.Fatalf("a typo must fall back to the derived limit, got %d from %q", slots, source)
		}
	})

	// @scenario "CI does not queue by default"
	t.Run("given CI without an explicit limit", func(t *testing.T) {
		if slots, source := ResolveCheckSlots(CheckMachine{TotalRAMBytes: 18 * checkGiB, NumCPU: 11, Pressure: Green}, CheckEnv{CheckSlots: "", CI: "true"}); slots != 0 || source != "CI" {
			t.Fatalf("CI must not queue, got %d from %q", slots, source)
		}
		if slots, _ := ResolveCheckSlots(CheckMachine{TotalRAMBytes: 18 * checkGiB, NumCPU: 11, Pressure: Green}, CheckEnv{CheckSlots: "", CI: "false"}); slots != 2 {
			t.Fatalf("CI=false is not CI, got %d", slots)
		}
	})

	// @scenario "Memory pressure narrows the queue to one run"
	t.Run("given a machine under memory pressure", func(t *testing.T) {
		for _, level := range []Pressure{Amber, Red} {
			if slots, source := ResolveCheckSlots(CheckMachine{TotalRAMBytes: 64 * checkGiB, NumCPU: 16, Pressure: level}, CheckEnv{}); slots != 1 || source != "pressure" {
				t.Fatalf("under %s the derived limit must narrow to 1, got %d from %q", level, slots, source)
			}
		}
		if slots, source := ResolveCheckSlots(CheckMachine{TotalRAMBytes: 64 * checkGiB, NumCPU: 16, Pressure: Red}, CheckEnv{CheckSlots: "3"}); slots != 3 || source != "CHECK_SLOTS" {
			t.Fatalf("an explicit limit must still win under pressure, got %d from %q", slots, source)
		}
		if slots, source := ResolveCheckSlots(CheckMachine{TotalRAMBytes: 64 * checkGiB, NumCPU: 16, Pressure: Red}, CheckEnv{CI: "true"}); slots != 0 || source != "CI" {
			t.Fatalf("CI must stay unqueued under pressure, got %d from %q", slots, source)
		}
	})

	// @scenario "haven ignores an agent's gate-off the same way"
	// @scenario "An agent shell cannot turn the queue off"
	// @scenario "A run the queue spawned itself stays unqueued in an agent shell"
	t.Run("given a gate-off from an agent shell", func(t *testing.T) {
		machine := CheckMachine{TotalRAMBytes: 18 * checkGiB, NumCPU: 11, Pressure: Green}
		for _, raw := range []string{"0", "off", "none", "unlimited", "false"} {
			if slots, source := ResolveCheckSlots(machine, CheckEnv{CheckSlots: raw, Claudecode: "1"}); slots != 2 || source != "machine" {
				t.Fatalf("CHECK_SLOTS=%s from an agent shell must fall back to the derived limit, got %d from %q", raw, slots, source)
			}
		}
		if slots, source := ResolveCheckSlots(machine, CheckEnv{CheckSlots: "0", Claudecode: ""}); slots != 0 || source != "CHECK_SLOTS" {
			t.Fatalf("a person's gate-off must still work, got %d from %q", slots, source)
		}
		if slots, source := ResolveCheckSlots(machine, CheckEnv{CheckSlots: "0", Claudecode: "1", HeldByQueue: true}); slots != 0 || source != "held" {
			t.Fatalf("a run the queue spawned must stay unqueued, got %d from %q", slots, source)
		}
		if slots, source := ResolveCheckSlots(machine, CheckEnv{CheckSlots: "1", Claudecode: "1"}); slots != 1 || source != "CHECK_SLOTS" {
			t.Fatalf("an explicit positive limit is not a gate-off and must win, got %d from %q", slots, source)
		}
	})
}

func TestGateOffIgnored(t *testing.T) {
	cases := []struct {
		name string
		env  CheckEnv
		want bool
	}{
		{"an agent's gate-off is the refused case", CheckEnv{CheckSlots: "0", Claudecode: "1"}, true},
		{"a person's gate-off is honored", CheckEnv{CheckSlots: "0"}, false},
		{"a run the queue spawned is honored", CheckEnv{CheckSlots: "0", Claudecode: "1", HeldByQueue: true}, false},
		{"a positive limit asks for no gate-off", CheckEnv{CheckSlots: "2", Claudecode: "1"}, false},
		{"an unset variable asks for nothing", CheckEnv{Claudecode: "1"}, false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := GateOffIgnored(c.env); got != c.want {
				t.Fatalf("GateOffIgnored = %v, want %v", got, c.want)
			}
		})
	}
}

func TestCheckGoMemLimit(t *testing.T) {
	// @scenario "The soft cap stays inside what a run can meet"
	t.Run("half the machine, clamped to three and six gibibytes", func(t *testing.T) {
		for ram, want := range map[uint64]string{
			4 * checkGiB:  "3GiB",
			8 * checkGiB:  "4GiB",
			18 * checkGiB: "6GiB",
			64 * checkGiB: "6GiB",
		} {
			if got := CheckGoMemLimit(ram, "", Green); got != want {
				t.Fatalf("CheckGoMemLimit(%d) = %q, want %q", ram, got, want)
			}
		}
	})

	t.Run("an operator's explicit limit always wins", func(t *testing.T) {
		if got := CheckGoMemLimit(18*checkGiB, "2GiB", Green); got != "2GiB" {
			t.Fatalf("got %q, want the operator's 2GiB", got)
		}
		if got := CheckGoMemLimit(18*checkGiB, "8GiB", Red); got != "8GiB" {
			t.Fatalf("got %q, want the operator's 8GiB even under pressure", got)
		}
	})

	// @scenario "Memory pressure lowers the memory ceiling to the floor"
	t.Run("a pressured machine gets the floor whatever its size", func(t *testing.T) {
		for _, level := range []Pressure{Amber, Red} {
			if got := CheckGoMemLimit(64*checkGiB, "", level); got != "3GiB" {
				t.Fatalf("under %s a 64 GiB machine must still resolve the floor, got %q", level, got)
			}
		}
	})
}

// @scenario "A run's parallelism is the units it holds, on every machine"
// @scenario "An operator's explicit parallelism wins, up to the units held"
func TestCheckGoMaxProcs(t *testing.T) {
	for units, want := range map[int]string{2: "2", 4: "4", 0: "1"} {
		if got := CheckGoMaxProcs(units, ""); got != want {
			t.Fatalf("CheckGoMaxProcs(%d) = %q, want %q", units, got, want)
		}
	}
	if got := CheckGoMaxProcs(2, "8"); got != "8" {
		t.Fatalf("got %q, want the operator's 8", got)
	}
}

// @scenario "The budget is counted in core units and narrows with pressure"
func TestResolveCheckUnits(t *testing.T) {
	machine := func(p Pressure) CheckMachine {
		return CheckMachine{TotalRAMBytes: 64 * checkGiB, NumCPU: 10, Pressure: p}
	}
	for level, want := range map[Pressure]int{Green: 8, Amber: 4, Red: 2} {
		if got, _ := ResolveCheckUnits(machine(level), CheckEnv{}); got != want {
			t.Fatalf("%s: %d units, want %d", level, got, want)
		}
	}
	if got, _ := ResolveCheckUnits(CheckMachine{TotalRAMBytes: 8 * checkGiB, NumCPU: 10}, CheckEnv{}); got != 2 {
		t.Fatalf("an 8 GiB machine is bounded by memory to 2 units, got %d", got)
	}
	if got, src := ResolveCheckUnits(machine(Red), CheckEnv{CheckSlots: "3"}); got != 6 || src != "CHECK_SLOTS" {
		t.Fatalf("CHECK_SLOTS=3 is 6 units, got %d from %s", got, src)
	}
	if got, _ := ResolveCheckUnits(machine(Green), CheckEnv{CheckSlots: "0"}); got != 0 {
		t.Fatalf("a person's gate-off is no budget, got %d", got)
	}
	if got, _ := ResolveCheckUnits(machine(Green), CheckEnv{CI: "true"}); got != 0 {
		t.Fatalf("CI queues nothing, got %d", got)
	}
}

// @scenario "Each class takes its weight in units"
func TestSlotWeight(t *testing.T) {
	cases := []struct {
		class   SlotClass
		workers string
		want    int
	}{
		{ClassCheck, "", 2}, {ClassTypecheck, "9", 2}, {ClassLint, "", 2}, {ClassBuild, "", 2},
		{ClassTest, "", 2}, {ClassTest, "3", 3}, {ClassTest, "8", 4}, {ClassTest, "1", 1}, {ClassTest, "x", 2},
	}
	for _, c := range cases {
		if got := SlotWeight(c.class, c.workers); got != c.want {
			t.Fatalf("SlotWeight(%s, %q) = %d, want %d", c.class, c.workers, got, c.want)
		}
	}
	if _, err := ParseSlotClass("tests"); err == nil {
		t.Fatal("an unknown class must be refused")
	}
	if class, err := ParseSlotClass(""); err != nil || class != ClassCheck {
		t.Fatalf("no --class is a check, got %q %v", class, err)
	}
}

// @scenario "A test run is told its worker count"
// @scenario "An operator's explicit parallelism wins, up to the units held"
func TestCheckVitestWorkers(t *testing.T) {
	if got := CheckVitestWorkers(ClassTest, 2, ""); got != "2" {
		t.Fatalf("a test run holding 2 units gets 2 workers, got %q", got)
	}
	if got := CheckVitestWorkers(ClassTypecheck, 2, ""); got != "" {
		t.Fatalf("a typecheck sets no worker count, got %q", got)
	}
	if got := CheckVitestWorkers(ClassTest, 4, "3"); got != "3" {
		t.Fatalf("the operator's 3 wins under the units held, got %q", got)
	}
	if got := CheckVitestWorkers(ClassTest, 2, "4"); got != "2" {
		t.Fatalf("an operator's 4 on 2 held units is capped at 2, got %q", got)
	}
	if got := CheckVitestWorkers(ClassLint, 2, "4"); got != "4" {
		t.Fatalf("a lint run leaves the worker count alone, got %q", got)
	}
}

// @scenario "A run with a smaller budget does not hold back the runs behind it"
// @scenario "A run with a smaller budget is not starved by the runs behind it"
// @scenario "Runs sharing one short budget keep their order"
func TestRoomBehindASmallerBudget(t *testing.T) {
	waiting := func(budget int, machine bool) WaiterState {
		return WaiterState{Caller: SubAgent, Waited: time.Minute, Budget: budget, MachineBudget: machine}
	}
	full := WaiterState{Caller: SubAgent, Budget: 10, MachineBudget: true}
	short := WaiterState{Caller: SubAgent, Budget: 2, MachineBudget: true}
	cases := []struct {
		name   string
		self   WaiterState
		others []WaiterState
		want   QueueRoom
	}{
		{"alone, everything", full, nil, QueueRoom{}},
		{"behind a run held to 2 units, the rest", full, []WaiterState{waiting(2, false)}, QueueRoom{Reserved: 2}},
		{"behind two of them, above the larger", full, []WaiterState{waiting(4, false), waiting(2, false)}, QueueRoom{Reserved: 4}},
		{"behind a run with the same budget, nothing", full, []WaiterState{waiting(2, false), waiting(10, true)}, QueueRoom{Yield: true}},
		{"behind a run sharing the short budget, nothing", short, []WaiterState{waiting(2, true)}, QueueRoom{Yield: true}},
		{"behind a short machine budget, nothing", full, []WaiterState{waiting(2, true)}, QueueRoom{Yield: true}},
		{"behind a run that names no budget, nothing", full, []WaiterState{waiting(0, false)}, QueueRoom{Yield: true}},
		{"ahead of a smaller budget, everything", waiting(10, true), []WaiterState{{Caller: SubAgent, Budget: 2}}, QueueRoom{}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := RoomBehind(c.self, c.others); got != c.want {
				t.Fatalf("got %+v, want %+v", got, c.want)
			}
		})
	}
}

// yields is RoomBehind for runs that share one budget: all or nothing.
func yields(self WaiterState, others ...WaiterState) bool { return RoomBehind(self, others).Yield }

// @scenario "A big run at the head of the queue is not starved by small ones"
// @scenario "Waiters are served in arrival order"
func TestRoomBehindKeepsArrivalOrder(t *testing.T) {
	head := WaiterState{Caller: SubAgent, Waited: 5 * time.Second}
	late := WaiterState{Caller: SubAgent, Waited: time.Second}
	if !yields(late, head) {
		t.Fatal("a later same-class waiter must let the head go first")
	}
	if yields(head, late) {
		t.Fatal("the head must not wait behind a later arrival")
	}
	sameTick := WaiterState{Caller: SubAgent, Waited: 5*time.Second - 50*time.Millisecond}
	if yields(sameTick, head) {
		t.Fatal("arrivals inside one poll tick race, as before")
	}
	person := WaiterState{Caller: Interactive, Waited: 0}
	if yields(person, head) {
		t.Fatal("a higher class still goes first, whatever the arrival order")
	}
}
