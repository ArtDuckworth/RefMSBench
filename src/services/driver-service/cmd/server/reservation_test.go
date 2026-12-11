package main

import (
	"context"
	"database/sql"
	"os"
	"testing"
	"time"
)

func TestReserveReplayPreservesStartedRide(t *testing.T) {
	for _, persistent := range []bool{false, true} {
		store := NewStore()
		if persistent {
			store.WithPersister(&recordingPersister{})
		}
		store.Put(&Driver{ID: "d", Status: availabilityAvailable, Desired: availabilityAvailable})
		store.Reserve(context.Background(), "d", "ride", "reservation")
		store.Start(context.Background(), "d", "ride", "reservation")
		ok, reason, found := store.Reserve(context.Background(), "d", "ride", "reservation")
		if !ok || !found || reason != "" || store.Get("d").Status != availabilityOnRide {
			t.Fatalf("persistent=%t replay regressed started ride: %+v", persistent, store.Get("d"))
		}
	}
}

func TestStoreOwnsDriverCopies(t *testing.T) {
	store := NewStore()
	d := &Driver{ID: "d", Status: availabilityAvailable}
	store.Put(d)
	d.Status = availabilityReserved
	got := store.Get("d")
	if got.Status != availabilityAvailable {
		t.Fatal("caller changed stored state")
	}
	got.Status = availabilityReserved
	if store.Get("d").Status != availabilityAvailable {
		t.Fatal("reader changed stored state")
	}
}

type blockingPersister struct {
	recordingPersister
	reserveEntered, reserveAllowed, startEntered chan struct{}
}

func (p *blockingPersister) Reserve(ctx context.Context, driverID, rideID, reservationID string) (bool, string, error) {
	close(p.reserveEntered)
	<-p.reserveAllowed
	return true, "", nil
}
func (p *blockingPersister) Start(ctx context.Context, driverID, rideID, reservationID string) (bool, string, error) {
	close(p.startEntered)
	return true, "", nil
}

func TestPersistentTransitionsPreserveOrder(t *testing.T) {
	p := &blockingPersister{reserveEntered: make(chan struct{}), reserveAllowed: make(chan struct{}), startEntered: make(chan struct{})}
	store := NewStore().WithPersister(p)
	store.Put(&Driver{ID: "d", Status: availabilityAvailable})
	reserved, started := make(chan struct{}), make(chan struct{})
	go func() { store.Reserve(context.Background(), "d", "ride", "reservation"); close(reserved) }()
	<-p.reserveEntered
	go func() { store.Start(context.Background(), "d", "ride", "reservation"); close(started) }()
	select {
	case <-p.startEntered:
		close(p.reserveAllowed)
		<-reserved
		<-started
		t.Fatal("start overtook an unfinished reservation transition")
	case <-time.After(30 * time.Millisecond):
	}
	// Reads remain available while datastore I/O is blocked.
	if store.Get("d").Status != availabilityAvailable {
		t.Fatal("uncommitted transition visible")
	}
	close(p.reserveAllowed)
	<-reserved
	<-started
	if store.Get("d").Status != availabilityOnRide {
		t.Fatal("cache does not reflect the final durable transition")
	}
}

func TestMySQLReserveReplayPreservesStartedRide(t *testing.T) {
	raw := os.Getenv("DRIVER_TEST_MYSQL_URL")
	if raw == "" {
		t.Skip("requires an isolated MySQL instance with the driver migration applied")
	}
	dsn, err := mysqlDSN(raw)
	if err != nil {
		t.Fatal(err)
	}
	db, err := sql.Open("mysql", dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	p := &mysqlPersister{db: db}
	id := "replay-regression"
	defer db.Exec("DELETE FROM driver.drivers WHERE driver_id = ?", id)
	if err := p.Save(context.Background(), &Driver{ID: id, Status: availabilityAvailable, Desired: availabilityAvailable}); err != nil {
		t.Fatal(err)
	}
	if ok, _, err := p.Reserve(context.Background(), id, "ride", "reservation"); err != nil || !ok {
		t.Fatalf("reserve: %v", err)
	}
	if ok, _, err := p.Start(context.Background(), id, "ride", "reservation"); err != nil || !ok {
		t.Fatalf("start: %v", err)
	}
	if ok, _, err := p.Reserve(context.Background(), id, "ride", "reservation"); err != nil || !ok {
		t.Fatalf("replay: %v", err)
	}
	var state string
	if err := db.QueryRow("SELECT status FROM driver.drivers WHERE driver_id = ?", id).Scan(&state); err != nil {
		t.Fatal(err)
	}
	if state != availabilityOnRide {
		t.Fatalf("replay regressed MySQL state to %q", state)
	}
}
