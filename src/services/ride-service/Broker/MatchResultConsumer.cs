using System.Text.Json;

namespace RefMSBench.RideService;

public sealed class MatchResultConsumer
{
    readonly IRides _rides;

    public MatchResultConsumer(IRides rides) => _rides = rides;

    public async Task Handle(JsonElement json, string tp, string corr, string runId)
    {
        var ids = Otel.FromTraceparent(tp);
        using var scope = Otel.Push(ids.traceId, ids.spanId, corr);
        var rideId = json.TryGetProperty("rideId", out var rid) ? rid.GetString() : null;
        var status = json.TryGetProperty("status", out var st) ? st.GetString() : null;
        if (rideId is null || status is null || status is not ("matched" or "no_match"))
            throw new InvalidOperationException("match result missing rideId or status");
        var driverId = json.TryGetProperty("driverId", out var d) && d.ValueKind == JsonValueKind.String ? d.GetString() : null;
        var reservationId = json.TryGetProperty("reservationId", out var rv) && rv.ValueKind == JsonValueKind.String ? rv.GetString() : null;
        if (status == "matched" && (string.IsNullOrEmpty(driverId) || string.IsNullOrEmpty(reservationId)))
            throw new InvalidOperationException("matched result missing driverId or reservationId");
        var next = status == "matched" ? "accepted" : "matching_failed";
        OutboxDraft[] drafts = [];
        // Correlation is the deterministic event sequence. A shared fallback
        // would silently collapse unrelated rides into one outbox message.
        if (string.IsNullOrWhiteSpace(corr) || corr == RideHttp.LocalCorrelationId)
            throw new InvalidOperationException("match result missing a unique correlation_id");
        if (next == "accepted")
        {
            var current = await _rides.ById(rideId);
            if (current is not null)
            {
                drafts =
                [
                    RideMessages.LifecycleDraft(
                        current with { Status = "accepted", DriverId = driverId, ReservationId = reservationId },
                        "ride.accepted",
                        Ids.AcceptedEvent(corr),
                        ids,
                        corr,
                        runId)
                ];
            }
        }
        var applied = await _rides.ApplyMatch(rideId, next, driverId, reservationId, drafts);
        if (applied is null)
        {
            var existing = await _rides.ById(rideId);
            if (existing is null || existing.Status == "requested")
                throw new InvalidOperationException("match result not applied");
            if (status == "matched" && !string.IsNullOrEmpty(driverId)
                && (existing.Status == "cancelled" || existing.Status == "matching_failed"))
            {
                if (existing.DriverId != driverId || existing.ReservationId != reservationId)
                {
                    var patched = existing with { DriverId = driverId, ReservationId = reservationId };
                    var recorded = await _rides.Transition(
                        rideId,
                        ["cancelled", "matching_failed"],
                        r => r with { DriverId = driverId, ReservationId = reservationId },
                        RideMessages.LifecycleDraft(
                            patched,
                            "ride.cancelled",
                            Ids.LifecycleEvent("ride-cancelled-late-match", corr),
                            ids,
                            corr,
                            runId));
                    if (recorded is null)
                        throw new InvalidOperationException("late match release not recorded");
                }
            }
        }
        Otel.Emit("RabbitMQ consume match.result", Otel.KindConsumer, ids.traceId, ids.spanId, ids.parent, new() { ["messaging.destination"] = "match.result" }, ids.startMs);
    }
}
