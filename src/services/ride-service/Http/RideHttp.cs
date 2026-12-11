using System.Text.Json;

namespace RefMSBench.RideService;

public static class RideHttp
{
    public const string LocalCorrelationId = "corr-local";
    public const int RideListLimit = 100;
    public const int RatingScoreMin = 1;
    public const int RatingScoreMax = 5;
    public const int MinDistanceMeters = 1;
    const double KyivMinLatitude = 50.213;
    const double KyivMaxLatitude = 50.591;
    const double KyivMinLongitude = 30.236;
    const double KyivMaxLongitude = 30.826;

    public static object ToJson(Ride r) => new
    {
        rideId = r.RideId,
        passengerId = r.PassengerId,
        fareEstimateId = r.FareEstimateId,
        paymentMethodId = r.PaymentMethodId,
        status = r.Status,
        paymentStatus = r.PaymentStatus,
        driverId = r.DriverId,
        reservationId = r.ReservationId,
        paymentAuthorizationId = r.PaymentAuthorizationId,
        createdAt = r.CreatedAt,
        startedAt = r.StartedAt
    };

    public static string Env(string name) =>
        Environment.GetEnvironmentVariable(name) ?? throw new InvalidOperationException($"missing required environment variable {name}");

    public static string CorrelationId(HttpRequest req) =>
        req.Headers["X-Correlation-Id"].FirstOrDefault() ?? LocalCorrelationId;

    public static string RunId(HttpRequest req) =>
        req.Headers["X-RefMSBench-Run-Id"].FirstOrDefault()
        ?? Environment.GetEnvironmentVariable("RUN_ID") ?? "";

    public static string? Str(JsonElement body, string name) =>
        body.ValueKind == JsonValueKind.Object && body.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;

    public static bool TryInt(JsonElement body, string name, out int n)
    {
        n = 0;
        if (body.ValueKind != JsonValueKind.Object || !body.TryGetProperty(name, out var v)) return false;
        if (v.ValueKind == JsonValueKind.Number) return v.TryGetInt32(out n);
        return v.ValueKind == JsonValueKind.String && int.TryParse(v.GetString(), out n);
    }

    public static bool TryTime(JsonElement body, string name, out DateTimeOffset t)
    {
        t = default;
        var s = Str(body, name);
        return s is not null && DateTimeOffset.TryParse(s, out t);
    }

    public static bool TryCoord(JsonElement body, string name, out double lat, out double lng)
    {
        lat = lng = 0;
        if (body.ValueKind != JsonValueKind.Object || !body.TryGetProperty(name, out var c) || c.ValueKind != JsonValueKind.Object) return false;
        if (!c.TryGetProperty("latitude", out var la) || !c.TryGetProperty("longitude", out var lo)) return false;
        if (la.ValueKind != JsonValueKind.Number || lo.ValueKind != JsonValueKind.Number) return false;
        if (!la.TryGetDouble(out lat) || !lo.TryGetDouble(out lng)) return false;
        return lat is >= KyivMinLatitude and <= KyivMaxLatitude && lng is >= KyivMinLongitude and <= KyivMaxLongitude;
    }

    public static Dictionary<string, string> HttpStatus(int status) => new() { ["http.status_code"] = status.ToString() };

    public static Dictionary<string, string> LifecycleAttrs(string corr, string action, int status) => new()
    {
        ["http.status_code"] = status.ToString(),
        ["refmsbench.correlation_id"] = corr,
        ["refmsbench.lifecycle.action"] = action
    };

    public static IResult Forbidden(string corr) =>
        Error(StatusCodes.Status403Forbidden, "forbidden", "not allowed to access this ride", corr);

    public static IResult Error(int status, string code, string message, string corr) =>
        Results.Json(new { error = new { code, message, correlationId = corr } }, statusCode: status);
}
