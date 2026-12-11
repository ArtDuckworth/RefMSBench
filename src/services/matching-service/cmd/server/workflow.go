package main

import (
	"context"
	"fmt"
	"time"
)

func (e *engine) beginRideWorkflow(rideID string) bool {
	_, loaded := e.inflight.LoadOrStore(rideID, make(chan struct{}))
	return !loaded
}

func (e *engine) endRideWorkflow(rideID string) {
	if done, ok := e.inflight.LoadAndDelete(rideID); ok {
		close(done.(chan struct{}))
	}
}

func (e *engine) waitRideWorkflow(rideID string, timeout time.Duration) {
	done, ok := e.inflight.Load(rideID)
	if !ok {
		return
	}
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	select {
	case <-done.(chan struct{}):
	case <-timer.C:
	}
}

func (e *engine) rememberResult(rideID string, body map[string]any) {
	// Redis is the authoritative TTL-bound result store in the running service.
	// Retaining the same results forever in memory leaked one entry per ride.
	if e.rdb == nil {
		e.results.Store(rideID, body)
	}
}

func (e *engine) storedResult(ctx context.Context, rideID string) (map[string]any, bool, error) {
	if v, ok := e.results.Load(rideID); ok {
		body, ok := v.(map[string]any)
		return body, ok && body != nil, nil
	}
	return loadMatchResult(ctx, e.rdb, e.workflowPrefix, rideID)
}

func (e *engine) waitAndReplayMatch(cmd matchCmd, traceId, spanId, corr, runID string) error {
	deadline := time.Now().Add(workflowBudget)
	for {
		if ok, err := e.replayFinishedMatch(cmd, traceId, spanId, corr, runID); ok {
			return err
		}
		if time.Now().After(deadline) {
			return fmt.Errorf("match result not ready ride=%s command=%s", cmd.RideID, cmd.CommandID)
		}
		time.Sleep(50 * time.Millisecond)
	}
}
