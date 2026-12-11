using System.Net.Http.Json;
using System.Text.Json;
using Grpc.Core;
using Grpc.Net.Client;
using RefMSBench.Fare.V1;

namespace RefMSBench.RideService;

public class RideDownstream
{
    static readonly TimeSpan DownstreamHttpTimeout = TimeSpan.FromSeconds(5);
    static readonly HttpClient Http = new() { Timeout = DownstreamHttpTimeout };
    const string FallbackCurrency = "USD";
    const int HttpServerErrorMin = 500;

    static Metadata GrpcMeta(string traceId, string spanId, string? corr = null, string? runId = null)
    {
        var md = new Metadata { { "traceparent", Otel.Traceparent(traceId, spanId) } };
        if (!string.IsNullOrEmpty(corr)) md.Add("correlation-id", corr);
        if (!string.IsNullOrEmpty(runId)) md.Add("refmsbench-run-id", runId);
        return md;
    }

    static Dictionary<string, string> FareAttributes(string host, Exception? failure = null)
    {
        var code = failure switch
        {
            null => StatusCode.OK,
            RpcException rpc => rpc.StatusCode,
            OperationCanceledException => StatusCode.Cancelled,
            _ => StatusCode.Unknown
        };
        var result = new Dictionary<string, string>
        {
            ["server.address"] = host,
            ["grpc.status_code"] = ((int)code).ToString()
        };
        if (failure is not null)
            result["error.type"] = code == StatusCode.NotFound ? nameof(FareNotFoundException) : failure.GetType().Name;
        return result;
    }

    readonly FareService.FareServiceClient? _fares = FareClient();

    public virtual async Task<bool> PassengerAllowed(string passengerId, string traceId, string spanId, string? parent, string corr, string? runId = null, CancellationToken cancellationToken = default)
    {
        var startMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var baseUrl = Environment.GetEnvironmentVariable("PASSENGER_SERVICE_URL");
        if (string.IsNullOrEmpty(baseUrl))
            throw Unavailable("HTTP GET", traceId, spanId, parent, new() { ["server.address"] = "passenger-service", ["error.type"] = nameof(DownstreamUnavailableException) }, startMs);
        var attributes = new Dictionary<string, string> { ["server.address"] = new Uri(baseUrl).Host, ["url.path"] = $"/passengers/{passengerId}/ride-context" };
        try
        {
            using var req = new HttpRequestMessage(HttpMethod.Get, $"{baseUrl.TrimEnd('/')}/passengers/{Uri.EscapeDataString(passengerId)}/ride-context");
            req.Headers.TryAddWithoutValidation("X-Correlation-Id", corr);
            if (!string.IsNullOrEmpty(runId)) req.Headers.TryAddWithoutValidation("X-RefMSBench-Run-Id", runId);
            req.Headers.TryAddWithoutValidation("traceparent", Otel.Traceparent(traceId, spanId));
            using var res = await Http.SendAsync(req, cancellationToken);
            attributes["http.status_code"] = ((int)res.StatusCode).ToString();
            if ((int)res.StatusCode >= HttpServerErrorMin) throw new DownstreamUnavailableException();
            if (!res.IsSuccessStatusCode) return false;
            var json = JsonSerializer.Deserialize<JsonElement>(await res.Content.ReadAsStringAsync(cancellationToken));
            return json.TryGetProperty("allowedToRequestRide", out var a) && a.ValueKind == JsonValueKind.True;
        }
        catch (DownstreamUnavailableException)
        {
            throw;
        }
        catch (Exception ex)
        {
            attributes["error.type"] = ex.GetType().Name;
            throw new DownstreamUnavailableException();
        }
        finally { Otel.Emit("HTTP GET", Otel.KindClient, traceId, spanId, parent, attributes, startMs); }
    }

    public virtual async Task<bool> FareValid(string fareEstimateId, string passengerId, string traceId, string spanId, string? parent, string? corr = null, string? runId = null, CancellationToken cancellationToken = default)
    {
        var startMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var addr = Environment.GetEnvironmentVariable("FARE_SERVICE_GRPC_ADDRESS");
        if (_fares is null || string.IsNullOrEmpty(addr))
            throw Unavailable("gRPC refmsbench.fare.v1.FareService/ResolveFareEstimate", traceId, spanId, parent, new() { ["server.address"] = "fare-service", ["error.type"] = nameof(DownstreamUnavailableException) }, startMs);
        var host = addr.Split(':')[0];
        try
        {
            var res = await _fares.ResolveFareEstimateAsync(
                new ResolveFareEstimateRequest { FareEstimateId = fareEstimateId, PassengerId = passengerId },
                GrpcMeta(traceId, spanId, corr, runId), deadline: DateTime.UtcNow.AddSeconds(5), cancellationToken: cancellationToken);
            Otel.Emit("gRPC refmsbench.fare.v1.FareService/ResolveFareEstimate", Otel.KindClient, traceId, spanId, parent, FareAttributes(host), startMs);
            return res.Valid;
        }
        catch (RpcException ex) when (ex.StatusCode == StatusCode.NotFound)
        {
            Otel.Emit("gRPC refmsbench.fare.v1.FareService/ResolveFareEstimate", Otel.KindClient, traceId, spanId, parent, FareAttributes(host, ex), startMs);
            return false;
        }
        catch (DownstreamUnavailableException)
        {
            throw;
        }
        catch (Exception ex)
        {
            throw Unavailable("gRPC refmsbench.fare.v1.FareService/ResolveFareEstimate", traceId, spanId, parent, FareAttributes(host, ex), startMs);
        }
    }

