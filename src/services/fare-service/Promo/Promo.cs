using System.Net;
using System.Text.Json;

namespace RefMSBench.FareService;

public static class Promo
{
    const string CanonicalServiceName = "promo-service";
    const int BasisPointsPerUnit = 10000;
    static readonly HttpClient Client = new() { Timeout = TimeSpan.FromSeconds(2) };

    public static async Task<int> LookupBps(string passengerId, string traceId, string parentSpanId, string correlationId, string runId)
    {
        var baseUrl = Environment.GetEnvironmentVariable("PROMO_SERVICE_URL");
        if (string.IsNullOrEmpty(baseUrl)) return 0;
        var child = Guid.NewGuid().ToString("N")[..Otel.SpanIdHexLength];
        var startMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var path = $"/promos/{Uri.EscapeDataString(passengerId)}";
        var attributes = new Dictionary<string, string> { ["server.address"] = CanonicalServiceName, ["url.path"] = path };
        try
        {
            using var req = new HttpRequestMessage(HttpMethod.Get, baseUrl.TrimEnd('/') + path);
            req.Headers.TryAddWithoutValidation("traceparent", Otel.Traceparent(traceId, child));
            req.Headers.TryAddWithoutValidation("X-Correlation-Id", correlationId);
            req.Headers.TryAddWithoutValidation("X-RefMSBench-Run-Id", runId);
            using var res = await Client.SendAsync(req);
            attributes["http.status_code"] = ((int)res.StatusCode).ToString();
            if (res.StatusCode != HttpStatusCode.OK) return 0;
            using var doc = JsonDocument.Parse(await res.Content.ReadAsStreamAsync());
            if (doc.RootElement.TryGetProperty("discountBps", out var bps) && bps.TryGetInt32(out var value))
                return Math.Clamp(value, 0, BasisPointsPerUnit);
            return 0;
        }
        catch (Exception ex)
        {
            attributes["error.type"] = ex.GetType().Name;
            return 0;
        }
        finally { Otel.Emit("HTTP GET", Otel.KindClient, traceId, child, parentSpanId, attributes, startMs); }
    }

    public static int Apply(int amountCents, int discountBps)
    {
        if (discountBps <= 0) return amountCents;
        var boundedDiscount = Math.Clamp(discountBps, 0, BasisPointsPerUnit);
        return (int)Math.Round((long)amountCents * (BasisPointsPerUnit - boundedDiscount) / (double)BasisPointsPerUnit);
    }
}
