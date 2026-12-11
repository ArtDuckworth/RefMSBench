using System.Text.Json;
using TraceIds = (string traceId, string spanId, string? parent, long startMs);

namespace RefMSBench.FareService;

public sealed class FareHttp
{
    const string LocalCorrelationId = "corr-local";
    const double KyivMinLatitude = 50.213;
    const double KyivMaxLatitude = 50.591;
    const double KyivMinLongitude = 30.236;
    const double KyivMaxLongitude = 30.826;

    readonly IFares _fares;
    readonly Broker _broker;

    public FareHttp(IFares fares, Broker broker)
    {
        _fares = fares;
        _broker = broker;
    }

    public void Map(WebApplication app)
    {
        app.MapPost("/fare-estimates", Create);
        app.MapGet("/fare-estimates/{id}", Get);
    }

    public Task<IResult> Create(HttpRequest req) =>
        Trace(req, "/fare-estimates", "fare.estimate", context => CreateCore(req, context));

    async Task<IResult> CreateCore(HttpRequest req, RequestContext context)
    {
        var ids = context.Trace;
        var corr = context.CorrelationId;
        var runId = context.RunId;
        JsonElement body;
        try { body = await req.ReadFromJsonAsync<JsonElement>(); }
        catch { return Error(StatusCodes.Status400BadRequest, "validation_failed", "invalid json", corr); }

        var passengerId = Str(body, "passengerId");
        if (string.IsNullOrWhiteSpace(passengerId) || !TryCoord(body, "pickup", out var plat, out var plng) || !TryCoord(body, "destination", out var dlat, out var dlng))
        {
            return Error(StatusCodes.Status400BadRequest, "validation_failed", "passengerId, pickup, and destination are required", corr);
        }

        var discount = await Promo.LookupBps(passengerId, ids.traceId, ids.spanId, corr, runId);
        var quote = Quotes.Create(Quotes.NewId(corr), passengerId, plat, plng, dlat, dlng, discount, FareClock.Now());
        var inserted = await _fares.Insert(quote);
        var fare = inserted ? quote : await _fares.ById(quote.FareEstimateId) ?? quote;
        var child = Guid.NewGuid().ToString("N")[..Otel.SpanIdHexLength];
        var pubStart = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        if (!_broker.PublishFareEstimated(fare, Otel.Traceparent(ids.traceId, child), corr, runId))
        {
            Metrics.Estimate("unavailable");
            return Error(StatusCodes.Status503ServiceUnavailable, "unavailable", "fare estimate event was not confirmed", corr);
        }
        Metrics.Estimate(inserted ? "created" : "replay");
        Otel.Emit("RabbitMQ publish fare.estimated", Otel.KindProducer, ids.traceId, child, ids.spanId, new() { ["messaging.destination"] = "fare.estimated" }, pubStart);
        return Results.Json(ToJson(fare), statusCode: StatusCodes.Status201Created);
    }

    public Task<IResult> Get(string id, HttpRequest req) =>
        Trace(req, "/fare-estimates/{id}", "fare.get", async context =>
        {
            var fare = await _fares.ById(id);
            return fare is null ? Error(404, "not_found", "fare estimate not found", context.CorrelationId)
                : Results.Json(ToJson(fare));
        });

    static async Task<IResult> Trace(HttpRequest req, string route, string operation, Func<RequestContext, Task<IResult>> action)
    {
        var ids = Otel.FromRequest(req);
        var corr = CorrelationId(req);
        var runId = req.Headers["X-RefMSBench-Run-Id"].FirstOrDefault()
            ?? Environment.GetEnvironmentVariable("RUN_ID") ?? "";
        using var scope = Otel.Push(ids.traceId, ids.spanId, corr);
        var status = 500;
        try
        {
            var result = await action(new(ids, corr, runId));
            status = (result as IStatusCodeHttpResult)?.StatusCode ?? 200;
            return result;
        }
        finally
        {
            Otel.Emit($"HTTP {req.Method} {route}", Otel.KindServer, ids.traceId, ids.spanId, ids.parent,
                new() { ["http.status_code"] = status.ToString() }, ids.startMs);
            Otel.Log(status >= 500 ? "error" : "info", $"{req.Method} {route} {status}",
                ids.traceId, ids.spanId, corr, operation, status >= 500 ? "http" : null);
        }
    }

    readonly record struct RequestContext(TraceIds Trace, string CorrelationId, string RunId);

    static object ToJson(FareEstimate fare) => new
    {
        fareEstimateId = fare.FareEstimateId,
        passengerId = fare.PassengerId,
        amountCents = fare.AmountCents,
        currency = fare.Currency,
        estimatedEtaSeconds = fare.EstimatedEtaSeconds,
        expiresAt = fare.ExpiresAt.ToString("o")
    };

    static string CorrelationId(HttpRequest req) =>
        req.Headers["X-Correlation-Id"].FirstOrDefault() ?? LocalCorrelationId;

    static string? Str(JsonElement body, string name) =>
        body.ValueKind == JsonValueKind.Object && body.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;

    static bool TryCoord(JsonElement body, string name, out double lat, out double lng)
    {
        lat = lng = 0;
        if (body.ValueKind != JsonValueKind.Object || !body.TryGetProperty(name, out var c) || c.ValueKind != JsonValueKind.Object) return false;
        if (!c.TryGetProperty("latitude", out var la) || !c.TryGetProperty("longitude", out var lo)) return false;
        if (la.ValueKind != JsonValueKind.Number || lo.ValueKind != JsonValueKind.Number) return false;
        if (!la.TryGetDouble(out lat) || !lo.TryGetDouble(out lng)) return false;
        return lat is >= KyivMinLatitude and <= KyivMaxLatitude && lng is >= KyivMinLongitude and <= KyivMaxLongitude;
    }

    static IResult Error(int status, string code, string message, string corr) =>
        Results.Json(new { error = new { code, message, correlationId = corr } }, statusCode: status);
}
