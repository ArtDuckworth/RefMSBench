package main

type Driver struct {
	ID, Status, Desired, RideID, ReservationID string
}

func releasedAvailability(desired string) string {
	if desired == availabilityUnavailable {
		return availabilityUnavailable
	}
	return availabilityAvailable
}

// desiredAvailability is the pure availability policy. Active reservations keep
// their current state while recording the driver's choice for eventual release.
func desiredAvailability(driver Driver, availability string) Driver {
	driver.Desired = availability
	if driver.Status != availabilityReserved && driver.Status != availabilityOnRide {
		driver.Status = availability
	}
	return driver
}

// A Reserve replay after Start keeps the on-ride state.
func (driver Driver) reservedFor(rideID, reservationID string) Driver {
	if driver.Status != availabilityOnRide || driver.RideID != rideID || driver.ReservationID != reservationID {
		driver.Status = availabilityReserved
	}
	driver.RideID, driver.ReservationID = rideID, reservationID
	return driver
}

func (driver Driver) released() Driver {
	driver.Status = releasedAvailability(driver.Desired)
	driver.RideID, driver.ReservationID = "", ""
	return driver
}
