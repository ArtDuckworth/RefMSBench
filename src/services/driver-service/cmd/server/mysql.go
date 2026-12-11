package main

import (
	"context"
	"database/sql"
	"fmt"
	_ "github.com/go-sql-driver/mysql"
	"net/url"
	"strings"
	"time"
)

type mysqlPersister struct{ db *sql.DB }

func (p *mysqlPersister) execStore(ctx context.Context, name, query string, args ...any) (int64, error) {
	started := time.Now()
	res, err := p.db.ExecContext(ctx, query, args...)
	result := "ok"
	if err != nil {
		result = "error"
	}
	emitStoreContext(ctx, name, result, started)
	if err != nil {
		return 0, err
	}
	return res.RowsAffected()
}

func (p *mysqlPersister) missingOrUnavailable(ctx context.Context, driverID string) (bool, string, error) {
	started := time.Now()
	var status string
	err := p.db.QueryRowContext(ctx, `SELECT status FROM driver.drivers WHERE driver_id = ?`, driverID).Scan(&status)
	result := "ok"
	if err != nil && err != sql.ErrNoRows {
		result = "error"
	}
	emitStoreContext(ctx, "MySQL select driver", result, started)
	if err == sql.ErrNoRows {
		return false, "", nil
	}
	if err != nil {
		return false, "PERSIST_FAILED", err
	}
	return false, "DRIVER_UNAVAILABLE", nil
}

func (p *mysqlPersister) Save(ctx context.Context, d *Driver) error {
	_, err := p.execStore(ctx, "MySQL upsert driver", `INSERT INTO driver.drivers (driver_id, status, desired, ride_id, reservation_id)
		VALUES (?, ?, ?, ?, ?) AS incoming
		ON DUPLICATE KEY UPDATE
			desired = incoming.desired,
			status = CASE WHEN driver.drivers.status IN (?, ?) THEN incoming.status ELSE driver.drivers.status END`,
		d.ID, d.Status, d.Desired, d.RideID, d.ReservationID,
		availabilityAvailable, availabilityUnavailable)
	return err
}

func (p *mysqlPersister) Reserve(ctx context.Context, driverID, rideID, reservationID string) (bool, string, error) {
	n, err := p.execStore(ctx, "MySQL reserve driver", `UPDATE driver.drivers
		SET status = CASE WHEN status = ? THEN ? ELSE status END, ride_id = ?, reservation_id = ?
		WHERE driver_id = ?
		  AND (status = ? OR (ride_id = ? AND reservation_id = ?))`,
		availabilityAvailable, availabilityReserved, rideID, reservationID, driverID,
		availabilityAvailable, rideID, reservationID)
	if err != nil {
		return false, "PERSIST_FAILED", err
	}
	if n == 1 {
		return true, "", nil
	}
	return p.missingOrUnavailable(ctx, driverID)
}

func (p *mysqlPersister) Start(ctx context.Context, driverID, rideID, reservationID string) (bool, string, error) {
	n, err := p.execStore(ctx, "MySQL start driver", `UPDATE driver.drivers
		SET status = ?
		WHERE driver_id = ? AND ride_id = ? AND reservation_id = ?
		  AND status IN (?, ?)`,
		availabilityOnRide, driverID, rideID, reservationID,
		availabilityReserved, availabilityOnRide)
	if err != nil {
		return false, "PERSIST_FAILED", err
	}
	if n == 1 {
		return true, "", nil
	}
	return p.missingOrUnavailable(ctx, driverID)
}

func (p *mysqlPersister) Release(ctx context.Context, driverID, reservationID string) (bool, error) {
	n, err := p.execStore(ctx, "MySQL release driver", `UPDATE driver.drivers
		SET status = CASE WHEN desired IN (?, ?) THEN desired ELSE ? END,
		    ride_id = '', reservation_id = ''
		WHERE driver_id = ?
		  AND (reservation_id = ? OR reservation_id = '')`,
		availabilityAvailable, availabilityUnavailable, availabilityAvailable,
		driverID, reservationID)
	if err != nil {
		return false, err
	}
	return n == 1, nil
}

func mysqlDSN(raw string) (string, error) {
	u, err := url.Parse(raw)
	if err != nil {
		return "", err
	}
	if u.Scheme != "mysql" {
		return "", fmt.Errorf("DATABASE_URL scheme must be mysql, got %q", u.Scheme)
	}
	user := ""
	pass := ""
	if u.User != nil {
		user = u.User.Username()
		pass, _ = u.User.Password()
	}
	host := u.Host
	if host == "" {
		return "", fmt.Errorf("DATABASE_URL missing host")
	}
	if !strings.Contains(host, ":") {
		host += ":3306"
	}
	dbName := strings.TrimPrefix(u.Path, "/")
	if dbName == "" {
		return "", fmt.Errorf("DATABASE_URL missing database")
	}
	q := u.RawQuery
	if q == "" {
		q = "parseTime=true&timeout=5s&clientFoundRows=true"
	} else {
		if !strings.Contains(q, "parseTime=") {
			q += "&parseTime=true"
		}
		if !strings.Contains(q, "clientFoundRows=") {
			q += "&clientFoundRows=true"
		}
	}
	return fmt.Sprintf("%s:%s@tcp(%s)/%s?%s", user, pass, host, dbName, q), nil
}

func loadMySQL(rawURL string, store *Store) (*sql.DB, error) {
	dsn, err := mysqlDSN(rawURL)
	if err != nil {
		return nil, err
	}
	db, err := sql.Open("mysql", dsn)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(16)
	db.SetConnMaxLifetime(time.Minute)
	rows, err := db.Query(`SELECT driver_id, status, desired, ride_id, reservation_id FROM driver.drivers`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		d := &Driver{}
		if err := rows.Scan(&d.ID, &d.Status, &d.Desired, &d.RideID, &d.ReservationID); err != nil {
			return nil, err
		}
		store.Put(d)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	store.WithPersister(&mysqlPersister{db: db})
	return db, nil
}
