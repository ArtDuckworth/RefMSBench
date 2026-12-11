package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"log"
	"time"

	amqp "github.com/rabbitmq/amqp091-go"
	driverpb "github.com/refmsbench/matching-service/driverpb"
)

type errReleaseNotApplied struct{ driverID, reservationID string }

func (e errReleaseNotApplied) Error() string {
	return fmt.Sprintf("release not applied driver=%s reservation=%s", e.driverID, e.reservationID)
}

func reservationAbsent(err error) bool {
	var notApplied errReleaseNotApplied
	return errors.As(err, &notApplied) || status.Code(err) == codes.NotFound
}

// release drops the durable reservation first, then the Redis hold. A gRPC
// failure must not ack the lifecycle event or clear the lock, or the pool shrinks.
func (e *engine) release(ctx context.Context, driverID, resID, rideID, reason, traceId, parent, corr, runID string) error {
	child := newSpanID()
	started := time.Now()
	resp, err := e.drv.ReleaseDriver(withMeta(ctx, traceId, child, corr, runID), &driverpb.ReleaseDriverRequest{
		DriverId:      driverID,
		ReservationId: resID,
		Reason:        reason,
	})
	emitSpan("gRPC refmsbench.driver.v1.DriverService/ReleaseDriver", spanKindClient, traceId, child, parent, grpcClientAttributes(e.drvHost, err), started)
	if err != nil {
		log.Printf("release driver=%s reservation=%s: %v", driverID, resID, err)
		return err
	}
	if resp == nil || !resp.GetReleased() {
		return errReleaseNotApplied{driverID, resID}
	}
	redisUnlock(ctx, e.rdb, e.lockPrefix, driverID, rideID)
	return nil
}

func (e *engine) dropHeldMatch(d amqp.Delivery) bool {
	traceId, parent := parseTraceparent(header(d, "traceparent"))
	ctx := contextWithSpan(context.Background(), traceId, parent)
	var cmd matchCmd
	if json.Unmarshal(d.Body, &cmd) != nil || cmd.RideID == "" {
		return true
	}
	phase, err := loadMatchPhase(ctx, e.rdb, e.workflowPrefix, cmd.RideID)
	if err != nil {
		return false
	}
	if phase != nil && phase.DriverID != "" && phase.ResID != "" {
		spanId := parent
		ctx, cancel := context.WithTimeout(contextWithSpan(context.Background(), traceId, spanId), driverCallTimeout)
		relErr := e.release(ctx, phase.DriverID, phase.ResID, cmd.RideID, "match_request_exhausted", traceId, spanId, header(d, "correlation_id"), header(d, "run_id"))
		cancel()
		if relErr != nil && !reservationAbsent(relErr) {
			log.Printf("drop held match ride=%s: %v", cmd.RideID, relErr)
			return false
		}
	}
	clearMatchPhase(ctx, e.rdb, e.workflowPrefix, cmd.RideID)
	redisRelease(ctx, e.rdb, e.workflowPrefix, cmd.RideID, cmd.CommandID)
	return true
}

func matchResultBody(cmd matchCmd, status, driverID, resID, reason, assignmentEventID string) map[string]any {
	body := map[string]any{"commandId": cmd.CommandID, "rideId": cmd.RideID, "status": status}
	if driverID != "" {
		body["driverId"] = driverID
		body["reservationId"] = resID
	}
	if reason != "" {
		body["reason"] = reason
	}
	if assignmentEventID != "" {
		body["assignmentEventId"] = assignmentEventID
	}
	return body
}

func (e *engine) persistResult(cmd matchCmd, status, driverID, resID, reason, assignmentEventID, traceId, parent string) (map[string]any, error) {
	ctx := contextWithSpan(context.Background(), traceId, parent)
	body := matchResultBody(cmd, status, driverID, resID, reason, assignmentEventID)
	if err := saveMatchResult(ctx, e.rdb, e.workflowPrefix, cmd.RideID, body); err != nil {
		log.Printf("store match.result ride=%s: %v", cmd.RideID, err)
		return nil, err
	}
	e.rememberResult(cmd.RideID, body)
	return body, nil
}

func (e *engine) publishAssignment(body map[string]any, traceId, parent, corr, runID string) error {
	driverID, _ := body["driverId"].(string)
	eventID, _ := body["assignmentEventId"].(string)
	if driverID == "" || eventID == "" {
		return nil
	}
	child := newSpanID()
	started := time.Now()
	err := e.publish("driver.assignment", map[string]any{
		"eventId":   eventID,
		"rideId":    body["rideId"],
		"driverId":  driverID,
		"eventType": "driver.assigned",
	}, fmt.Sprintf("00-%s-%s-01", traceId, child), corr, runID, "", eventID)
	emitSpan("RabbitMQ publish driver.assignment", spanKindProducer, traceId, child, parent, messagingAttributes("driver.assignment", err), started)
	if err != nil {
		return err
	}
	return nil
}

func (e *engine) publishResult(body map[string]any, traceId, parent, corr, runID string, first bool) error {
	ctx := contextWithSpan(context.Background(), traceId, parent)
	child := newSpanID()
	started := time.Now()
	commandID, _ := body["commandId"].(string)
	status, _ := body["status"].(string)
	err := e.publish("match.result", body, fmt.Sprintf("00-%s-%s-01", traceId, child), corr, runID, commandID, "")
	emitSpan("RabbitMQ publish match.result", spanKindProducer, traceId, child, parent, messagingAttributes("match.result", err), started)
	if err != nil {
		log.Printf("publish match.result ride=%s: %v", body["rideId"], err)
		return err
	}
	rideID, _ := body["rideId"].(string)
	clearMatchPhase(ctx, e.rdb, e.workflowPrefix, rideID)
	if first {
		noteAttempt(status)
	}
	return nil
}

