using System.Text.Json;

namespace RefMSBench.RideService;

public static class RideMessages
{
    public static OutboxDraft LifecycleDraft(Ride ride, string eventType, string eventId, (string traceId, string spanId, string? parent, long startMs) ids, string corr, string runId)
    {
        var child = Ids.SpanId();
        return new OutboxDraft(
            "ride.lifecycle",
            JsonSerializer.Serialize(new
            {
                eventId,
                rideId = ride.RideId,
                passengerId = ride.PassengerId,
                driverId = ride.DriverId,
                reservationId = ride.ReservationId,
                eventType
            }),
            Otel.Traceparent(ids.traceId, child),
            corr,
            runId,
            eventId,
            null,
            eventId,
            ids.traceId,
            child,
            ids.spanId);
    }

    public static OutboxDraft MatchDraft(object body, string commandId, string traceId, string parentSpanId, string corr, string runId)
    {
        var child = Ids.SpanId();
        return new OutboxDraft(
            "match.request.command",
            JsonSerializer.Serialize(body),
            Otel.Traceparent(traceId, child),
            corr,
            runId,
            Ids.MessageId(),
            commandId,
            null,
            traceId,
            child,
            parentSpanId);
    }

    public static OutboxDraft PaymentConfirmDraft(object body, string commandId, string traceId, string parentSpanId, string corr, string runId)
    {
        var child = Ids.SpanId();
        return new OutboxDraft(
            "payment.confirm.command",
            JsonSerializer.Serialize(body),
            Otel.Traceparent(traceId, child),
            corr,
            runId,
            Ids.MessageId(),
            commandId,
            null,
            traceId,
            child,
            parentSpanId);
    }

}
