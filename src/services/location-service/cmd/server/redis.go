package main

import (
	"context"
	"net/url"

	"github.com/redis/go-redis/v9"
)

func newRedisClient(raw string) *redis.Client {
	if raw == "" {
		return redis.NewClient(&redis.Options{Addr: defaultRedisAddr, DialTimeout: redisDialTimeout})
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

func redisPing(rdb *redis.Client) bool {
	if rdb == nil {
		return true
	}
	ctx, cancel := context.WithTimeout(context.Background(), redisDialTimeout)
	defer cancel()
	return rdb.Ping(ctx).Err() == nil
}

func redisCtx() (context.Context, context.CancelFunc) {
	return context.WithTimeout(context.Background(), redisDialTimeout)
}
