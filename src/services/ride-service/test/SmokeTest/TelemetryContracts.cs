using System.Reflection;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Http;
using RefMSBench.RideService;
using TestTelemetry;

namespace RefMSBench.RideService.Smoke;

static class TelemetryContracts
{
    public static async Task Verify()
    {
        await using var capture = await Collector.Start(typeof(App));
        capture.CheckInvalidParents();
        await OutboxTelemetryContracts.Verify(capture);
        await CheckPassengerHeaders();
        await CheckFareCalls(capture);
        var store = DispatchProxy.Create<IRides, TracedRides>();
        ((TracedRides)store).Capture = capture;
        await store.Insert(new("telemetry-ride","passenger","fare","method",0,0,0,0,"accepted","not_started","driver","reservation"));
        var query = new RideQueries(store, new AllowingDownstream(), new RideAccess());
        await CheckMissingCoordinates(query, capture);
        await query.Get("telemetry-ride", Request('4',"GET"));
        await new RideLifecycle(store,new AllowingDownstream(),new RideAccess()).Start("telemetry-ride", Request('5',"PATCH", "{\"startedAt\":\"2026-01-06T00:00:00Z\"}"));
        await store.Insert(new("telemetry-match","passenger","fare","method",0,0,0,0,"requested","not_started",null,null));
        await new MatchResultConsumer(store).Handle(JsonSerializer.SerializeToElement(new { rideId="telemetry-match",status="matched",driverId="driver",reservationId="reservation" }), Parent('6'),"corr-telemetry-match","run-test");
        await capture.Flush();
        foreach (var (key, name) in new[] { ('a', "HTTP GET"), ('b', "HTTP POST") })
        {
            var malformed = capture.Span(new string(key,32), name);
            if (malformed.GetProperty("status").GetProperty("code").GetInt32() != 2
                || Collector.Attribute(malformed, "http.status_code") != "200"
                || string.IsNullOrEmpty(Collector.Attribute(malformed, "error.type"))) throw new Exception("malformed downstream body lost its error status");
        }
        foreach (var (key,name) in new[] { ('4',"HTTP GET /rides/{id}"), ('5',"HTTP PATCH /rides/{id}/start"), ('6',"RabbitMQ consume match.result") })
        {
            var trace = new string(key,32);
            var parent = capture.Span(trace,name);
            var children = capture.Spans.Where(s => s.GetProperty("traceId").GetString()==trace && s.GetProperty("name").GetString()=="Postgres test ride").ToArray();
            if (children.Length==0 || children.Any(s => s.GetProperty("parentSpanId").GetString()!=parent.GetProperty("spanId").GetString())) throw new Exception("ride datastore span lost request/consumer parent");
        }
        Console.WriteLine("OK: ride query, lifecycle and AMQP datastore parenting");
    }
    static async Task CheckMissingCoordinates(RideQueries query, Collector capture)
    {
        foreach (var (key, field) in new[] { ('7', "pickup"), ('8', "destination") })
        {
            var body = JsonSerializer.Deserialize<Dictionary<string, JsonElement>>(
                JsonSerializer.Serialize(RideApi.RideBody("psg_1")))!;
            if (!body.Remove(field)) throw new Exception($"test body did not have {field}");
            var response = await query.Create(Request(key, "POST", JsonSerializer.Serialize(body)));
            if (response is not IStatusCodeHttpResult { StatusCode: 400 })
                throw new Exception($"expected HTTP 400 without {field}");
            await capture.Drain();
            var span = capture.Span(new string(key, 32), "HTTP POST /rides");
            var statuses = span.GetProperty("attributes").EnumerateArray()
                .Where(a => a.GetProperty("key").GetString() is "http.status_code" or "http.response.status_code")
                .Select(a => a.GetProperty("value").GetProperty("stringValue").GetString()).ToArray();
            if (statuses.Length == 0 || statuses.Any(code => code != "400"))
                throw new Exception($"missing or incorrect HTTP 400 status on the ride span without {field}");
            if (span.GetProperty("parentSpanId").GetString() != new string('b', 16))
                throw new Exception($"validation span lost the caller without {field}");
        }
        Console.WriteLine("OK: both incomplete ride requests return and export HTTP 400");
    }

