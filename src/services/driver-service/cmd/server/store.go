package main

import (
	"context"
	"hash/fnv"
	"log"
	"net/http"
	"sort"
	"sync"
)

// Persister writes transitions to the owning datastore before they become visible.
type Persister interface {
	Save(ctx context.Context, d *Driver) error
	Reserve(ctx context.Context, driverID, rideID, reservationID string) (ok bool, reason string, err error)
	Start(ctx context.Context, driverID, rideID, reservationID string) (ok bool, reason string, err error)
	Release(ctx context.Context, driverID, reservationID string) (ok bool, err error)
}

type Store struct {
	mu sync.RWMutex
	d  map[string]Driver
	p  Persister
	// Bounded stripes serialize transitions for a driver without holding the
	// cache mutex during datastore I/O or allocating a lock for every request.
	transitions [64]sync.Mutex
}

func NewStore() *Store { return &Store{d: map[string]Driver{}} }

// WithPersister configures persistence before serving requests.
func (s *Store) WithPersister(p Persister) *Store { s.p = p; return s }

func (s *Store) transitionLock(id string) *sync.Mutex {
	h := fnv.New64a()
	_, _ = h.Write([]byte(id))
	return &s.transitions[h.Sum64()%uint64(len(s.transitions))]
}

func (s *Store) Put(drv *Driver) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.d[drv.ID] = *drv
}

func (s *Store) List() []*Driver {
	s.mu.RLock()
	out := make([]*Driver, 0, len(s.d))
	for _, d := range s.d {
		out = append(out, &d)
	}
	s.mu.RUnlock()
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

func (s *Store) Get(id string) *Driver {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if d, found := s.d[id]; found {
		return &d
	}
	return nil
}

func (s *Store) Reserve(ctx context.Context, driverID, rideID, reservationID string) (bool, string, bool) {
	lock := s.transitionLock(driverID)
	lock.Lock()
	defer lock.Unlock()
	d := s.Get(driverID)
	if s.p != nil {
		ok, reason, err := s.p.Reserve(ctx, driverID, rideID, reservationID)
		if err != nil {
			log.Printf("persist reserve driver=%s: %v", driverID, err)
			return false, "PERSIST_FAILED", true
		}
		if !ok {
			return false, reason, reason != ""
		}
		if d == nil {
			d = &Driver{ID: driverID}
		}
	} else {
		if d == nil {
			return false, "", false
		}
		if d.ReservationID == reservationID && d.RideID == rideID {
			return true, "", true
		}
		if d.Status != availabilityAvailable {
			return false, "DRIVER_UNAVAILABLE", true
		}
	}
	next := d.reservedFor(rideID, reservationID)
	s.Put(&next)
	return true, "", true
}

func (s *Store) Release(ctx context.Context, driverID, reservationID string) (ok bool, found bool, persistFailed bool) {
	lock := s.transitionLock(driverID)
	lock.Lock()
	defer lock.Unlock()
	d := s.Get(driverID)
	if s.p != nil {
		released, err := s.p.Release(ctx, driverID, reservationID)
		if err != nil {
			log.Printf("persist release driver=%s: %v", driverID, err)
			return false, true, true
		}
		if !released {
			return false, d != nil, false
		}
		if d == nil {
			d = &Driver{ID: driverID}
		}
	} else {
		if d == nil {
			return false, false, false
		}
		if d.ReservationID != "" && d.ReservationID != reservationID {
			return false, true, false
		}
	}
	next := d.released()
	s.Put(&next)
	return true, true, false
}

func (s *Store) SetAvailability(ctx context.Context, driverID, availability string) (string, int, string) {
	switch availability {
	case availabilityAvailable, availabilityUnavailable:
	case availabilityReserved, availabilityOnRide:
		return "", http.StatusConflict, "conflict"
	default:
		return "", http.StatusBadRequest, "invalid"
	}
	lock := s.transitionLock(driverID)
	lock.Lock()
	defer lock.Unlock()
	d := s.Get(driverID)
	if d == nil {
		d = &Driver{ID: driverID}
	}
	next := desiredAvailability(*d, availability)
	if s.p != nil {
		if err := s.p.Save(ctx, &next); err != nil {
			log.Printf("persist driver=%s: %v", driverID, err)
			return "", http.StatusServiceUnavailable, "unavailable"
		}
	}
	s.Put(&next)
	return next.Status, http.StatusOK, ""
}

func (s *Store) Start(ctx context.Context, driverID, rideID, reservationID string) (bool, string, bool) {
	lock := s.transitionLock(driverID)
	lock.Lock()
	defer lock.Unlock()
	d := s.Get(driverID)
	if s.p != nil {
		ok, reason, err := s.p.Start(ctx, driverID, rideID, reservationID)
		if err != nil {
			log.Printf("persist start driver=%s: %v", driverID, err)
			return false, "PERSIST_FAILED", true
		}
		if !ok {
			return false, reason, reason != ""
		}
		if d == nil {
			d = &Driver{ID: driverID}
		}
	} else {
		if d == nil {
			return false, "", false
		}
		if d.RideID != rideID || d.ReservationID != reservationID || (d.Status != availabilityReserved && d.Status != availabilityOnRide) {
			return false, "DRIVER_UNAVAILABLE", true
		}
	}
	d.Status, d.RideID, d.ReservationID = availabilityOnRide, rideID, reservationID
	s.Put(d)
	return true, "", true
}
