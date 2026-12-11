using System.Text.Json;

namespace RefMSBench.RideService;

public sealed class PaymentResultConsumer
{
    readonly IRides _rides;

    public PaymentResultConsumer(IRides rides) => _rides = rides;

    public async Task Handle(JsonElement json, string tp, string corr, string _)
    {
        var ids = Otel.FromTraceparent(tp);
        using var scope = Otel.Push(ids.traceId, ids.spanId, corr);
        var rideId = Str(json, "rideId");
        var status = Str(json, "status");
        if (string.IsNullOrWhiteSpace(rideId) || status is not ("confirmed" or "failed"))
            throw new InvalidOperationException("payment result requires rideId and confirmed or failed status");
        var applied = await _rides.ApplyPaymentResult(rideId, status);
        if (applied is null)
        {
            var existing = await _rides.ById(rideId);
            if (existing is null || existing.Status is "started" or "completed")
                throw new InvalidOperationException("payment result not applied");
        }
        Otel.Emit("RabbitMQ consume payment.result", Otel.KindConsumer, ids.traceId, ids.spanId, ids.parent, new() { ["messaging.destination"] = "payment.result" }, ids.startMs);
    }

    static string? Str(JsonElement body, string name) =>
        body.ValueKind == JsonValueKind.Object && body.TryGetProperty(name, out var value)
        && value.ValueKind == JsonValueKind.String ? value.GetString() : null;
}