    static async Task CheckFareCalls(Collector capture)
    {
        var builder = WebApplication.CreateBuilder();
        builder.Logging.ClearProviders();
        builder.WebHost.ConfigureKestrel(o => o.Listen(System.Net.IPAddress.Loopback, 0, l =>
            l.Protocols = Microsoft.AspNetCore.Server.Kestrel.Core.HttpProtocols.Http2));
        await using var endpoint = builder.Build();
        // Minimal gRPC wire responses for the real generated .NET client.
        endpoint.MapPost("/refmsbench.fare.v1.FareService/{method}", async (HttpContext ctx, string method) =>
        {
            await ctx.Request.Body.CopyToAsync(Stream.Null);
            ctx.Response.ContentType = "application/grpc";
            if (ctx.Request.Headers["correlation-id"].ToString() == "missing")
            {
                ctx.Response.Headers["grpc-status"] = "5";
                return;
            }
            ctx.Response.DeclareTrailer("grpc-status");
            // Field 4 (valid=true) or field 2 (amount_cents=100).
            var frame = method == "ResolveFareEstimate" ? new byte[] { 0,0,0,0,2,32,1 } : new byte[] { 0,0,0,0,2,16,100 };
            await ctx.Response.Body.WriteAsync(frame);
            ctx.Response.AppendTrailer("grpc-status", "0");
        });
        await endpoint.StartAsync();
        const string key = "FARE_SERVICE_GRPC_ADDRESS";
        var previous = Environment.GetEnvironmentVariable(key);
        Environment.SetEnvironmentVariable(key, new Uri(endpoint.Urls.Single()).Authority);
        try
        {
            var client = new RideDownstream();
            var ride = new Ride("test-ride","psg","fare","pm",50.4,30.5,50.5,30.6,"started","not_started","d","r");
            foreach (var (method, id, missing) in new[] {
                ("ResolveFareEstimate", "12", false), ("ResolveFareEstimate", "13", true),
                ("CalculateFinalFare", "14", false), ("CalculateFinalFare", "15", true) })
            {
                var trace = string.Concat(Enumerable.Repeat(id, 16));
                var spanId = new string('c', 16);
                var parent = new string('b', 16);
                var corr = missing ? "missing" : "valid";
                if (method == "ResolveFareEstimate")
                {
                    if (await client.FareValid("fare", "psg", trace, spanId, parent, corr) == missing)
                        throw new Exception("unexpected estimate decision");
                }
                else
                {
                    try
                    {
                        var cost = await client.FinalFare(ride, DateTimeOffset.UtcNow, 1000, trace, spanId, parent, corr);
                        if (missing || cost?.amountCents != 100) throw new Exception("unexpected final fare");
                    }
                    catch (FareNotFoundException) when (missing) { }
                }
                await capture.Drain();
                var span = capture.Span(trace, "gRPC refmsbench.fare.v1.FareService/" + method);
                var statuses = span.GetProperty("attributes").EnumerateArray()
                    .Where(a => a.GetProperty("key").GetString() is "grpc.status_code" or "rpc.response.status_code")
                    .Select(a => a.GetProperty("value").GetProperty("stringValue").GetString()).ToArray();
                if (statuses.Length == 0 || statuses.Any(s => missing ? s is not ("5" or "NOT_FOUND") : s is not ("0" or "OK")))
                    throw new Exception($"incorrect gRPC status on {method}");
            }
            Console.WriteLine("OK: estimate and final fare client spans preserve gRPC success and NotFound");
        }
        finally
        {
            Environment.SetEnvironmentVariable(key, previous);
            await endpoint.StopAsync();
        }
    }

