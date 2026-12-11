package main

import (
	"context"
	"time"

	"github.com/redis/go-redis/v9"
)

// lastSeenScores returns observation times for the queried candidates.
func lastSeenScores(ctx context.Context, rdb *redis.Client, ids []string) (map[string]int64, error) {
	out := make(map[string]int64, len(ids))
	if len(ids) == 0 {
		return out, nil
	}
	started := time.Now()
	scores, err := rdb.ZMScore(ctx, lastSeenKey, ids...).Result()
	emitStoreContext(ctx, "Redis last_seen", resultAttributes(err)["result"], started)
	if err != nil {
		return nil, err
	}
	for i, id := range ids {
		if i < len(scores) {
			out[id] = int64(scores[i])
		}
	}
	return out, nil
}

func freshnessCutoff(ctx context.Context, rdb *redis.Client) (int64, error) {
	started := time.Now()
	newest, err := rdb.ZRevRangeWithScores(ctx, lastSeenKey, 0, 0).Result()
	emitStoreContext(ctx, "Redis freshness", resultAttributes(err)["result"], started)
	if err != nil {
		return 0, err
	}
	if len(newest) == 0 {
		return 0, nil
	}
	return int64(newest[0].Score) - staleAfter.Milliseconds(), nil
}

const writeLocationScript = `
local lastSeen = KEYS[1]
local geo = KEYS[2]
local id = ARGV[1]
local score = tonumber(ARGV[2])
local lng = tonumber(ARGV[3])
local lat = tonumber(ARGV[4])
local cur = redis.call('ZSCORE', lastSeen, id)
if cur and tonumber(cur) > score then
  return 0
end
redis.call('ZADD', lastSeen, score, id)
redis.call('GEOADD', geo, lng, lat, id)
return 1
`

const pruneStaleScript = `
local lastSeen = KEYS[1]
local geo = KEYS[2]
local cutoff = tonumber(ARGV[1])
local stale = redis.call('ZRANGEBYSCORE', lastSeen, '-inf', '(' .. cutoff)
local removed = 0
for i, id in ipairs(stale) do
  local score = tonumber(redis.call('ZSCORE', lastSeen, id))
  if score and score < cutoff then
    redis.call('ZREM', lastSeen, id)
    redis.call('ZREM', geo, id)
    removed = removed + 1
  end
end
return removed
`

func writeDriverLocation(ctx context.Context, rdb *redis.Client, geoKey, driverID string, lng, lat float64, observedMs int64) (bool, error) {
	n, err := rdb.Eval(ctx, writeLocationScript, []string{lastSeenKey, geoKey}, driverID, observedMs, lng, lat).Int()
	return n == 1, err
}

func pruneStale(ctx context.Context, rdb *redis.Client, geoKey string, cutoff int64) error {
	if cutoff <= 0 {
		return nil
	}
	started := time.Now()
	n, err := rdb.Eval(ctx, pruneStaleScript, []string{lastSeenKey, geoKey}, cutoff).Int()
	emitStoreContext(ctx, "Redis prune_stale", resultAttributes(err)["result"], started)
	if err != nil {
		return err
	}
	if n > 0 {
		noteCleanup(int64(n))
	}
	return nil
}
