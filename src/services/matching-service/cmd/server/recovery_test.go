package main

import (
	"context"
	"encoding/json"
	"os"
	"testing"
	"time"

	amqp "github.com/rabbitmq/amqp091-go"
)

func TestDurableOfferRecovery(t *testing.T) {
	if os.Getenv("RECOVERY_AMQP_URL") == "" {
		t.Skip("requires isolated broker and Redis")
	}
	conn, err := amqp.Dial(os.Getenv("RECOVERY_AMQP_URL"))
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	ch, err := conn.Channel()
	if err != nil {
		t.Fatal(err)
	}
	defer ch.Close()
	const exchange = "refmsbench.recovery"
	if err = ch.ExchangeDeclare(exchange, "topic", false, false, false, false, nil); err != nil {
		t.Fatal(err)
	}
	defer ch.ExchangeDelete(exchange, false, false)
	q, err := ch.QueueDeclare("", false, false, true, false, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err = ch.QueueBind(q.Name, "driver.offer.command", exchange, false, nil); err != nil {
		t.Fatal(err)
	}
	if err = ch.Confirm(false); err != nil {
		t.Fatal(err)
	}
	rdb := newRedisClient(os.Getenv("RECOVERY_REDIS_URL"))
	defer rdb.Close()
	e := &engine{rdb: rdb, workflowPrefix: "recovery:" + newMessageID() + ":", exchange: exchange}
	phase := &matchPhase{CommandID: "match-recovery", RideID: "ride-recovery", Phase: "offering", DriverID: "d", ResID: "r", OfferID: "offer-recovery", OfferExpiresAt: time.Now().UTC().Add(time.Minute).Format(time.RFC3339)}
	if err = saveMatchPhase(context.Background(), rdb, e.workflowPrefix, phase.RideID, phase); err != nil {
		t.Fatal(err)
	}
	if err = e.publishPendingOffer(phase, "11111111111111111111111111111111", "2222222222222222", "corr-recovery", "run-recovery"); err == nil {
		t.Fatal("disconnected publish succeeded")
	}
	saved, err := loadMatchPhase(context.Background(), rdb, e.workflowPrefix, phase.RideID)
	if err != nil {
		t.Fatal(err)
	}
	if saved == nil || saved.OfferPublished {
		t.Fatal("failed publish advanced durable state")
	}
	restarted := &engine{rdb: rdb, workflowPrefix: e.workflowPrefix, exchange: exchange, pub: ch}
	if err = restarted.publishPendingOffer(saved, "11111111111111111111111111111111", "2222222222222222", "corr-recovery", "run-recovery"); err != nil {
		t.Fatal(err)
	}
	msg, ok, err := ch.Get(q.Name, true)
	if err != nil || !ok {
		t.Fatalf("offer not recovered: %v", err)
	}
	var body map[string]string
	if err = json.Unmarshal(msg.Body, &body); err != nil {
		t.Fatal(err)
	}
	if body["commandId"] != phase.OfferID || body["expiresAt"] != phase.OfferExpiresAt {
		t.Fatal("replay changed identity or expiry")
	}
	// Leave one real Go-encoded message for the .NET interoperability check.
	const probe = "refmsbench-recovery-headers"
	if _, err = ch.QueueDeclare(probe, false, false, false, false, nil); err != nil {
		t.Fatal(err)
	}
	if err = ch.QueueBind(probe, "headers", exchange, false, nil); err != nil {
		t.Fatal(err)
	}
	if err = restarted.publish("headers", map[string]string{"probe": "go-to-dotnet"}, "00-11111111111111111111111111111111-2222222222222222-01", "corr-recovery", "run-recovery", "cmd-recovery", ""); err != nil {
		t.Fatal(err)
	}
}
