namespace RefMSBench.RideService;

// One critical section corresponds to one transaction in the SQL adapter.
public sealed class MemoryRides(TimeProvider? clock = null) : IRides
{
    static readonly TimeSpan ClaimTtl = TimeSpan.FromSeconds(30);
    readonly TimeProvider _clock = clock ?? TimeProvider.System;
    readonly object _gate = new();
    readonly Dictionary<string, Ride> _items = new();
    readonly Dictionary<string, RideRating> _ratings = new();
    readonly Dictionary<string, DateTimeOffset> _completeClaims = new();
    readonly Dictionary<string, Publication> _outbox = new();
    sealed record Publication(OutboxDraft Draft, DateTimeOffset? ClaimedAt = null, bool Published = false);

    public Task<bool> Insert(Ride ride, params OutboxDraft[] outbox)
    {
        lock (_gate)
        {
            if (!_items.TryAdd(ride.RideId, ride)) return Task.FromResult(false);
            Enqueue(outbox);
            return Task.FromResult(true);
        }
    }

    public Task<Ride?> ById(string id)
    {
        lock (_gate) return Task.FromResult(_items.GetValueOrDefault(id));
    }

    public Task<Ride?> ApplyMatch(string rideId, string status, string? driverId, string? reservationId, params OutboxDraft[] outbox) =>
        Transition(rideId, ["requested"], r => r with { Status = status, DriverId = driverId, ReservationId = reservationId }, outbox);

    public Task<Ride?> Transition(string rideId, IReadOnlyCollection<string> from, Func<Ride, Ride> patch, params OutboxDraft[] outbox)
    {
        lock (_gate)
        {
            if (!_items.TryGetValue(rideId, out var ride) || !from.Contains(ride.Status))
                return Task.FromResult<Ride?>(null);
            return Commit(ride, patch, outbox);
        }
    }

    Task<Ride?> Commit(Ride current, Func<Ride, Ride> patch, OutboxDraft[] outbox)
    {
        var next = patch(current);
        _items[current.RideId] = next;
        Enqueue(outbox);
        return Task.FromResult<Ride?>(next);
    }

    public Task<Ride?> ApplyPaymentResult(string rideId, string paymentStatus) =>
        Transition(rideId, ["completed"], r =>
            r.PaymentStatus != "confirmation_pending" ? r : r with { PaymentStatus = paymentStatus });

    public Task<RideRating?> Rate(string rideId, string passengerId, int score, string? comment, string ratingId, params OutboxDraft[] outbox)
    {
        lock (_gate)
        {
            if (!_items.TryGetValue(rideId, out var ride) || ride.Status != "completed") return Task.FromResult<RideRating?>(null);
            var rating = new RideRating(ratingId, rideId, passengerId, score, comment);
            if (!_ratings.TryAdd(rideId, rating)) return Task.FromResult<RideRating?>(null);
            Enqueue(outbox);
            return Task.FromResult<RideRating?>(rating);
        }
    }

    public Task<IReadOnlyList<Ride>> List(int limit)
    {
        lock (_gate) return Task.FromResult<IReadOnlyList<Ride>>(_items.Values
            .OrderByDescending(r => r.CreatedAt ?? DateTimeOffset.MinValue).ThenByDescending(r => r.RideId).Take(limit).ToArray());
    }

    public Task<Ride?> ActiveByDriver(string driverId)
    {
        lock (_gate) return Task.FromResult(_items.Values.FirstOrDefault(r =>
            r.DriverId == driverId && r.Status is "accepted" or "started"));
    }

    public Task<Ride?> ClaimComplete(string rideId)
    {
        lock (_gate)
        {
            if (!_items.TryGetValue(rideId, out var ride) || ride.Status != "started") return Task.FromResult<Ride?>(null);
            var now = _clock.GetUtcNow();
            var expired = ride.PaymentStatus == "authorizing" && _completeClaims.TryGetValue(rideId, out var at) && now - at >= ClaimTtl;
            if (ride.PaymentStatus != "not_started" && !expired) return Task.FromResult<Ride?>(null);
            var claimed = ride with { PaymentStatus = "authorizing", CompleteClaimToken = Guid.NewGuid().ToString("N") };
            _completeClaims[rideId] = now;
            _items[rideId] = claimed;
            return Task.FromResult<Ride?>(claimed);
        }
    }

    public Task<Ride?> TransitionClaimed(string rideId, string claimToken, Func<Ride, Ride> patch, params OutboxDraft[] outbox)
    {
        lock (_gate)
        {
            if (!_items.TryGetValue(rideId, out var ride) || ride.Status != "started" || ride.CompleteClaimToken != claimToken
                || !_completeClaims.TryGetValue(rideId, out var at) || _clock.GetUtcNow() - at >= ClaimTtl)
                return Task.FromResult<Ride?>(null);
            return Commit(ride, patch, outbox);
        }
    }

    public Task UnclaimComplete(string rideId, string claimToken)
    {
        lock (_gate)
        {
            if (_items.TryGetValue(rideId, out var ride) && ride.Status == "started"
                && ride.PaymentStatus == "authorizing" && ride.CompleteClaimToken == claimToken)
            {
                _items[rideId] = ride with { PaymentStatus = "not_started", CompleteClaimToken = null };
                _completeClaims.Remove(rideId);
            }
            return Task.CompletedTask;
        }
    }

    public Task<IReadOnlyList<OutboxDraft>> ClaimUnpublished(int limit)
    {
        lock (_gate)
        {
            var now = _clock.GetUtcNow();
            var pending = _outbox.Values.Where(p => !p.Published && (p.ClaimedAt is null || p.ClaimedAt < now - ClaimTtl))
                .Take(limit).ToArray();
            foreach (var p in pending) _outbox[p.Draft.MessageId] = p with { ClaimedAt = now };
            return Task.FromResult<IReadOnlyList<OutboxDraft>>(pending.Select(p => p.Draft).ToArray());
        }
    }

    public Task MarkPublished(string messageId)
    {
        lock (_gate)
        {
            if (_outbox.TryGetValue(messageId, out var row)) _outbox[messageId] = row with { Published = true };
            return Task.CompletedTask;
        }
    }

    void Enqueue(OutboxDraft[] drafts)
    {
        foreach (var draft in drafts) _outbox.TryAdd(draft.MessageId, new Publication(draft));
    }
}
