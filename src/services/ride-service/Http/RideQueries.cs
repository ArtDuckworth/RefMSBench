using System.Text.Json;

namespace RefMSBench.RideService;

public sealed class RideQueries
{
    readonly IRides _rides;
    readonly CreateRide _create;
    readonly RideAccess _access;

    public RideQueries(IRides rides, RideDownstream down, RideAccess access)
    {
        _rides = rides;
        _create = new CreateRide(rides, down);
        _access = access;
    }

    public void Map(WebApplication app)
    {
        app.MapPost("/rides", Create);
        app.MapGet("/rides", List);
        app.MapGet("/rides/{id}", Get);
    }

    public async Task<IResult> Create(HttpRequest req)
    {
        var corr = RideHttp.CorrelationId(req);
        var runId = RideHttp.RunId(req);
        var ids = Otel.FromRequest(req);
        using var _ = Otel.Push(ids.traceId, ids.spanId, corr);
        JsonElement body;
        try { body = await req.ReadFromJsonAsync<JsonElement>(); }
        catch { return RideHttp.Error(StatusCodes.Status400BadRequest, "validation_failed", "invalid json", corr); }

        var passengerId = RideHttp.Str(body, "passengerId");
        var fareEstimateId = RideHttp.Str(body, "fareEstimateId");
        var paymentMethodId = RideHttp.Str(body, "paymentMethodId");
        if (string.IsNullOrWhiteSpace(passengerId) || string.IsNullOrWhiteSpace(fareEstimateId) || string.IsNullOrWhiteSpace(paymentMethodId)
            || !RideHttp.TryCoord(body, "pickup", out var plat, out var plng)
            || !RideHttp.TryCoord(body, "destination", out var dlat, out var dlng))
        {
            Metrics.RideCreated("validation");
            Otel.Emit("HTTP POST /rides", Otel.KindServer, ids.traceId, ids.spanId, ids.parent, RideHttp.HttpStatus(StatusCodes.Status400BadRequest), ids.startMs);
            return RideHttp.Error(StatusCodes.Status400BadRequest, "validation_failed", "passengerId, fareEstimateId, paymentMethodId, pickup, destination required", corr);
        }

        if (!_access.CanCreateAsPassenger(passengerId, _access.From(req)))
        {
            Metrics.RideCreated("forbidden");
            Otel.Emit("HTTP POST /rides", Otel.KindServer, ids.traceId, ids.spanId, ids.parent, RideHttp.HttpStatus(StatusCodes.Status403Forbidden), ids.startMs);
            return RideHttp.Forbidden(corr);
        }

        var result = await _create.Execute(
            new(passengerId, fareEstimateId, paymentMethodId, plat, plng, dlat, dlng),
            new(ids, corr, runId));
        var (status, metric, code, message) = result.Failure switch
        {
            CreationFailure.PassengerForbidden => (403, "forbidden", "forbidden", "passenger not allowed to request a ride"),
            CreationFailure.PassengerUnavailable => (503, "unavailable", "unavailable", "passenger-service unavailable"),
            CreationFailure.InvalidFare => (400, "validation", "validation_failed", "fare estimate is not valid"),
            CreationFailure.FareUnavailable => (503, "unavailable", "unavailable", "fare-service unavailable"),
            CreationFailure.Conflict => (409, "conflict", "conflict", "ride already exists"),
            _ => (201, "created", "", "")
        };
        Metrics.RideCreated(metric);
        Otel.Emit("HTTP POST /rides", Otel.KindServer, ids.traceId, ids.spanId, ids.parent, RideHttp.HttpStatus(status), ids.startMs);
        if (result.Ride is null) return RideHttp.Error(status, code, message, corr);
        Otel.Log("info", "HTTP POST /rides 201", ids.traceId, ids.spanId, corr, "ride.create");
        return Results.Json(RideHttp.ToJson(result.Ride), statusCode: status);
    }

    public async Task<IResult> List(HttpRequest req)
    {
        var corr = RideHttp.CorrelationId(req);
        var ids = Otel.FromRequest(req);
        using var scope = Otel.Push(ids.traceId, ids.spanId, corr);
        var actor = _access.From(req);
        var driverId = req.Query["driverId"].FirstOrDefault();
        if (!string.IsNullOrEmpty(driverId))
        {
            if (!_access.CanQueryDriver(driverId, actor))
            {
                Otel.Emit("HTTP GET /rides", Otel.KindServer, ids.traceId, ids.spanId, ids.parent, RideHttp.HttpStatus(StatusCodes.Status403Forbidden), ids.startMs);
                return RideHttp.Forbidden(corr);
            }
            var active = await _rides.ActiveByDriver(driverId);
            if (active is null)
            {
                Otel.Emit("HTTP GET /rides", Otel.KindServer, ids.traceId, ids.spanId, ids.parent, RideHttp.HttpStatus(StatusCodes.Status404NotFound), ids.startMs);
                return RideHttp.Error(StatusCodes.Status404NotFound, "not_found", "no active ride for driver", corr);
            }
            Otel.Emit("HTTP GET /rides", Otel.KindServer, ids.traceId, ids.spanId, ids.parent, RideHttp.HttpStatus(StatusCodes.Status200OK), ids.startMs);
            return Results.Json(RideHttp.ToJson(active));
        }
        if (!_access.CanList(actor))
        {
            Otel.Emit("HTTP GET /rides", Otel.KindServer, ids.traceId, ids.spanId, ids.parent, RideHttp.HttpStatus(StatusCodes.Status403Forbidden), ids.startMs);
            return RideHttp.Forbidden(corr);
        }
        var listed = await _rides.List(RideHttp.RideListLimit);
        Otel.Emit("HTTP GET /rides", Otel.KindServer, ids.traceId, ids.spanId, ids.parent, RideHttp.HttpStatus(StatusCodes.Status200OK), ids.startMs);
        return Results.Json(new { rides = listed.Select(RideHttp.ToJson) });
    }

    public async Task<IResult> Get(string id, HttpRequest req)
    {
        var corr = RideHttp.CorrelationId(req);
        var ids = Otel.FromRequest(req);
        using var scope = Otel.Push(ids.traceId, ids.spanId, corr);
        var ride = await _rides.ById(id);
        if (ride is null)
        {
            Otel.Emit("HTTP GET /rides/{id}", Otel.KindServer, ids.traceId, ids.spanId, ids.parent, RideHttp.HttpStatus(StatusCodes.Status404NotFound), ids.startMs);
            return RideHttp.Error(StatusCodes.Status404NotFound, "not_found", "ride not found", corr);
        }
        if (!_access.CanRead(ride, _access.From(req)))
        {
            Otel.Emit("HTTP GET /rides/{id}", Otel.KindServer, ids.traceId, ids.spanId, ids.parent, RideHttp.HttpStatus(StatusCodes.Status403Forbidden), ids.startMs);
            return RideHttp.Forbidden(corr);
        }
        Otel.Emit("HTTP GET /rides/{id}", Otel.KindServer, ids.traceId, ids.spanId, ids.parent, RideHttp.HttpStatus(StatusCodes.Status200OK), ids.startMs);
        return Results.Json(RideHttp.ToJson(ride));
    }
}
