package main

import (
	"fmt"
	"sync"
	"time"

	amqp "github.com/rabbitmq/amqp091-go"
	"github.com/redis/go-redis/v9"
	driverpb "github.com/refmsbench/matching-service/driverpb"
	locationpb "github.com/refmsbench/matching-service/locationpb"
)

type engine struct {
	exchange       string
	rdb            *redis.Client
	lockPrefix     string
	workflowPrefix string
	pub            *amqp.Channel
	pubMu          sync.Mutex
	inflight       sync.Map
	results        sync.Map
	loc            locationpb.LocationServiceClient
	drv            driverpb.DriverServiceClient
	locHost        string
	drvHost        string
	pending        sync.Map
}

type matchCmd struct {
	CommandID          string  `json:"commandId"`
	RideID             string  `json:"rideId"`
	PassengerID        string  `json:"passengerId"`
	PickupLatitude     float64 `json:"pickupLatitude"`
	PickupLongitude    float64 `json:"pickupLongitude"`
	SearchRadiusMeters float64 `json:"searchRadiusMeters"`
}

type offerResult struct {
	CommandID string `json:"commandId"`
	RideID    string `json:"rideId"`
	DriverID  string `json:"driverId"`
	Result    string `json:"result"`
}

type lifecycle struct {
	EventID       string `json:"eventId"`
	RideID        string `json:"rideId"`
	PassengerID   string `json:"passengerId"`
	DriverID      string `json:"driverId"`
	ReservationID string `json:"reservationId"`
	EventType     string `json:"eventType"`
}

// matchPhase is the durable workflow cursor under match:ride:{rideId}:phase.
// Redelivery of the same commandId resumes this instead of reserving a second driver.
type matchPhase struct {
	CommandID      string   `json:"commandId"`
	RideID         string   `json:"rideId"`
	Phase          string   `json:"phase"`
	DriverID       string   `json:"driverId,omitempty"`
	ResID          string   `json:"reservationId,omitempty"`
	OfferID        string   `json:"offerId,omitempty"`
	OfferExpiresAt string   `json:"offerExpiresAt,omitempty"`
	OfferPublished bool     `json:"offerPublished,omitempty"`
	OfferSeq       int      `json:"offerSeq"`
	Tried          []string `json:"tried,omitempty"`
}

func (phase matchPhase) offering(id string, expires time.Time) matchPhase {
	phase.Phase = "offering"
	phase.OfferID = id
	phase.OfferExpiresAt = expires.UTC().Format(time.RFC3339)
	phase.OfferSeq++
	return phase
}

func header(d amqp.Delivery, name string) string {
	v, ok := d.Headers[name]
	if !ok {
		return ""
	}
	switch t := v.(type) {
	case []byte:
		return string(t)
	case string:
		return t
	default:
		return fmt.Sprint(t)
	}
}
