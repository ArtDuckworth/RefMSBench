package main

import (
	"database/sql"
	"log"
	"net/http"
	"os"
	"time"
)

func requireEnv(name string) string {
	v := os.Getenv(name)
	if v == "" {
		log.Fatalf("missing required environment variable %s", name)
	}
	return v
}

func main() {
	serviceName := requireEnv("SERVICE_NAME")
	adminPort := requireEnv("ADMIN_PORT")
	httpPort := requireEnv("HTTP_PORT")
	grpcPort := requireEnv("GRPC_PORT")
	store := NewStore()
	var db *sql.DB
	raw := os.Getenv("DATABASE_URL")
	if raw == "" {
		log.Fatal("DATABASE_URL is required")
	}
	loaded, err := loadMySQL(raw, store)
	if err != nil {
		log.Fatalf("mysql: %v", err)
	}
	db = loaded
	startedAt := time.Now().UTC()
	go func() {
		log.Fatal(http.ListenAndServe(":"+adminPort, newAdminMux(serviceName, startedAt, func() bool {
			return db != nil && db.Ping() == nil
		})))
	}()
	go func() {
		log.Fatal(http.ListenAndServe(":"+httpPort, newPublicMux(store)))
	}()
	log.Printf("%s grpc=:%s http=:%s admin=:%s", serviceName, grpcPort, httpPort, adminPort)
	log.Fatal(serveGRPC(":"+grpcPort, store))
}
