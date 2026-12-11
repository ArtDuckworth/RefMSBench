package main

import (
	"context"
	"fmt"
	"log"
	"sort"
	"time"

	driverpb "github.com/refmsbench/matching-service/driverpb"
	locationpb "github.com/refmsbench/matching-service/locationpb"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

func (e *engine) resumeOffering(ctx context.Context, cmd matchCmd, phase *matchPhase, traceId, spanId, corr, runID string) (bool, error) {
	if phase == nil || phase.Phase != "offering" || phase.OfferID == "" {
		return false, nil
	}
	if !phase.OfferPublished {
		if err := e.publishPendingOffer(phase, traceId, spanId, corr, runID); err != nil {
			return false, err
		}
	}
	outcome, err := e.waitOffer(ctx, phase.OfferID)
	if err != nil {
		return false, err
	}
	return e.settleHold(ctx, cmd, phase, outcome, traceId, spanId, corr, runID)
}

func (e *engine) offerCandidate(ctx context.Context, cmd matchCmd, c *locationpb.NearbyDriver, offerSeq *int, tried map[string]struct{}, traceId, spanId, corr, runID string) (bool, error) {
	locked, err := redisLock(ctx, e.rdb, e.lockPrefix, c.DriverId, cmd.RideID)
	if err != nil {
		return false, err
	}
	if !locked {
		return false, nil
	}
	seq := fmt.Sprintf("%s:%d", corr, *offerSeq)
	resID := "rsv_" + domainID("reservation", seq)
	// Record intent before the RPC: a lost response or process crash must leave
	// enough durable identity to release the reservation before another search.
	phase := &matchPhase{CommandID: cmd.CommandID, RideID: cmd.RideID,
		Phase: "reserving", DriverID: c.DriverId, ResID: resID,
		OfferSeq: *offerSeq, Tried: keys(tried)}
	if err := saveMatchPhase(ctx, e.rdb, e.workflowPrefix, cmd.RideID, phase); err != nil {
		redisUnlock(ctx, e.rdb, e.lockPrefix, c.DriverId, cmd.RideID)
		return false, err
	}
	rChild := newSpanID()
	rStart := time.Now()
	res, err := e.drv.ReserveDriver(withMeta(ctx, traceId, rChild, corr, runID), &driverpb.ReserveDriverRequest{
		DriverId:      c.DriverId,
		RideId:        cmd.RideID,
		ReservationId: resID,
	})
	emitSpan("gRPC refmsbench.driver.v1.DriverService/ReserveDriver", spanKindClient, traceId, rChild, spanId, grpcClientAttributes(e.drvHost, err), rStart)
	if err != nil {
		// Persist and transport failures stay retryable (keep lock). A missing
		// driver is a skip: unlock and try the next candidate.
		if status.Code(err) == codes.NotFound {
			redisUnlock(ctx, e.rdb, e.lockPrefix, c.DriverId, cmd.RideID)
			return false, nil
		}
		return false, err
	}
	if res == nil || !res.Reserved {
		redisUnlock(ctx, e.rdb, e.lockPrefix, c.DriverId, cmd.RideID)
		return false, nil
	}
	offerID := "cmd_offer_" + domainID("driver-offer", seq)
	offer := phase.offering(offerID, time.Now().Add(offerExpiry))
	if err := saveMatchPhase(ctx, e.rdb, e.workflowPrefix, cmd.RideID, &offer); err != nil {
		if relErr := e.release(ctx, c.DriverId, resID, cmd.RideID, "phase_failed", traceId, spanId, corr, runID); relErr != nil {
			return false, relErr
		}
		return false, err
	}
	if err := e.publishPendingOffer(&offer, traceId, spanId, corr, runID); err != nil {
		log.Printf("publish driver.offer.command ride=%s: %v", cmd.RideID, err)
		return false, err
	}
	*offerSeq = offer.OfferSeq
	outcome, err := e.waitOffer(ctx, offerID)
	if err != nil {
		return false, err
	}
	done, err := e.settleHold(ctx, cmd, &offer, outcome, traceId, spanId, corr, runID)
	if err != nil || done {
		return done, err
	}
	tried[c.DriverId] = struct{}{}
	return false, nil
}

func (e *engine) settleHold(ctx context.Context, cmd matchCmd, phase *matchPhase, outcome, traceId, spanId, corr, runID string) (bool, error) {
	if outcome == "accepted" {
		seq := fmt.Sprintf("%s:%d", corr, phase.OfferSeq-1)
		if phase.OfferSeq == 0 {
			seq = fmt.Sprintf("%s:%d", corr, 0)
		}
		eventID := "evt_" + domainID("driver-assignment", seq)
		body, err := e.persistResult(cmd, "matched", phase.DriverID, phase.ResID, "", eventID, traceId, spanId)
		if err != nil {
			return false, err
		}
		if err := e.publishAssignment(body, traceId, spanId, corr, runID); err != nil {
			log.Printf("publish driver.assignment ride=%s: %v", cmd.RideID, err)
			return false, err
		}
		return true, e.publishResult(body, traceId, spanId, corr, runID, true)
	}
	if err := e.release(ctx, phase.DriverID, phase.ResID, cmd.RideID, outcome, traceId, spanId, corr, runID); err != nil {
		return false, err
	}
	tried := append(append([]string{}, phase.Tried...), phase.DriverID)
	next := &matchPhase{CommandID: cmd.CommandID, RideID: cmd.RideID, Phase: "searching", OfferSeq: phase.OfferSeq, Tried: tried}
	if err := saveMatchPhase(ctx, e.rdb, e.workflowPrefix, cmd.RideID, next); err != nil {
		return false, err
	}
	return false, nil
}

func keys(m map[string]struct{}) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

func (e *engine) waitOffer(ctx context.Context, offerID string) (string, error) {
	if e.rdb != nil {
		return waitOfferResult(ctx, e.rdb, offerID, offerExpiry)
	}
	wait := make(chan string, 1)
	e.pending.Store(offerID, wait)
	outcome := "timeout"
	select {
	case outcome = <-wait:
	case <-time.After(offerExpiry):
	}
	e.pending.Delete(offerID)
	return outcome, nil
}

// The phase and pending offer share one Redis value. A crash after broker
// confirmation may replay the same command; notification deduplicates its ID.
func (e *engine) publishPendingOffer(phase *matchPhase, traceId, spanId, corr, runID string) error {
	ctx := contextWithSpan(context.Background(), traceId, spanId)
	if phase.OfferID == "" || phase.OfferExpiresAt == "" {
		return fmt.Errorf("pending offer missing durable identity or expiry")
	}
	expires, err := time.Parse(time.RFC3339, phase.OfferExpiresAt)
	if err != nil || time.Now().After(expires) {
		return fmt.Errorf("pending offer expired before confirmed publication: %s", phase.OfferID)
	}
	child := newSpanID()
	started := time.Now()
	err = e.publish("driver.offer.command", map[string]any{
		"commandId": phase.OfferID, "rideId": phase.RideID,
		"driverId": phase.DriverID, "expiresAt": phase.OfferExpiresAt,
	}, fmt.Sprintf("00-%s-%s-01", traceId, child), corr, runID, phase.OfferID, "")
	emitSpan("RabbitMQ publish driver.offer.command", spanKindProducer, traceId, child, spanId, messagingAttributes("driver.offer.command", err), started)
	if err != nil {
		return err
	}
	published := *phase
	published.OfferPublished = true
	return saveMatchPhase(ctx, e.rdb, e.workflowPrefix, published.RideID, &published)
}
