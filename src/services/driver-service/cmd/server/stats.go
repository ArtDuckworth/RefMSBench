package main

import (
	"fmt"
	"strings"
	"sync"
)

type drvStats struct {
	mu           sync.Mutex
	reservations map[string]int64
	availability map[string]int64
}

var stats = &drvStats{reservations: map[string]int64{}, availability: map[string]int64{}}

func noteReservation(result, reason string) {
	stats.mu.Lock()
	defer stats.mu.Unlock()
	stats.reservations[result+"|"+reason]++
}

func noteAvailability(availability, result string) {
	stats.mu.Lock()
	defer stats.mu.Unlock()
	stats.availability[availability+"|"+result]++
}

func metricsBody() string {
	stats.mu.Lock()
	defer stats.mu.Unlock()
	var b strings.Builder
	b.WriteString("# HELP refmsbench_driver_reservations_total Driver reservations\n# TYPE refmsbench_driver_reservations_total counter\n")
	for key, n := range stats.reservations {
		result, reason, _ := strings.Cut(key, "|")
		fmt.Fprintf(&b, "refmsbench_driver_reservations_total{service=%q,result=%q,reason=%q} %d\n", catalogService(), result, reason, n)
	}
	b.WriteString("# HELP refmsbench_driver_availability_updates_total Driver availability changes\n# TYPE refmsbench_driver_availability_updates_total counter\n")
	for key, n := range stats.availability {
		availability, result, _ := strings.Cut(key, "|")
		fmt.Fprintf(&b, "refmsbench_driver_availability_updates_total{service=%q,availability=%q,result=%q} %d\n", catalogService(), availability, result, n)
	}
	b.WriteString(catalogBody())
	return b.String()
}
