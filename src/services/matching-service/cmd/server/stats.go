package main

import (
	"fmt"
	"strings"
	"sync"
)

var candidateBuckets = []float64{1, 5, 10, 20}

type matchStats struct {
	mu         sync.Mutex
	attempts   map[string]int64
	candCount  map[string]int64
	candSum    map[string]float64
	candBucket map[string][]int64
}

var stats = &matchStats{
	attempts:   map[string]int64{},
	candCount:  map[string]int64{},
	candSum:    map[string]float64{},
	candBucket: map[string][]int64{},
}

func noteAttempt(result string) {
	stats.mu.Lock()
	defer stats.mu.Unlock()
	stats.attempts[result]++
}

func observeCandidates(result string, n int) {
	stats.mu.Lock()
	defer stats.mu.Unlock()
	if _, ok := stats.candBucket[result]; !ok {
		stats.candBucket[result] = make([]int64, len(candidateBuckets)+1)
	}
	stats.candCount[result]++
	stats.candSum[result] += float64(n)
	placed := false
	for i, le := range candidateBuckets {
		if float64(n) <= le {
			stats.candBucket[result][i]++
			placed = true
			break
		}
	}
	if !placed {
		stats.candBucket[result][len(candidateBuckets)]++
	}
}

func metricsBody() string {
	stats.mu.Lock()
	defer stats.mu.Unlock()
	var b strings.Builder
	b.WriteString("# HELP refmsbench_matching_attempts_total Matching workflows finished\n# TYPE refmsbench_matching_attempts_total counter\n")
	if len(stats.attempts) == 0 {
		b.WriteString("refmsbench_matching_attempts_total{service=\"matching-service\",result=\"none\"} 0\n")
	}
	for result, n := range stats.attempts {
		fmt.Fprintf(&b, "refmsbench_matching_attempts_total{service=%q,result=%q} %d\n", catalogService(), result, n)
	}
	b.WriteString("# HELP refmsbench_matching_candidate_count Nearby candidates considered per workflow\n# TYPE refmsbench_matching_candidate_count histogram\n")
	if len(stats.candCount) == 0 {
		b.WriteString("refmsbench_matching_candidate_count_count{service=\"matching-service\",result=\"none\"} 0\n")
	}
	for result, count := range stats.candCount {
		cum := int64(0)
		for i, le := range candidateBuckets {
			cum += stats.candBucket[result][i]
			fmt.Fprintf(&b, "refmsbench_matching_candidate_count_bucket{service=%q,result=%q,le=\"%g\"} %d\n", catalogService(), result, le, cum)
		}
		cum += stats.candBucket[result][len(candidateBuckets)]
		fmt.Fprintf(&b, "refmsbench_matching_candidate_count_bucket{service=%q,result=%q,le=\"+Inf\"} %d\n", catalogService(), result, cum)
		fmt.Fprintf(&b, "refmsbench_matching_candidate_count_sum{service=%q,result=%q} %g\n", catalogService(), result, stats.candSum[result])
		fmt.Fprintf(&b, "refmsbench_matching_candidate_count_count{service=%q,result=%q} %d\n", catalogService(), result, count)
	}
	b.WriteString(catalogBody())
	return b.String()
}

func noMatchReason(timedOut bool) string {
	if timedOut {
		return "timeout"
	}
	return "exhausted"
}
