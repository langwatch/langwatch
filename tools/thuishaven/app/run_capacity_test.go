package app

import (
	"context"
	"testing"
	"time"

	"github.com/langwatch/langwatch/tools/thuishaven/domain"
)

// @scenario "CHECK_PRESSURE is a hint for the start of a run"
// @scenario "Memory that cannot be read holds the queue to one check"
func TestTheGateBelievesTheMachineOverItsLaunchHint(t *testing.T) {
	o := runOrch(&fakeStore{}, &fakeSupervisor{})
	sys := &fakeSystem{memStat: domain.MemStat{TotalBytes: 64 << 30, AvailableBytes: 40 << 30}, now: time.Now()}
	o.sys = sys
	o.cfg.CheckPressure = "red"
	if c, level := o.resolveCapacity(true); level != domain.Red || c.MachineWide {
		t.Fatalf("at the start: got %s %+v, want the hint, for this run alone", level, c)
	}
	if c, level := o.resolveCapacity(false); level != domain.Green || !c.MachineWide {
		t.Fatalf("while waiting: got %s %+v, want the machine's own green", level, c)
	}
	o.cfg.CheckPressure = ""
	sys.memStat.AvailableBytes = 0
	if c, level := o.resolveCapacity(true); level != domain.Red || !c.MemoryUnread || c.Units != domain.UnitsPerCheck {
		t.Fatalf("unread memory: got %s %+v, want one check", level, c)
	}
}

// takeOnceRoomy admits a run only on the machine's own budget, not on a hinted one.
type takeOnceRoomy struct{ fakeSemaphore }

func (s *takeOnceRoomy) TryAcquireUnits(name string, room domain.UnitRoom, claim domain.SlotClaim) (func(), bool, error) {
	if !room.MachineWide {
		return nil, false, nil
	}
	return s.fakeSemaphore.TryAcquireUnits(name, room, claim)
}

// @scenario "A queued run re-reads the machine while it waits"
func TestTheGateReReadsTheBudgetWhileItWaits(t *testing.T) {
	o := runOrch(&fakeStore{}, &fakeSupervisor{})
	o.cfg.CheckEnv = domain.CheckEnv{}
	o.sem = &takeOnceRoomy{}
	o.sys = &fakeSystem{totalMemory: 64 << 30, memStat: domain.MemStat{TotalBytes: 64 << 30, AvailableBytes: 40 << 30}, now: time.Now()}
	if o.checkUnits() <= domain.UnitsPerCheck {
		t.Skip("this machine's full budget is one check")
	}
	o.cfg.CheckPressure = "red"
	_, queued, release, err := o.acquireCheckSlot(context.Background(), 20*time.Second)
	if err != nil || !queued {
		t.Fatalf("queued=%v err=%v, want a wait that ends on the wider budget", queued, err)
	}
	release()
	if got := o.sem.(*takeOnceRoomy).lastSlots; got <= domain.UnitsPerCheck {
		t.Fatalf("admitted against %d units, want the machine's own budget", got)
	}
	release, admitted, err := o.holdTypecheckSlot(context.Background(), o.checkCapacity())
	if err != nil {
		t.Fatal(err)
	}
	release()
	if admitted.Units <= domain.UnitsPerCheck {
		t.Fatalf("the typecheck reports %d units, want the budget it was admitted against", admitted.Units)
	}
}