    public virtual async Task<(int amountCents, string currency)?> FinalFare(Ride ride, DateTimeOffset completedAt, int distanceMeters, string traceId, string spanId, string? parent, string? corr = null, string? runId = null, CancellationToken cancellationToken = default)
    {
        var startMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var addr = Environment.GetEnvironmentVariable("FARE_SERVICE_GRPC_ADDRESS");
        if (_fares is null || string.IsNullOrEmpty(addr))
            throw Unavailable("gRPC refmsbench.fare.v1.FareService/CalculateFinalFare", traceId, spanId, parent, new() { ["server.address"] = "fare-service", ["error.type"] = nameof(DownstreamUnavailableException) }, startMs);
        var host = addr.Split(':')[0];
        var startedMs = ride.StartedAt?.ToUnixTimeMilliseconds() ?? completedAt.ToUnixTimeMilliseconds();
        try
        {
            var res = await _fares.CalculateFinalFareAsync(new CalculateFinalFareRequest
            {
                RideId = ride.RideId,
                FareEstimateId = ride.FareEstimateId,
                DistanceMeters = distanceMeters,
                StartedAtEpochMs = startedMs,
                CompletedAtEpochMs = completedAt.ToUnixTimeMilliseconds()
            }, GrpcMeta(traceId, spanId, corr, runId), deadline: DateTime.UtcNow.AddSeconds(5), cancellationToken: cancellationToken);
            Otel.Emit("gRPC refmsbench.fare.v1.FareService/CalculateFinalFare", Otel.KindClient, traceId, spanId, parent, FareAttributes(host), startMs);
            return ((int)res.AmountCents, string.IsNullOrEmpty(res.Currency) ? FallbackCurrency : res.Currency);
        }
        catch (RpcException ex) when (ex.StatusCode == StatusCode.NotFound)
        {
            Otel.Emit("gRPC refmsbench.fare.v1.FareService/CalculateFinalFare", Otel.KindClient, traceId, spanId, parent, FareAttributes(host, ex), startMs);
            throw new FareNotFoundException();
        }
        catch (DownstreamUnavailableException)
        {
            throw;
        }
        catch (Exception ex)
        {
            throw Unavailable("gRPC refmsbench.fare.v1.FareService/CalculateFinalFare", traceId, spanId, parent, FareAttributes(host, ex), startMs);
        }
    }

    public virtual async Task<(bool Authorized, string? AuthorizationId)> AuthorizeFinal(Ride ride, int amountCents, string currency, string traceId, string spanId, string? parent, string corr, string runId, CancellationToken cancellationToken = default)
    {
        var startMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var baseUrl = Environment.GetEnvironmentVariable("PAYMENT_SERVICE_URL");
        if (string.IsNullOrEmpty(baseUrl))
            throw Unavailable("HTTP POST", traceId, spanId, parent, new() { ["server.address"] = "payment-service", ["url.path"] = "/payments/authorize-final", ["error.type"] = nameof(DownstreamUnavailableException) }, startMs);
        var host = new Uri(baseUrl).Host;
        var attributes = new Dictionary<string, string> { ["server.address"] = host, ["url.path"] = "/payments/authorize-final" };
        try
        {
            using var req = new HttpRequestMessage(HttpMethod.Post, $"{baseUrl.TrimEnd('/')}/payments/authorize-final")
            {
                Content = JsonContent.Create(new
                {
                    rideId = ride.RideId,
                    passengerId = ride.PassengerId,
                    paymentMethodId = ride.PaymentMethodId,
                    amountCents,
                    currency
                })
            };
            req.Headers.TryAddWithoutValidation("X-Correlation-Id", corr);
            req.Headers.TryAddWithoutValidation("X-RefMSBench-Run-Id", runId);
            req.Headers.TryAddWithoutValidation("traceparent", Otel.Traceparent(traceId, spanId));
            using var res = await Http.SendAsync(req, cancellationToken);
            attributes["http.status_code"] = ((int)res.StatusCode).ToString();
            if ((int)res.StatusCode >= HttpServerErrorMin) throw new DownstreamUnavailableException();
            if (!res.IsSuccessStatusCode) return (false, null);
            var json = JsonSerializer.Deserialize<JsonElement>(await res.Content.ReadAsStringAsync(cancellationToken));
            var authId = json.TryGetProperty("authorizationId", out var a) ? a.GetString() : null;
            var status = json.TryGetProperty("status", out var st) ? st.GetString() : null;
            return (status == "authorized" && authId is not null, authId);
        }
        catch (DownstreamUnavailableException)
        {
            throw;
        }
        catch (Exception ex)
        {
            attributes["error.type"] = ex.GetType().Name;
            throw new DownstreamUnavailableException();
        }
        finally { Otel.Emit("HTTP POST", Otel.KindClient, traceId, spanId, parent, attributes, startMs); }
    }

    static DownstreamUnavailableException Unavailable(string name, string traceId, string spanId, string? parent, Dictionary<string, string> attrs, long startMs)
    {
        Otel.Emit(name, Otel.KindClient, traceId, spanId, parent, attrs, startMs);
        return new DownstreamUnavailableException();
    }

    static FareService.FareServiceClient? FareClient()
    {
        var addr = Environment.GetEnvironmentVariable("FARE_SERVICE_GRPC_ADDRESS");
        if (string.IsNullOrEmpty(addr)) return null;
        var target = addr.StartsWith("http") ? addr : $"http://{addr}";
        var ch = GrpcChannel.ForAddress(target);
        return new FareService.FareServiceClient(ch);
    }
}