func (e *engine) finish(cmd matchCmd, status, driverID, resID, reason, traceId, parent, corr, runID string) error {
	body, err := e.persistResult(cmd, status, driverID, resID, reason, "", traceId, parent)
	if err != nil {
		return err
	}
	return e.publishResult(body, traceId, parent, corr, runID, true)
}

func (e *engine) replayFinishedMatch(cmd matchCmd, traceId, parent, corr, runID string) (bool, error) {
	ctx := contextWithSpan(context.Background(), traceId, parent)
	body, ok, err := e.storedResult(ctx, cmd.RideID)
	if err != nil {
		return true, err
	}
	if !ok {
		return false, nil
	}
	if status, _ := body["status"].(string); status == "matched" {
		if err := e.publishAssignment(body, traceId, parent, corr, runID); err != nil {
			return true, err
		}
	}
	if err := e.publishResult(body, traceId, parent, corr, runID, false); err != nil {
		return true, err
	}
	return true, nil
}

func (e *engine) handleOfferResult(d amqp.Delivery) (operationErr error) {
	started := time.Now()
	traceId, parent := parseTraceparent(header(d, "traceparent"))
	spanId := newSpanID()
	defer func() {
		emitSpan("RabbitMQ consume driver.offer.result", spanKindConsumer, traceId, spanId, parent, messagingAttributes("driver.offer.result", operationErr), started)
	}()
	ctx := contextWithSpan(context.Background(), traceId, spanId)
	var r offerResult
	if err := json.Unmarshal(d.Body, &r); err != nil {
		return errReject{fmt.Errorf("malformed offer result: %w", err)}
	}
	if r.CommandID == "" || (r.Result != "accepted" && r.Result != "declined") {
		return errReject{fmt.Errorf("offer result requires commandId and accepted or declined result")}
	}
	if e.rdb != nil {
		claimed, err := saveOfferOutcome(ctx, e.rdb, r.CommandID, r.Result)
		if err != nil {
			return err
		}
		if claimed {
			pushOfferResult(ctx, e.rdb, r.CommandID, r.Result)
		}
		return nil
	}
	if ch, ok := e.pending.Load(r.CommandID); ok {
		select {
		case ch.(chan string) <- r.Result:
		default:
			log.Printf("offer result dropped command=%s result=%s", r.CommandID, r.Result)
		}
	}
	return nil
}

// shouldReleaseReservation is the cancel/complete guard: a driver without a
// reservation id is a no-op ack so ReleaseDriver is not called with an empty
// triple defined by the workflow state machine.
func shouldReleaseReservation(driverID, resID string) bool {
	return driverID != "" && resID != ""
}

func (e *engine) handleLifecycle(d amqp.Delivery) (operationErr error) {
	started := time.Now()
	traceId, parent := parseTraceparent(header(d, "traceparent"))
	spanId := newSpanID()
	var ev lifecycle
	defer func() {
		attrs := messagingAttributes("ride.lifecycle", operationErr)
		attrs["refmsbench.lifecycle.event_id"] = header(d, "event_id")
		attrs["refmsbench.lifecycle.event_type"] = ev.EventType
		emitSpan("RabbitMQ consume ride.lifecycle", spanKindConsumer, traceId, spanId, parent, attrs, started)
	}()
	if err := json.Unmarshal(d.Body, &ev); err != nil {
		return errReject{fmt.Errorf("malformed lifecycle event: %w", err)}
	}
	ctx, cancel := context.WithTimeout(contextWithSpan(context.Background(), traceId, spanId), driverCallTimeout)
	defer cancel()
	switch ev.EventType {
	case "ride.started":
		if ev.DriverID == "" {
			return fmt.Errorf("ride.started missing driverId ride=%s", ev.RideID)
		}
		child := newSpanID()
		rpcStart := time.Now()
		resp, err := e.drv.StartDriverRide(withMeta(ctx, traceId, child, header(d, "correlation_id"), header(d, "run_id")), &driverpb.StartDriverRideRequest{DriverId: ev.DriverID, RideId: ev.RideID, ReservationId: ev.ReservationID})
		emitSpan("gRPC refmsbench.driver.v1.DriverService/StartDriverRide", spanKindClient, traceId, child, spanId, grpcClientAttributes(e.drvHost, err), rpcStart)
		if err != nil {
			log.Printf("start driver ride=%s driver=%s: %v", ev.RideID, ev.DriverID, err)
			return err
		}
		if resp != nil && !resp.GetStarted() {
			log.Printf("start driver not applied ride=%s driver=%s reason=%s", ev.RideID, ev.DriverID, resp.GetReason())
			return fmt.Errorf("start driver not applied ride=%s reason=%s", ev.RideID, resp.GetReason())
		}
	case "ride.cancelled", "ride.completed":
		if !shouldReleaseReservation(ev.DriverID, ev.ReservationID) {
			return nil
		}
		return e.release(ctx, ev.DriverID, ev.ReservationID, ev.RideID, ev.EventType, traceId, spanId, header(d, "correlation_id"), header(d, "run_id"))
	}
	return nil
}
