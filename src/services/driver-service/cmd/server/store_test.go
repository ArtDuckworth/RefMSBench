package main

import (
	"context"
	"errors"
	"testing"
)

type recordingPersister struct {
	saved []Driver
	fail  bool
}

func (r *recordingPersister) Save(ctx context.Context, d *Driver) error {
	if r.fail {
		return errors.New("datastore unavailable")
	}
	r.saved = append(r.saved, *d)
	return nil
}

func (r *recordingPersister) Reserve(ctx context.Context, driverID, rideID, reservationID string) (bool, string, error) {
	if r.fail {
		return false, "PERSIST_FAILED", errors.New("datastore unavailable")
	}
	r.saved = append(r.saved, Driver{ID: driverID, Status: availabilityReserved, RideID: rideID, ReservationID: reservationID})
	return true, "", nil
}

func (r *recordingPersister) Start(ctx context.Context, driverID, rideID, reservationID string) (bool, string, error) {
	if r.fail {
		return false, "PERSIST_FAILED", errors.New("datastore unavailable")
	}
	r.saved = append(r.saved, Driver{ID: driverID, Status: availabilityOnRide, RideID: rideID, ReservationID: reservationID})
	return true, "", nil
}

func (r *recordingPersister) Release(ctx context.Context, driverID, reservationID string) (bool, error) {
	if r.fail {
		return false, errors.New("datastore unavailable")
	}
	r.saved = append(r.saved, Driver{ID: driverID, Status: availabilityAvailable, Desired: availabilityAvailable})
	return true, nil
}

func TestTransitionsArePersisted(t *testing.T) {
	p := &recordingPersister{}
	store := NewStore().WithPersister(p)
	store.Put(&Driver{ID: "drv_1", Status: "available", Desired: "available"})

	if ok, _, _ := store.Reserve(context.Background(), "drv_1", "ride_a", "res_1"); !ok {
		t.Fatal("reserve failed")
	}
	if ok, _, _ := store.Start(context.Background(), "drv_1", "ride_a", "res_1"); !ok {
		t.Fatal("start failed")
	}
	if ok, _, _ := store.Release(context.Background(), "drv_1", "res_1"); !ok {
		t.Fatal("release failed")
	}
	if len(p.saved) != 3 {
		t.Fatalf("expected reserve, start and release to be persisted, got %d writes", len(p.saved))
	}
	want := []string{"reserved", "on_ride", "available"}
	for i, status := range want {
		if p.saved[i].Status != status {
			t.Fatalf("write %d status = %q, want %q", i, p.saved[i].Status, status)
		}
	}
}

// A reservation that could not be durably recorded must not be visible in memory,
// otherwise a restart would free a driver another ride already believes it holds.
func TestReserveRollsBackWhenPersistenceFails(t *testing.T) {
	store := NewStore().WithPersister(&recordingPersister{fail: true})
	store.Put(&Driver{ID: "drv_1", Status: "available", Desired: "available"})

	ok, reason, found := store.Reserve(context.Background(), "drv_1", "ride_a", "res_1")
	if ok || !found || reason != "PERSIST_FAILED" {
		t.Fatalf("expected a persist failure, got ok=%t reason=%q found=%t", ok, reason, found)
	}
	if d := store.Get("drv_1"); d.Status != "available" || d.RideID != "" || d.ReservationID != "" {
		t.Fatalf("driver state leaked after a failed write: %+v", d)
	}
}

func TestStartIdempotentWhenOnRide(t *testing.T) {
	store := NewStore()
	store.Put(&Driver{ID: "drv_1", Status: availabilityReserved, RideID: "ride_a", ReservationID: "res_1"})
	if ok, _, _ := store.Start(context.Background(), "drv_1", "ride_a", "res_1"); !ok {
		t.Fatal("first start failed")
	}
	ok, reason, found := store.Start(context.Background(), "drv_1", "ride_a", "res_1")
	if !ok || !found || reason != "" {
		t.Fatalf("replay start failed ok=%t reason=%q found=%t", ok, reason, found)
	}
	if d := store.Get("drv_1"); d.Status != availabilityOnRide || d.RideID != "ride_a" {
		t.Fatalf("unexpected driver after replay start: %+v", d)
	}
}

func TestSetAvailabilityPersistsDesiredWhileReserved(t *testing.T) {
	p := &recordingPersister{}
	store := NewStore().WithPersister(p)
	store.Put(&Driver{ID: "drv_1", Status: availabilityReserved, Desired: availabilityAvailable, RideID: "ride_a", ReservationID: "res_1"})

	got, status, code := store.SetAvailability(context.Background(), "drv_1", availabilityUnavailable)
	if status != 200 || code != "" || got != availabilityReserved {
		t.Fatalf("got status=%d code=%q availability=%q", status, code, got)
	}
	if d := store.Get("drv_1"); d.Status != availabilityReserved || d.Desired != availabilityUnavailable {
		t.Fatalf("unexpected driver %+v", d)
	}
	if len(p.saved) != 1 || p.saved[0].Desired != availabilityUnavailable {
		t.Fatalf("persist writes: %+v", p.saved)
	}
}
