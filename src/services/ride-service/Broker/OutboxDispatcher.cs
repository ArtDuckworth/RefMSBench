namespace RefMSBench.RideService;

public sealed class OutboxDispatcher
{
    const int ClaimLimit = 1;
    static readonly TimeSpan PollInterval = TimeSpan.FromMilliseconds(50);

    readonly IRides _rides;
    readonly Broker _broker;

    public OutboxDispatcher(IRides rides, Broker broker)
    {
        _rides = rides;
        _broker = broker;
    }

    public void Start(CancellationToken stopping) => _ = Run(stopping);

    async Task Run(CancellationToken stopping)
    {
        using var timer = new PeriodicTimer(PollInterval);
        try
        {
            while (await timer.WaitForNextTickAsync(stopping))
            {
                try
                {
                    foreach (var row in await _rides.ClaimUnpublished(ClaimLimit))
                    {
                        using var scope = Otel.Push(row.TraceId, row.SpanId, row.CorrelationId);
                        var startMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                        if (!_broker.PublishDraft(row)) continue;
                        await _rides.MarkPublished(row.MessageId);
                        Otel.Emit(
                            $"RabbitMQ publish {row.RoutingKey}",
                            Otel.KindProducer,
                            row.TraceId,
                            row.SpanId,
                            row.ParentSpanId,
                            new() { ["messaging.destination"] = row.RoutingKey },
                            startMs);
                    }
                }
                catch (Exception ex)
                {
                    Console.Error.WriteLine($"outbox dispatch failed: {ex.Message}");
                    Metrics.OutboxError();
                }
            }
        }
        catch (OperationCanceledException)
        {
        }
    }
}
