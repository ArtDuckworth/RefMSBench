package main

import (
	"context"
	"errors"
	"fmt"
	"log"

	amqp "github.com/rabbitmq/amqp091-go"
)

const (
	consumerPrefetch = 32
	// Redis namespaces are owned by matching-service.
	inboxPrefix = "inbox:matching:"
)

// errReject marks a delivery as permanently unprocessable so it is dead-lettered
// instead of being retried forever.
type errReject struct{ error }

func (e *engine) startConsumers(conn *amqp.Connection, exchange string) error {
	if err := e.consume(conn, exchange, "match.request.command", e.handleMatch); err != nil {
		return err
	}
	if err := e.consume(conn, exchange, "driver.offer.result", e.handleOfferResult); err != nil {
		return err
	}
	return e.consume(conn, exchange, "ride.lifecycle", e.handleLifecycle)
}

func (e *engine) consume(conn *amqp.Connection, exchange, key string, fn func(amqp.Delivery) error) error {
	ch, err := conn.Channel()
	if err != nil {
		return fmt.Errorf("channel %s: %w", key, err)
	}
	q := "refmsbench.matching-service." + key
	args := amqp.Table{"x-dead-letter-exchange": getenv("AMQP_DLX", "refmsbench.dlx")}
	if _, err := ch.QueueDeclare(q, true, false, false, false, args); err != nil {
		return fmt.Errorf("declare %s: %w", q, err)
	}
	if err := ch.QueueBind(q, key, exchange, false, nil); err != nil {
		return fmt.Errorf("bind %s: %w", q, err)
	}
	if err := ch.Qos(consumerPrefetch, 0, false); err != nil {
		return fmt.Errorf("qos %s: %w", q, err)
	}
	msgs, err := ch.Consume(q, "", false, false, false, false, nil)
	if err != nil {
		return fmt.Errorf("consume %s: %w", key, err)
	}
	// Prefetch bounds in-flight work; a worker pool of the same size keeps offer
	// waits concurrent without spawning an unbounded number of goroutines.
	for i := 0; i < consumerPrefetch; i++ {
		go func() {
			for d := range msgs {
				e.dispatch(d, key, fn)
			}
		}()
	}
	return nil
}

func (e *engine) dispatch(d amqp.Delivery, key string, fn func(amqp.Delivery) error) {
	traceId, parent := parseTraceparent(header(d, "traceparent"))
	ctx := contextWithSpan(context.Background(), traceId, parent)
	messageID := header(d, "message_id")
	// At-least-once delivery: a duplicate must not run the workflow twice. A
	// redelivery is exempt because the broker only resends what was never acked,
	// so treating it as a duplicate would silently drop the work.
	if messageID != "" && !d.Redelivered {
		claimed, err := redisClaim(ctx, e.rdb, inboxPrefix, messageID, key)
		if err != nil {
			log.Printf("inbox claim failed key=%s: %v", key, err)
			_ = d.Nack(false, !d.Redelivered)
			return
		}
		if !claimed {
			log.Printf("duplicate delivery key=%s message_id=%s", key, messageID)
			_ = d.Ack(false)
			return
		}
	}
	err := fn(d)
	if err == nil {
		_ = d.Ack(false)
		return
	}
	var reject errReject
	if errors.As(err, &reject) {
		log.Printf("dead-letter key=%s: %v", key, err)
		_ = d.Nack(false, false)
		return
	}
	// Retryable failure: drop the inbox record so the redelivery is processed.
	if messageID != "" {
		redisRelease(ctx, e.rdb, inboxPrefix, messageID, key)
	}
	// A second failure dead-letters. Drop any leftover reservation first so a
	// match.request that kept its hold (failed offer publish) cannot pin a driver.
	if key == "match.request.command" && d.Redelivered && !e.dropHeldMatch(d) {
		log.Printf("retry key=%s still holding a driver: %v", key, err)
		_ = d.Nack(false, true)
		return
	}
	log.Printf("retry key=%s redelivered=%t: %v", key, d.Redelivered, err)
	_ = d.Nack(false, !d.Redelivered)
}