    static async Task CheckPassengerHeaders()
    {
        var builder = WebApplication.CreateBuilder();
        builder.Logging.ClearProviders();
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        await using var passenger = builder.Build();
        string? traceparent = null, correlation = null, run = null;
        passenger.MapGet("/passengers/passenger/ride-context", (HttpRequest request) => {
            traceparent = request.Headers["traceparent"];
            correlation = request.Headers["X-Correlation-Id"];
            run = request.Headers["X-RefMSBench-Run-Id"];
            return Results.Json(new { allowedToRequestRide = true });
        });
        passenger.MapGet("/passengers/malformed/ride-context", () => Results.Text("not-json"));
        passenger.MapPost("/payments/authorize-final", () => Results.Text("not-json"));
        await passenger.StartAsync();
        var previous = Environment.GetEnvironmentVariable("PASSENGER_SERVICE_URL");
        var previousPayment = Environment.GetEnvironmentVariable("PAYMENT_SERVICE_URL");
        Environment.SetEnvironmentVariable("PASSENGER_SERVICE_URL", passenger.Urls.Single());
        Environment.SetEnvironmentVariable("PAYMENT_SERVICE_URL", passenger.Urls.Single());
        try
        {
            var downstream = new PassengerProbeDownstream();
            var result = await new CreateRide(new MemoryRides(), downstream).Execute(
                new("passenger","fare","method",50.4,30.5,50.45,30.55),
                new((new string('9',32),new string('c',16),null,DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()),"corr-passenger-propagation","run-passenger-propagation"));
            if (result.Ride is null || correlation != "corr-passenger-propagation" || run != "run-passenger-propagation"
                || traceparent is null || !traceparent.StartsWith($"00-{new string('9',32)}-"))
                throw new Exception("ride passenger request lost correlation/run/trace headers");
            try
            {
                await downstream.PassengerAllowed("malformed", new string('a',32), new string('d',16), null, "corr-malformed", "run-malformed");
                throw new Exception("malformed passenger response accepted");
            }
            catch (DownstreamUnavailableException) { }
            try
            {
                await downstream.AuthorizeFinal(result.Ride, 100, "USD", new string('b',32), new string('e',16), null, "corr-malformed", "run-malformed");
                throw new Exception("malformed payment response accepted");
            }
            catch (DownstreamUnavailableException) { }
        }
        finally
        {
            Environment.SetEnvironmentVariable("PASSENGER_SERVICE_URL", previous);
            Environment.SetEnvironmentVariable("PAYMENT_SERVICE_URL", previousPayment);
            await passenger.StopAsync();
        }
    }
    sealed class PassengerProbeDownstream : RideDownstream
    {
        public override Task<bool> FareValid(string fareEstimateId, string passengerId, string traceId, string spanId, string? parent,
            string? corr = null, string? runId = null, CancellationToken cancellationToken = default) => Task.FromResult(true);
    }
    static string Parent(char key) => $"00-{new string(key,32)}-{new string('b',16)}-01";
    static HttpRequest Request(char key,string method,string? body=null)
    {
        var context=new DefaultHttpContext(); context.Request.Method=method;
        context.Request.Headers["traceparent"]=Parent(key);
        if(body is not null) { var bytes=Encoding.UTF8.GetBytes(body);context.Request.Body=new MemoryStream(bytes);context.Request.ContentLength=bytes.Length;context.Request.ContentType="application/json"; }
        return context.Request;
    }
}

public class TracedRides : DispatchProxy
{
    internal Collector Capture = null!;
    readonly MemoryRides inner = new();
    protected override object? Invoke(MethodInfo? target, object?[]? args)
    {
        var result=target!.Invoke(inner,args);
        if(target.ReturnType.IsGenericType && target.ReturnType.GetGenericTypeDefinition()==typeof(Task<>))
            return GetType().GetMethod(nameof(Wrap))!.MakeGenericMethod(target.ReturnType.GetGenericArguments()).Invoke(this,[result]);
        return result;
    }
    public Task<T> Wrap<T>(Task<T> task) => Capture.Store("Postgres test ride",()=>task);
}
