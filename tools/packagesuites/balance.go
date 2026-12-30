package packagesuites

import (
	"cmp"
	"slices"
)

// HeavySeconds is the weight at which a unit runs alone on its shard: design-system's story
// tests time out under any CPU sharing, even beside one light suite.
const HeavySeconds = 100.0

// Load is what a shard's units add up to, per way they run.
type Load struct {
	// Alone is heavy units, which run alone.
	Alone float64
	// Shared is every light suite, sharing the shard's concurrency slots.
	Shared float64
	// Integration and Browser are light lane suites, each lane one suite at a time.
	Integration, Browser float64
}

// WallTimeOf is a shard's wall time: heavy units add all their weight; light suites share
// the slots, but each serial lane runs one suite at a time, so the light part is the longest.
func WallTimeOf(load Load, concurrency int) float64 {
	return load.Alone + max(load.Shared/float64(concurrency), load.Integration, load.Browser)
}

// WithPackage is load with one unit added. A light unit's weight is spread evenly over its
// scripts' lanes, since the weights file records a package, not its scripts.
func WithPackage(load Load, weight float64, scripts []string) Load {
	if weight >= HeavySeconds {
		load.Alone += weight
		return load
	}
	load.Shared += weight
	for _, script := range scripts {
		switch LaneOf(script) {
		case laneIntegration:
			load.Integration += weight / float64(len(scripts))
		case laneBrowser:
			load.Browser += weight / float64(len(scripts))
		}
	}
	return load
}

// HeaviestFirst orders units heaviest first, ties by name, so a long suite is not the last
// one left running alone.
func HeaviestFirst(units []*Unit, weightOf func(*Unit) float64) []*Unit {
	ordered := slices.Clone(units)
	slices.SortStableFunc(ordered, func(a, b *Unit) int {
		if c := cmp.Compare(weightOf(b), weightOf(a)); c != 0 {
			return c
		}
		return compareNames(a.Name, b.Name)
	})
	return ordered
}

// Sharding is how many shards to split over, how many suites each runs at once, and what
// shard 1 runs after its suites.
type Sharding struct {
	Concurrency, Total int
	FirstShardSeconds  float64
}

// BalanceByWallTime splits units into total groups, heaviest first, each onto the group whose
// wall time it raises least, shard 1 starting at firstShardSeconds for the steps it runs after
// the suites. Every shard computes this alone, so ties break on name then lowest group.
func BalanceByWallTime(items []*Unit, weightOf func(*Unit) float64, sharding Sharding) ([][]*Unit, []float64) {
	loads := make([]Load, sharding.Total)
	loads[0].Alone = sharding.FirstShardSeconds
	groupOf := map[string]int{}
	for _, item := range HeaviestFirst(items, weightOf) {
		add := func(load Load) Load { return WithPackage(load, weightOf(item), item.Scripts) }
		best, next := lightestAfter(loads, add, sharding.Concurrency)
		groupOf[item.Name] = best
		loads[best] = next
	}
	groups := make([][]*Unit, sharding.Total)
	for _, item := range items {
		groups[groupOf[item.Name]] = append(groups[groupOf[item.Name]], item)
	}
	walls := make([]float64, sharding.Total)
	for i, load := range loads {
		walls[i] = WallTimeOf(load, sharding.Concurrency)
	}
	return groups, walls
}

// lightestAfter is the first group whose wall time is lowest with the unit added, and its load.
func lightestAfter(loads []Load, add func(Load) Load, concurrency int) (int, Load) {
	best, bestLoad, bestWall := -1, Load{}, 0.0
	for i, load := range loads {
		candidate := add(load)
		wall := WallTimeOf(candidate, concurrency)
		if best == -1 || wall < bestWall {
			best, bestLoad, bestWall = i, candidate, wall
		}
	}
	return best, bestLoad
}
