package system

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/langwatch/langwatch/tools/thuishaven/domain"
)

// @scenario "Linux memory is read from its own accounts"
func TestProcMemStatReadsTheKernelsFiles(t *testing.T) {
	proc := t.TempDir()
	if err := os.WriteFile(filepath.Join(proc, "meminfo"), []byte("MemTotal: 100 kB\nMemAvailable: 30 kB\nSwapTotal: 10 kB\nSwapFree: 4 kB\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	want := domain.MemStat{TotalBytes: 100 << 10, AvailableBytes: 30 << 10, SwapTotalBytes: 10 << 10, SwapUsedBytes: 6 << 10, Procfs: true}
	if got := New().procMemStat(proc); got != want {
		t.Fatalf("without a stall file: got %+v, want %+v", got, want)
	}
	if err := os.Mkdir(filepath.Join(proc, "pressure"), 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(proc, "pressure", "memory"), []byte("full avg10=1.00 avg60=12.50 avg300=1.00 total=1\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	want.StallPercent = 12.5
	if got := New().procMemStat(proc); got != want {
		t.Fatalf("got %+v, want %+v", got, want)
	}
	if got := New().procMemStat(filepath.Join(proc, "absent")); got.Known() {
		t.Fatalf("an unreadable /proc must not read as known memory: %+v", got)
	}
}
