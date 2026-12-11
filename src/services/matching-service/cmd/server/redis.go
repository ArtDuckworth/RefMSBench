package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"time"

	"github.com/redis/go-redis/v9"
)

const (
	redisDialTimeout = 2 * time.Second
	workflowClaimTTL = 300 * time.Second
	driverLockTTL    = 60 * time.Second
	offerResultTTL   = 60 * time.Second
	defaultRedisAddr = "127.0.0.1:6379"
)

var (
	releaseScript    = redis.NewScript(`if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end`)
	claimOrOwnScript = redis.NewScript(`if redis.call('SET', KEYS[1], ARGV[1], 'NX', 'EX', ARGV[2]) then return 1 ` +
		`elseif redis.call('GET', KEYS[1]) == ARGV[1] then return 1 else return 0 end`)
)

func newRedisClient(raw string) *redis.Client {
	if raw == "" {
		return nil
	}
	opt, err := redis.ParseURL(raw)
	if err != nil {
		opt = &redis.Options{Addr: redisAddr(raw), DialTimeout: redisDialTimeout}
	} else if opt.DialTimeout == 0 {
		opt.DialTimeout = redisDialTimeout
	}
	return redis.NewClient(opt)
}

func redisAddr(raw string) string {
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" {
		return defaultRedisAddr
	}
	return u.Host
}

func redisCtx(ctx context.Context) (context.Context, context.CancelFunc) {
	return context.WithTimeout(ctx, redisDialTimeout)
}

func doRedis(ctx context.Context, name string, work func(ctx context.Context) error) error {
	started := time.Now()
	ctx, cancel := redisCtx(ctx)
	defer cancel()
	err := work(ctx)
	result := "ok"
	if err != nil && err != redis.Nil {
		result = "error"
	}
	emitStoreContext(ctx, name, result, started)
	return err
}

func redisClaim(ctx context.Context, rdb *redis.Client, prefix, key, owner string) (bool, error) {
	if rdb == nil {
		return true, nil
	}
	var ok bool
	err := doRedis(ctx, "Redis claim", func(ctx context.Context) error {
		var err error
		ok, err = rdb.SetNX(ctx, prefix+key, owner, workflowClaimTTL).Result()
		return err
	})
	return ok, err
}

func redisClaimOrOwn(ctx context.Context, rdb *redis.Client, prefix, key, owner string) (bool, error) {
	if rdb == nil {
		return true, nil
	}
	var n int
	err := doRedis(ctx, "Redis claim", func(ctx context.Context) error {
		var err error
		n, err = claimOrOwnScript.Run(ctx, rdb, []string{prefix + key}, owner, int(workflowClaimTTL/time.Second)).Int()
		return err
	})
	return n == 1, err
}

func redisRelease(ctx context.Context, rdb *redis.Client, prefix, key, owner string) {
	if rdb == nil {
		return
	}
	_ = doRedis(ctx, "Redis release", func(ctx context.Context) error {
		return releaseScript.Run(ctx, rdb, []string{prefix + key}, owner).Err()
	})
}

func redisLock(ctx context.Context, rdb *redis.Client, prefix, driverID, rideID string) (bool, error) {
	if rdb == nil {
		return true, nil
	}
	var n int
	err := doRedis(ctx, "Redis lock", func(ctx context.Context) error {
		var err error
		n, err = claimOrOwnScript.Run(ctx, rdb, []string{prefix + driverID}, rideID, int(driverLockTTL/time.Second)).Int()
		return err
	})
	return n == 1, err
}

func redisUnlock(ctx context.Context, rdb *redis.Client, prefix, driverID, rideID string) {
	redisRelease(ctx, rdb, prefix, driverID, rideID)
}

func redisPing(rdb *redis.Client) bool {
	ctx := context.Background()
	if rdb == nil {
		return true
	}
	ctx, cancel := redisCtx(ctx)
	defer cancel()
	return rdb.Ping(ctx).Err() == nil
}

func offerResultKey(offerID string) string {
	return "match:offer:result:" + offerID
}

func pushOfferResult(ctx context.Context, rdb *redis.Client, offerID, result string) {
	if rdb == nil {
		return
	}
	_ = doRedis(ctx, "Redis push_offer_result", func(ctx context.Context) error {
		key := offerResultKey(offerID)
		if err := rdb.RPush(ctx, key, result).Err(); err != nil {
			return err
		}
		return rdb.Expire(ctx, key, offerResultTTL).Err()
	})
}

