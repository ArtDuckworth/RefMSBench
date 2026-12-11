package main

import (
	"errors"
	"testing"
	"time"

	amqp "github.com/rabbitmq/amqp091-go"
)

func TestDurableResultsAreNotRetainedInMemory(t *testing.T) {
	e := &engine{rdb: newRedisClient("redis://localhost:6379")}
	defer e.rdb.Close()
	e.rememberResult("ride", map[string]any{"status": "matched"})
	if _, ok := e.results.Load("ride"); ok {
		t.Fatal("durable result retained without expiry in memory")
	}
}

func TestWorkflowWaitIsSignaledOnCompletion(t *testing.T) {
	e := &engine{}
	e.beginRideWorkflow("ride")
	done := make(chan struct{})
	go func() { e.waitRideWorkflow("ride", time.Second); close(done) }()
	e.endRideWorkflow("ride")
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("waiter not released")
	}
	e.endRideWorkflow("ride") // repeated cleanup is harmless
}

func TestMalformedCommandsAreRejectedBeforeDatastoreAccess(t *testing.T) {
	e := &engine{}
	for _, body := range []string{`{"rideId":"r"}`, `{"commandId":"c"}`, `{}`} {
		err := e.handleMatch(amqp.Delivery{Body: []byte(body)})
		var reject errReject
		if !errors.As(err, &reject) {
			t.Fatalf("expected permanent rejection, got %v", err)
		}
	}
	for _, result := range []string{"", "typo", "timeout"} {
		err := e.handleOfferResult(amqp.Delivery{Body: []byte(`{"commandId":"c","result":"` + result + `"}`)})
		var reject errReject
		if !errors.As(err, &reject) {
			t.Fatalf("invalid result accepted: %q (%v)", result, err)
		}
	}
}
