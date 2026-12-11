package main

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"time"

	amqp "github.com/rabbitmq/amqp091-go"
)

// A matching workflow has a
// 30 second budget and each individual offer expires after 5 seconds.
const (
	workflowBudget            = 30 * time.Second
	offerExpiry               = 5 * time.Second
	driverCallTimeout         = 5 * time.Second
	defaultSearchRadiusMeters = 3000
	nearbyDriverLimit         = 20
	spanKindClient            = 3
	spanKindProducer          = 4
	spanKindConsumer          = 5
)

func (e *engine) handleMatch(d amqp.Delivery) (operationErr error) {
	started := time.Now()
	traceId, parent := parseTraceparent(header(d, "traceparent"))
	spanId := newSpanID()
	defer func() {
		emitSpan("RabbitMQ consume match.request.command", spanKindConsumer, traceId, spanId, parent, messagingAttributes("match.request.command", operationErr), started)
	}()
	logJSON("info", "match.request.command", traceId, spanId, header(d, "correlation_id"), "matching.consume", "")
	var cmd matchCmd
	if err := json.Unmarshal(d.Body, &cmd); err != nil {
		return errReject{fmt.Errorf("malformed match command: %w", err)}
	}
	if cmd.RideID == "" || cmd.CommandID == "" {
		return errReject{fmt.Errorf("match command requires rideId and commandId")}
	}
	corr := header(d, "correlation_id")
	runID := header(d, "run_id")
	if cmd.SearchRadiusMeters <= 0 {
		cmd.SearchRadiusMeters = defaultSearchRadiusMeters
	}
	if ok, err := e.replayFinishedMatch(cmd, traceId, spanId, corr, runID); ok {
		return err
	}
	if !e.beginRideWorkflow(cmd.RideID) {
		e.waitRideWorkflow(cmd.RideID, workflowBudget)
		if ok, err := e.replayFinishedMatch(cmd, traceId, spanId, corr, runID); ok {
			return err
		}
		if !e.beginRideWorkflow(cmd.RideID) {
			return fmt.Errorf("match workflow still in-flight ride=%s", cmd.RideID)
		}
	}
	defer e.endRideWorkflow(cmd.RideID)
	return e.runClaimedMatch(cmd, traceId, spanId, corr, runID)
}

func (e *engine) runClaimedMatch(cmd matchCmd, traceId, spanId, corr, runID string) error {
	// One workflow per ride. Without this a duplicate command reserves a second
	// driver that no lifecycle event will ever release.
	ctx := contextWithSpan(context.Background(), traceId, spanId)
	claimed, err := redisClaimOrOwn(ctx, e.rdb, e.workflowPrefix, cmd.RideID, cmd.CommandID)
	if err != nil {
		return err
	}
	if !claimed {
		return e.waitAndReplayMatch(cmd, traceId, spanId, corr, runID)
	}
	deadline := time.Now().Add(workflowBudget)
	ctx, cancel := context.WithTimeout(ctx, workflowBudget)
	defer cancel()

	phase, done, err := e.recoverPhase(ctx, cmd, traceId, spanId, corr, runID)
	if done || err != nil {
		return err
	}
	return e.searchCandidates(ctx, cmd, phase, deadline, traceId, spanId, corr, runID)
}

func (e *engine) recoverPhase(ctx context.Context, cmd matchCmd, traceId, spanId, corr, runID string) (*matchPhase, bool, error) {
	phase, err := loadMatchPhase(ctx, e.rdb, e.workflowPrefix, cmd.RideID)
	if err != nil {
		return nil, false, err
	}
	if phase != nil && phase.CommandID != cmd.CommandID {
		if ok, replayErr := e.replayFinishedMatch(cmd, traceId, spanId, corr, runID); ok {
			return nil, true, replayErr
		}
		if phase.DriverID != "" && phase.ResID != "" {
			relCtx, relCancel := context.WithTimeout(contextWithSpan(context.Background(), traceId, spanId), driverCallTimeout)
			relErr := e.release(relCtx, phase.DriverID, phase.ResID, cmd.RideID, "stale_phase", traceId, spanId, corr, runID)
			relCancel()
			if relErr != nil {
				return nil, false, relErr
			}
		}
		log.Printf("match phase leftover from other command ride=%s", cmd.RideID)
		clearMatchPhase(ctx, e.rdb, e.workflowPrefix, cmd.RideID)
		phase = nil
	}
	if phase != nil && phase.Phase == "reserving" {
		// Reserve may have committed before its reply or cursor update was lost.
		// No offer was sent in this phase, so release that exact reservation and
		// restart the search without consuming an offer ordinal.
		err := e.release(ctx, phase.DriverID, phase.ResID, cmd.RideID, "reservation_recovery", traceId, spanId, corr, runID)
		if err != nil && !reservationAbsent(err) {
			return nil, false, err
		}
		redisUnlock(ctx, e.rdb, e.lockPrefix, phase.DriverID, cmd.RideID)
		phase = &matchPhase{CommandID: cmd.CommandID, RideID: cmd.RideID, Phase: "searching", OfferSeq: phase.OfferSeq, Tried: phase.Tried}
		if err := saveMatchPhase(ctx, e.rdb, e.workflowPrefix, cmd.RideID, phase); err != nil {
			return nil, false, err
		}
	}
	if done, err := e.resumeOffering(ctx, cmd, phase, traceId, spanId, corr, runID); done || err != nil {
		return nil, done, err
	}
	phase, err = loadMatchPhase(ctx, e.rdb, e.workflowPrefix, cmd.RideID)
	if err != nil {
		return nil, false, err
	}
	return phase, false, nil
}