func waitOfferResult(ctx context.Context, rdb *redis.Client, offerID string, timeout time.Duration) (string, error) {
	if rdb == nil {
		return "timeout", nil
	}
	if outcome, ok, err := loadOfferOutcome(ctx, rdb, offerID); err != nil {
		return "", err
	} else if ok {
		return outcome, nil
	}
	ctx, cancel := context.WithTimeout(ctx, timeout+time.Second)
	defer cancel()
	started := time.Now()
	vals, err := rdb.BLPop(ctx, timeout, offerResultKey(offerID)).Result()
	result := "ok"
	if err != nil && err != redis.Nil {
		result = "error"
	}
	emitStoreContext(ctx, "Redis wait_offer_result", result, started)
	if err != nil && err != redis.Nil {
		return "", err
	}
	if err == redis.Nil || len(vals) < 2 {
		_, _ = saveOfferOutcome(ctx, rdb, offerID, "timeout")
		if outcome, ok, loadErr := loadOfferOutcome(ctx, rdb, offerID); loadErr != nil {
			return "", loadErr
		} else if ok {
			return outcome, nil
		}
		return "timeout", nil
	}
	_, _ = saveOfferOutcome(ctx, rdb, offerID, vals[1])
	if outcome, ok, loadErr := loadOfferOutcome(ctx, rdb, offerID); loadErr != nil {
		return "", loadErr
	} else if ok {
		return outcome, nil
	}
	return vals[1], nil
}

func matchResultKey(prefix, rideID string) string {
	return prefix + rideID + ":result"
}

func saveWorkflowJSON(ctx context.Context, rdb *redis.Client, key, operation string, value any) error {
	if rdb == nil {
		return nil
	}
	data, err := json.Marshal(value)
	if err != nil {
		return err
	}
	return doRedis(ctx, operation, func(ctx context.Context) error {
		return rdb.Set(ctx, key, data, workflowClaimTTL).Err()
	})
}

func loadWorkflowJSON(ctx context.Context, rdb *redis.Client, key, operation string, value any) (bool, error) {
	if rdb == nil {
		return false, nil
	}
	var data []byte
	err := doRedis(ctx, operation, func(ctx context.Context) error {
		var err error
		data, err = rdb.Get(ctx, key).Bytes()
		return err
	})
	if err == redis.Nil || (err == nil && len(data) == 0) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if err := json.Unmarshal(data, value); err != nil {
		return false, fmt.Errorf("corrupt workflow record %s: %w", key, err)
	}
	return true, nil
}

func saveMatchResult(ctx context.Context, rdb *redis.Client, prefix, rideID string, body map[string]any) error {
	return saveWorkflowJSON(ctx, rdb, matchResultKey(prefix, rideID), "Redis result", body)
}

func loadMatchResult(ctx context.Context, rdb *redis.Client, prefix, rideID string) (map[string]any, bool, error) {
	var body map[string]any
	found, err := loadWorkflowJSON(ctx, rdb, matchResultKey(prefix, rideID), "Redis result", &body)
	if !found {
		return nil, false, err
	}
	return body, true, nil
}

func matchPhaseKey(prefix, rideID string) string {
	return prefix + rideID + ":phase"
}

func offerOutcomeKey(offerID string) string {
	return "match:offer:outcome:" + offerID
}

func saveMatchPhase(ctx context.Context, rdb *redis.Client, prefix, rideID string, phase *matchPhase) error {
	if phase == nil {
		return nil
	}
	return saveWorkflowJSON(ctx, rdb, matchPhaseKey(prefix, rideID), "Redis phase", phase)
}

func loadMatchPhase(ctx context.Context, rdb *redis.Client, prefix, rideID string) (*matchPhase, error) {
	var phase matchPhase
	found, err := loadWorkflowJSON(ctx, rdb, matchPhaseKey(prefix, rideID), "Redis phase", &phase)
	if !found {
		return nil, err
	}
	return &phase, nil
}

func clearMatchPhase(ctx context.Context, rdb *redis.Client, prefix, rideID string) {
	if rdb == nil {
		return
	}
	_ = doRedis(ctx, "Redis clear_phase", func(ctx context.Context) error { return rdb.Del(ctx, matchPhaseKey(prefix, rideID)).Err() })
}

func saveOfferOutcome(ctx context.Context, rdb *redis.Client, offerID, result string) (bool, error) {
	if rdb == nil || offerID == "" || result == "" {
		return false, nil
	}
	var ok bool
	err := doRedis(ctx, "Redis outcome", func(ctx context.Context) error {
		var err error
		ok, err = rdb.SetNX(ctx, offerOutcomeKey(offerID), result, offerResultTTL).Result()
		return err
	})
	return ok, err
}

func loadOfferOutcome(ctx context.Context, rdb *redis.Client, offerID string) (string, bool, error) {
	if rdb == nil || offerID == "" {
		return "", false, nil
	}
	var s string
	err := doRedis(ctx, "Redis outcome", func(ctx context.Context) error {
		var err error
		s, err = rdb.Get(ctx, offerOutcomeKey(offerID)).Result()
		return err
	})
	if err == redis.Nil || (err == nil && s == "") {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	return s, true, nil
}
