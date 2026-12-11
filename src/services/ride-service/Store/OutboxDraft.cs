namespace RefMSBench.RideService;

public sealed record OutboxDraft(
    string RoutingKey,
    string Payload,
    string Traceparent,
    string CorrelationId,
    string RunId,
    string MessageId,
    string? CommandId,
    string? EventId,
    string TraceId,
    string SpanId,
    string? ParentSpanId);
