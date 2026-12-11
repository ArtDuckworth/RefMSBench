package main

import (
	"fmt"
	"strings"
	"sync"
)

type locStats struct {
	mu      sync.Mutex
	updates map[string]int64
	nearby  map[string]int64
	cleanup int64
	writes  map[string]int64
}

var stats = &locStats{updates: map[string]int64{}, nearby: map[string]int64{}}

func noteUpdate(result string) {
	stats.mu.Lock()
	defer stats.mu.Unlock()
	stats.updates[result]++
}

func noteDisposition(disposition string) {
	stats.mu.Lock()
	defer stats.mu.Unlock()
	if stats.writes == nil {
		stats.writes = make(map[string]int64)
	}
	stats.writes[disposition]++
}

func noteNearby(result string) {
	stats.mu.Lock()
	defer stats.mu.Unlock()
	stats.nearby[result]++
}

func noteCleanup(n int64) {
	if n <= 0 {
		return
	}
	stats.mu.Lock()
	defer stats.mu.Unlock()
	stats.cleanup += n
}

func metricsBody() string {
	stats.mu.Lock()
	defer stats.mu.Unlock()
	var b strings.Builder
	b.WriteString("# HELP refmsbench_location_updates_total Driver location updates\n# TYPE refmsbench_location_updates_total counter\n")
	for result, n := range stats.updates {
		fmt.Fprintf(&b, "refmsbench_location_updates_total{service=%q,result=%q} %d\n", catalogService(), result, n)
	}
	b.WriteString("# HELP refmsbench_location_nearby_queries_total Nearby driver queries\n# TYPE refmsbench_location_nearby_queries_total counter\n")
	for result, n := range stats.nearby {
		fmt.Fprintf(&b, "refmsbench_location_nearby_queries_total{service=%q,result=%q} %d\n", catalogService(), result, n)
	}
	b.WriteString("# HELP refmsbench_location_stale_cleanup_total Stale driver samples removed from the geo and last-seen indexes\n# TYPE refmsbench_location_stale_cleanup_total counter\n")
	fmt.Fprintf(&b, "refmsbench_location_stale_cleanup_total{service=%q} %d\n", catalogService(), stats.cleanup)
	b.WriteString("# HELP refmsbench_location_write_dispositions_total Location script results\n# TYPE refmsbench_location_write_dispositions_total counter\n")
	for result, n := range stats.writes {
		fmt.Fprintf(&b, "refmsbench_location_write_dispositions_total{service=%q,disposition=%q} %d\n", catalogService(), result, n)
	}
	b.WriteString(catalogBody())
	return b.String()
}
