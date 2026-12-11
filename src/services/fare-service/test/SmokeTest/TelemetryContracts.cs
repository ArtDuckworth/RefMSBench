using System.Text.Json;
using Grpc.Core;
using Microsoft.AspNetCore.Http;
using RefMSBench.Fare.V1;
using RefMSBench.FareService;
using TestTelemetry;

namespace RefMSBench.FareService.Smoke;

static class TelemetryContracts
{
    public static async Task Verify()
    {
        await using var capture = await Collector.Start(typeof(App));
        capture.CheckInvalidParents();
        var promoParent = await CheckPromoHeaders();
        var store = new TracedFares(capture);
        var context = new DefaultHttpContext();
        var httpTrace = new string('1',32);
        context.Request.Method = "GET";
        context.Request.Headers["traceparent"] = Parent(httpTrace);
        await new FareHttp(store, new Broker(null)).Get("missing", context.Request);
        var grpc = new FareGrpc(store);
        foreach (var (trace, final) in new[] { (new string('2',32), false), (new string('3',32), true) })
        {
            try
            {
                if (final) await grpc.CalculateFinalFare(new() { FareEstimateId = "exists", DistanceMeters = long.MaxValue }, new CallContext(trace));
                else await grpc.ResolveFareEstimate(new() { FareEstimateId = "missing", PassengerId = "passenger" }, new CallContext(trace));
                throw new Exception("expected gRPC rejection");
            }
            catch (RpcException ex) when (ex.StatusCode == (final ? StatusCode.InvalidArgument : StatusCode.NotFound)) { }
        }
        await capture.Flush();
        Check(capture, httpTrace, "HTTP GET /fare-estimates/{id}", "http.status_code", "404", 0);
        Check(capture, new string('2',32), "gRPC refmsbench.fare.v1.FareService/ResolveFareEstimate", "grpc.status_code", "5", 2);
        Check(capture, new string('3',32), "gRPC refmsbench.fare.v1.FareService/CalculateFinalFare", "grpc.status_code", "3", 2);
        var promoSpan = capture.Span(new string('8',32), "HTTP GET");
        var malformed = capture.Span(new string('7',32), "HTTP GET");
        if (malformed.GetProperty("status").GetProperty("code").GetInt32() != 2
            || Collector.Attribute(malformed, "http.status_code") != "200"
            || string.IsNullOrEmpty(Collector.Attribute(malformed, "error.type"))) throw new Exception("malformed promo body lost its error status");
        var promoRequest = capture.Span(new string('8',32), "HTTP POST /fare-estimates");
        if (promoParent != $"00-{new string('8',32)}-{promoSpan.GetProperty("spanId").GetString()}-01"
            || promoSpan.GetProperty("parentSpanId").GetString() != promoRequest.GetProperty("spanId").GetString())
            throw new Exception("promo HTTP trace header or parent incorrect");
        Console.WriteLine("OK: fare HTTP/gRPC status, traceparent validation and datastore parenting");
    }
    static async Task<string> CheckPromoHeaders()
    {
        var builder = WebApplication.CreateBuilder();
        builder.Logging.ClearProviders();
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        await using var promo = builder.Build();
        string? traceparent = null, correlation = null, run = null;
        promo.MapGet("/promos/passenger", (HttpRequest request) => {
            traceparent = request.Headers["traceparent"];
            correlation = request.Headers["X-Correlation-Id"];
            run = request.Headers["X-RefMSBench-Run-Id"];
            return Results.Json(new { discountBps = 500 });
        });
        promo.MapGet("/promos/malformed", () => Results.Text("not-json"));
        await promo.StartAsync();
        var previous = Environment.GetEnvironmentVariable("PROMO_SERVICE_URL");
        Environment.SetEnvironmentVariable("PROMO_SERVICE_URL", promo.Urls.Single());
        try
        {
            if (await Promo.LookupBps("malformed", new string('7',32), new string('b',16), "corr-malformed", "run-malformed") != 0)
                throw new Exception("malformed promo response should fall back to no discount");
            var context = new DefaultHttpContext();
            context.Request.Method = "POST";
            context.Request.Headers["traceparent"] = Parent(new string('8',32));
            context.Request.Headers["X-Correlation-Id"] = "corr-promo-propagation";
            context.Request.Headers["X-RefMSBench-Run-Id"] = "run-promo-propagation";
            var body = System.Text.Encoding.UTF8.GetBytes("{\"passengerId\":\"passenger\",\"pickup\":{\"latitude\":50.4,\"longitude\":30.5},\"destination\":{\"latitude\":50.45,\"longitude\":30.55}}");
            context.Request.Body = new MemoryStream(body);
            context.Request.ContentLength = body.Length;
            context.Request.ContentType = "application/json";
            await new FareHttp(new MemoryFares(), new Broker(null)).Create(context.Request);
            if (correlation != "corr-promo-propagation" || run != "run-promo-propagation" || traceparent is null)
                throw new Exception("fare promo request lost correlation/run/trace headers");
            return traceparent;
        }
        finally
        {
            Environment.SetEnvironmentVariable("PROMO_SERVICE_URL", previous);
            await promo.StopAsync();
        }
    }
    static void Check(Collector capture, string trace, string name, string attribute, string value, int status)
    {
        var parent = capture.Span(trace, name);
        var child = capture.Span(trace, "Postgres select fare");
        if (Collector.Attribute(parent, attribute) != value || parent.GetProperty("status").GetProperty("code").GetInt32() != status
            || child.GetProperty("parentSpanId").GetString() != parent.GetProperty("spanId").GetString()) throw new Exception("fare telemetry status or parent incorrect");
    }
    static string Parent(string trace) => $"00-{trace}-{new string('b',16)}-01";
    sealed class TracedFares(Collector capture) : IFares
    {
        public Task<FareEstimate?> ById(string id) => capture.Store("Postgres select fare", () => Task.FromResult(id == "exists"
            ? new FareEstimate(id,"passenger",0,0,0,0,250,"USD",60,DateTimeOffset.UtcNow,DateTimeOffset.UtcNow.AddMinutes(5)) : null));
        public Task<bool> Insert(FareEstimate fare) => Task.FromResult(true);
        public Task Delete(string id) => Task.CompletedTask;
    }
    sealed class CallContext(string trace) : ServerCallContext
    {
        protected override string MethodCore => "test";
        protected override string HostCore => "localhost";
        protected override string PeerCore => "test";
        protected override DateTime DeadlineCore => DateTime.UtcNow.AddMinutes(1);
        protected override Metadata RequestHeadersCore => new() { { "traceparent", Parent(trace) }, { "correlation-id", "telemetry-test" } };
        protected override CancellationToken CancellationTokenCore => default;
        protected override Metadata ResponseTrailersCore { get; } = new();
        protected override Status StatusCore { get; set; }
        protected override WriteOptions? WriteOptionsCore { get; set; }
        protected override AuthContext AuthContextCore => new("", new());
        protected override Task WriteResponseHeadersAsyncCore(Metadata headers) => Task.CompletedTask;
        protected override ContextPropagationToken CreatePropagationTokenCore(ContextPropagationOptions? options) => throw new NotSupportedException();
    }
}
