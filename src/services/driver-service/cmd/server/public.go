package main

import (
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"time"
)

const (
	availabilityAvailable   = "available"
	availabilityUnavailable = "unavailable"
	availabilityReserved    = "reserved"
	availabilityOnRide      = "on_ride"
	driverAccountActive     = "active"
	defaultVehicleMake      = "Toyota"
	defaultVehicleModel     = "Prius"
	maxPublicBodyBytes      = 1 << 20
	localCorrelationID      = "corr-local"
)

func newPublicMux(store *Store) *http.ServeMux {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /drivers", func(w http.ResponseWriter, r *http.Request) {
		ids := httpIDsFromRequest(r)
		started := time.Now()
		corr := correlationID(r)
		listed := store.List()
		rows := make([]map[string]any, 0, len(listed))
		for _, d := range listed {
			rows = append(rows, driverSummary(d))
		}
		writeJSON(w, http.StatusOK, map[string]any{"drivers": rows})
		finishHTTP(r, "/drivers", http.StatusOK, ids, started, corr)
	})
	mux.HandleFunc("GET /drivers/{driverId}", func(w http.ResponseWriter, r *http.Request) {
		ids := httpIDsFromRequest(r)
		started := time.Now()
		corr := correlationID(r)
		id := r.PathValue("driverId")
		d := store.Get(id)
		if d == nil {
			writeError(w, http.StatusNotFound, "not_found", "driver not found", corr)
			finishHTTP(r, "/drivers/{driverId}", http.StatusNotFound, ids, started, corr)
			return
		}
		writeJSON(w, http.StatusOK, driverProfile(d))
		finishHTTP(r, "/drivers/{driverId}", http.StatusOK, ids, started, corr)
	})
	mux.HandleFunc("PATCH /drivers/{driverId}/availability", func(w http.ResponseWriter, r *http.Request) {
		ids := httpIDsFromRequest(r)
		started := time.Now()
		corr := correlationID(r)
		id := r.PathValue("driverId")
		var body struct {
			Availability string `json:"availability"`
		}
		if err := decodeLimitedJSON(r, &body); err != nil {
			writeError(w, http.StatusBadRequest, "invalid", "invalid request body", corr)
			finishHTTP(r, "/drivers/{driverId}/availability", http.StatusBadRequest, ids, started, corr)
			return
		}
		availability, status, code := store.SetAvailability(contextWithSpan(r.Context(), ids.traceId, ids.spanId), id, body.Availability)
		if status != http.StatusOK {
			noteAvailability(body.Availability, availabilityMetricResult(status))
			writeError(w, status, code, availabilityErrorMessage(code), corr)
			finishHTTP(r, "/drivers/{driverId}/availability", status, ids, started, corr)
			return
		}
		noteAvailability(body.Availability, "ok")
		writeJSON(w, http.StatusOK, map[string]any{"driverId": id, "availability": availability})
		finishHTTP(r, "/drivers/{driverId}/availability", http.StatusOK, ids, started, corr)
	})
	return mux
}

func driverSummary(d *Driver) map[string]any {
	row := map[string]any{
		"driverId":            d.ID,
		"displayName":         "Driver " + d.ID,
		"availability":        d.Status,
		"desiredAvailability": d.Desired,
	}
	if d.RideID != "" {
		row["rideId"] = d.RideID
	}
	if d.ReservationID != "" {
		row["reservationId"] = d.ReservationID
	}
	return row
}

func driverProfile(d *Driver) map[string]any {
	row := driverSummary(d)
	suffix := strings.TrimPrefix(d.ID, "drv_")
	row["status"] = driverAccountActive
	row["vehicle"] = map[string]any{
		"vehicleId":   "veh_" + suffix,
		"make":        defaultVehicleMake,
		"model":       defaultVehicleModel,
		"plateNumber": "REF-" + suffix,
	}
	return row
}

func correlationID(r *http.Request) string {
	if v := r.Header.Get("X-Correlation-Id"); v != "" {
		return v
	}
	return localCorrelationID
}

func writeError(w http.ResponseWriter, status int, code, message, corr string) {
	writeJSON(w, status, map[string]any{
		"error": map[string]any{"code": code, "message": message, "correlationId": corr},
	})
}

func availabilityMetricResult(status int) string {
	switch status {
	case http.StatusConflict:
		return "conflict"
	case http.StatusServiceUnavailable:
		return "unavailable"
	default:
		return "invalid"
	}
}

func availabilityErrorMessage(code string) string {
	switch code {
	case "conflict":
		return "availability cannot be set to reserved or on_ride"
	case "unavailable":
		return "availability update failed"
	default:
		return "invalid availability"
	}
}

func decodeLimitedJSON(r *http.Request, dest any) error {
	defer r.Body.Close()
	return json.NewDecoder(io.LimitReader(r.Body, maxPublicBodyBytes)).Decode(dest)
}
