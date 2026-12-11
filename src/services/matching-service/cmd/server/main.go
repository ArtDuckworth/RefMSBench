package main

import (
	"log"
	"net/http"
	"os"
	"sync/atomic"
	"time"

	amqp "github.com/rabbitmq/amqp091-go"
	driverpb "github.com/refmsbench/matching-service/driverpb"
	locationpb "github.com/refmsbench/matching-service/locationpb"
	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials/insecure"
)

const amqpReconnectDelay = time.Second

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
	startedAt := time.Now().UTC()
	var liveConn atomic.Pointer[amqp.Connection]
	var readyRedis func() bool

	amqpURL := os.Getenv("AMQP_URL")
	if amqpURL == "" {
		log.Fatal("missing required environment variable AMQP_URL")
	}
	exchange := getenv("AMQP_EXCHANGE", "refmsbench.topic")

	locHost := getenv("LOCATION_SERVICE_GRPC_ADDRESS", "location-service:9184")
	drvHost := getenv("DRIVER_SERVICE_GRPC_ADDRESS", "driver-service:9183")
	locConn, err := grpc.NewClient(locHost, grpc.WithTransportCredentials(insecure.NewCredentials()))
	if err != nil {
		log.Fatal(err)
	}
	drvConn, err := grpc.NewClient(drvHost, grpc.WithTransportCredentials(insecure.NewCredentials()))
	if err != nil {
		log.Fatal(err)
	}
	e := &engine{
		exchange: exchange,
		// Without Redis every claim, lock, and dedup silently succeeds, so the
		// service would stay healthy while duplicating matches. Fail closed.
		rdb:            newRedisClient(requireEnv("REDIS_URL")),
		lockPrefix:     getenv("REDIS_KEY_PREFIX", "lock:driver:"),
		workflowPrefix: getenv("REDIS_WORKFLOW_PREFIX", "match:ride:"),
		loc:            locationpb.NewLocationServiceClient(locConn),
		drv:            driverpb.NewDriverServiceClient(drvConn),
		locHost:        locHost,
		drvHost:        drvHost,
	}
	if h, _, _ := splitHost(locHost); h != "" {
		e.locHost = h
	}
	if h, _, _ := splitHost(drvHost); h != "" {
		e.drvHost = h
	}
	readyRedis = func() bool {
		return redisPing(e.rdb)
	}

	go func() {
		log.Fatal(http.ListenAndServe(":"+adminPort, newAdminMux(serviceName, startedAt, func() bool {
			conn := liveConn.Load()
			if conn == nil || conn.IsClosed() {
				return false
			}
			return readyRedis == nil || readyRedis()
		})))
	}()
	log.Printf("%s listening admin=%s", serviceName, adminPort)
	for {
		conn, ch, err := dialBroker(amqpURL, exchange)
		if err != nil {
			log.Printf("amqp dial: %v", err)
			time.Sleep(amqpReconnectDelay)
			continue
		}
		liveConn.Store(conn)
		e.setPub(ch)
		if err := e.startConsumers(conn, exchange); err != nil {
			log.Printf("amqp consume: %v", err)
			liveConn.Store(nil)
			e.setPub(nil)
			_ = conn.Close()
			time.Sleep(amqpReconnectDelay)
			continue
		}
		closeErr := <-conn.NotifyClose(make(chan *amqp.Error, 1))
		log.Printf("amqp connection closed: %v; reconnecting", closeErr)
		liveConn.Store(nil)
		e.setPub(nil)
		_ = conn.Close()
		time.Sleep(amqpReconnectDelay)
	}
}

func dialBroker(url, exchange string) (*amqp.Connection, *amqp.Channel, error) {
	conn, err := amqp.Dial(url)
	if err != nil {
		return nil, nil, err
	}
	ch, err := conn.Channel()
	if err != nil {
		_ = conn.Close()
		return nil, nil, err
	}
	if err := ch.ExchangeDeclare(exchange, "topic", true, false, false, false, nil); err != nil {
		_ = conn.Close()
		return nil, nil, err
	}
	if err := ch.Confirm(false); err != nil {
		_ = conn.Close()
		return nil, nil, err
	}
	return conn, ch, nil
}

func splitHost(addr string) (string, string, bool) {
	for i := 0; i < len(addr); i++ {
		if addr[i] == ':' {
			return addr[:i], addr[i+1:], true
		}
	}
	return addr, "", false
}
