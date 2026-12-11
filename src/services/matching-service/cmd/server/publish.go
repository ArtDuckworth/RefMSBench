package main

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	amqp "github.com/rabbitmq/amqp091-go"
)

const publishConfirmTimeout = 5 * time.Second

func (e *engine) publish(key string, body any, traceparent, corr, runID, commandID, eventID string) error {
	b, err := json.Marshal(body)
	if err != nil {
		return err
	}
	headers := amqp.Table{
		"traceparent":    []byte(traceparent),
		"run_id":         []byte(runID),
		"correlation_id": []byte(corr),
		"message_id":     []byte(publishMessageID(commandID, eventID)),
	}
	if commandID != "" {
		headers["command_id"] = []byte(commandID)
	}
	if eventID != "" {
		headers["event_id"] = []byte(eventID)
	}
	e.pubMu.Lock()
	defer e.pubMu.Unlock()
	if e.pub == nil {
		return fmt.Errorf("publish %s: broker not connected", key)
	}
	conf, err := e.pub.PublishWithDeferredConfirm(e.exchange, key, false, false, amqp.Publishing{
		ContentType:  "application/json",
		DeliveryMode: amqp.Persistent,
		Headers:      headers,
		Body:         b,
	})
	if err != nil {
		return err
	}
	if conf == nil {
		return fmt.Errorf("publish %s: confirms not enabled", key)
	}
	ctx, cancel := context.WithTimeout(context.Background(), publishConfirmTimeout)
	defer cancel()
	ok, err := conf.WaitContext(ctx)
	if err != nil {
		return fmt.Errorf("publish %s confirm: %w", key, err)
	}
	if !ok {
		return fmt.Errorf("publish %s not confirmed by broker", key)
	}
	return nil
}

func publishMessageID(commandID, eventID string) string {
	if eventID != "" {
		return eventID
	}
	if commandID != "" {
		return commandID
	}
	return newMessageID()
}

func (e *engine) setPub(ch *amqp.Channel) {
	e.pubMu.Lock()
	e.pub = ch
	e.pubMu.Unlock()
}
