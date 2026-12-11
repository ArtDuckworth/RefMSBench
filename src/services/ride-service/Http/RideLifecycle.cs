using System.Text.Json;

namespace RefMSBench.RideService;

public sealed class RideLifecycle
{
    readonly IRides _rides;
    readonly CompleteRide _complete;
    readonly RideAccess _access;

    public RideLifecycle(IRides rides, RideDownstream down, RideAccess access)
    {
        _rides = rides;
        _complete = new CompleteRide(rides, down);
        _access = access;
    }

    public void Map(WebApplication app)
    {
        app.MapPatch("/rides/{id}/start", Start);
        app.MapPatch("/rides/{id}/cancel", Cancel);
        app.MapPatch("/rides/{id}/complete", Complete);
        app.MapPost("/rides/{id}/rating", Rate);
    }

    public async Task<IResult> Start(string id, HttpRequest req)
    {
        var corr = RideHttp.CorrelationId(req);
        var runId = RideHttp.RunId(req);
        var ids = Otel.FromRequest(req);
        using var scope = Otel.Push(ids.traceId, ids.spanId, corr);
        JsonElement body;
        try { body = await req.ReadFromJsonAsync<JsonElement>(); }
        catch { return RideHttp.Error(StatusCodes.Status400BadRequest, "validation_failed", "invalid json", corr); }
        if (!RideHttp.TryTime(body, "startedAt", out var startedAt))
        {
            Otel.Emit("HTTP PATCH /rides/{id}/start", Otel.KindServer, ids.traceId, ids.spanId, ids.parent, RideHttp.HttpStatus(StatusCodes.Status400BadRequest), ids.startMs);
            return RideHttp.Error(StatusCodes.Status400BadRequest, "validation_failed", "startedAt required", corr);
        }
        var existing = await _rides.ById(id);
        if (existing is null)
        {
            Otel.Emit("HTTP PATCH /rides/{id}/start", Otel.KindServer, ids.traceId, ids.spanId, ids.parent, RideHttp.LifecycleAttrs(corr, "start", StatusCodes.Status404NotFound), ids.startMs);
            return RideHttp.Error(StatusCodes.Status404NotFound, "not_found", "ride not found", corr);
        }
        var startedDraft = RideMessages.LifecycleDraft(existing with { Status = "started", StartedAt = startedAt }, "ride.started", Ids.LifecycleEvent("ride-started", corr), ids, corr, runId);
        var updated = await _rides.Transition(id, ["accepted"], r => r with { Status = "started", StartedAt = startedAt }, startedDraft);
        if (updated is null)
        {
            Metrics.Transition(existing.Status, "started", "conflict");
            Otel.Emit("HTTP PATCH /rides/{id}/start", Otel.KindServer, ids.traceId, ids.spanId, ids.parent, RideHttp.LifecycleAttrs(corr, "start", StatusCodes.Status409Conflict), ids.startMs);
            return RideHttp.Error(StatusCodes.Status409Conflict, "conflict", "ride cannot be started from its current state", corr);
        }
        Metrics.Transition("accepted", "started", "ok");
        Otel.Emit("HTTP PATCH /rides/{id}/start", Otel.KindServer, ids.traceId, ids.spanId, ids.parent, RideHttp.LifecycleAttrs(corr, "start", StatusCodes.Status200OK), ids.startMs);
        return Results.Json(RideHttp.ToJson(updated));
    }

    public async Task<IResult> Cancel(string id, HttpRequest req)
    {
        var corr = RideHttp.CorrelationId(req);
        var runId = RideHttp.RunId(req);
        var ids = Otel.FromRequest(req);
        using var scope = Otel.Push(ids.traceId, ids.spanId, corr);
        JsonElement body;
        try { body = await req.ReadFromJsonAsync<JsonElement>(); }
        catch { return RideHttp.Error(StatusCodes.Status400BadRequest, "validation_failed", "invalid json", corr); }
        if (RideHttp.Str(body, "reason") is null)
        {
            Otel.Emit("HTTP PATCH /rides/{id}/cancel", Otel.KindServer, ids.traceId, ids.spanId, ids.parent, RideHttp.HttpStatus(StatusCodes.Status400BadRequest), ids.startMs);
            return RideHttp.Error(StatusCodes.Status400BadRequest, "validation_failed", "reason required", corr);
        }
        var existing = await _rides.ById(id);
        if (existing is null)
        {
            Otel.Emit("HTTP PATCH /rides/{id}/cancel", Otel.KindServer, ids.traceId, ids.spanId, ids.parent, RideHttp.LifecycleAttrs(corr, "cancel", StatusCodes.Status404NotFound), ids.startMs);
            return RideHttp.Error(StatusCodes.Status404NotFound, "not_found", "ride not found", corr);
        }
        if (!_access.CanMutateAsPassenger(existing, _access.From(req), RideHttp.Str(body, "passengerId")))
        {
            Otel.Emit("HTTP PATCH /rides/{id}/cancel", Otel.KindServer, ids.traceId, ids.spanId, ids.parent, RideHttp.LifecycleAttrs(corr, "cancel", StatusCodes.Status403Forbidden), ids.startMs);
            return RideHttp.Forbidden(corr);
        }
        var cancelDraft = RideMessages.LifecycleDraft(existing, "ride.cancelled", Ids.LifecycleEvent("ride-cancelled", corr), ids, corr, runId);
        var updated = await _rides.Transition(id, ["requested", "accepted"], r => r with { Status = "cancelled" }, cancelDraft);
        if (updated is null)
        {
            Metrics.Transition(existing.Status, "cancelled", "conflict");
            Otel.Emit("HTTP PATCH /rides/{id}/cancel", Otel.KindServer, ids.traceId, ids.spanId, ids.parent, RideHttp.LifecycleAttrs(corr, "cancel", StatusCodes.Status409Conflict), ids.startMs);
            return RideHttp.Error(StatusCodes.Status409Conflict, "conflict", "ride cannot be cancelled from its current state", corr);
        }
        Metrics.Transition(existing.Status, "cancelled", "ok");
        Otel.Emit("HTTP PATCH /rides/{id}/cancel", Otel.KindServer, ids.traceId, ids.spanId, ids.parent, RideHttp.LifecycleAttrs(corr, "cancel", StatusCodes.Status200OK), ids.startMs);
        return Results.Json(RideHttp.ToJson(updated));
    }

    public async Task<IResult> Complete(string id, HttpRequest req)
    {
        var corr = RideHttp.CorrelationId(req);
        var context = new CompletionContext(Otel.FromRequest(req), corr, RideHttp.RunId(req));
        using var scope = Otel.Push(context.Trace.traceId, context.Trace.spanId, corr);
        JsonElement body;
        try { body = await req.ReadFromJsonAsync<JsonElement>(); }
        catch (JsonException) { return CompletionError(context, 400, "validation_failed", "invalid json"); }
        if (!RideHttp.TryTime(body, "completedAt", out var completedAt)
            || !RideHttp.TryInt(body, "distanceMeters", out var distance) || distance < RideHttp.MinDistanceMeters)
            return CompletionError(context, 400, "validation_failed", "completedAt and distanceMeters required");
        var result = await _complete.Execute(id, completedAt, distance, context, req.HttpContext.RequestAborted);
        if (result.Failure != CompletionFailure.None) return CompletionError(context, result.Failure);
        var ids = context.Trace;
        Otel.Emit("HTTP PATCH /rides/{id}/complete", Otel.KindServer, ids.traceId, ids.spanId, ids.parent, RideHttp.HttpStatus(200), ids.startMs);
        return Results.Json(RideHttp.ToJson(result.Ride!));
    }

    static IResult CompletionError(CompletionContext context, CompletionFailure failure) => failure switch
    {
        CompletionFailure.NotFound => CompletionError(context, 404, "not_found", "ride not found"),
        CompletionFailure.Conflict => CompletionError(context, 409, "conflict", "ride cannot be completed from its current state"),
        CompletionFailure.InvalidFare => CompletionError(context, 400, "validation_failed", "fare estimate is not valid"),
        CompletionFailure.FareUnavailable => CompletionError(context, 503, "unavailable", "final fare could not be calculated"),
        CompletionFailure.PaymentUnavailable => CompletionError(context, 503, "unavailable", "payment-service unavailable"),
        _ => throw new ArgumentOutOfRangeException(nameof(failure))
    };

    static IResult CompletionError(CompletionContext context, int status, string code, string message)
    {
        var ids = context.Trace;
        Otel.Emit("HTTP PATCH /rides/{id}/complete", Otel.KindServer, ids.traceId, ids.spanId, ids.parent, RideHttp.HttpStatus(status), ids.startMs);
        return RideHttp.Error(status, code, message, context.CorrelationId);
    }

    public async Task<IResult> Rate(string id, HttpRequest req)
    {
        var corr = RideHttp.CorrelationId(req);
        var runId = RideHttp.RunId(req);
        var ids = Otel.FromRequest(req);
        using var scope = Otel.Push(ids.traceId, ids.spanId, corr);
        JsonElement body;
        try { body = await req.ReadFromJsonAsync<JsonElement>(); }
        catch { return RideHttp.Error(StatusCodes.Status400BadRequest, "validation_failed", "invalid json", corr); }
        var passengerId = RideHttp.Str(body, "passengerId");
        if (passengerId is null || !RideHttp.TryInt(body, "score", out var score) || score is < RideHttp.RatingScoreMin or > RideHttp.RatingScoreMax)
        {
            Otel.Emit("HTTP POST /rides/{id}/rating", Otel.KindServer, ids.traceId, ids.spanId, ids.parent, RideHttp.HttpStatus(StatusCodes.Status400BadRequest), ids.startMs);
            return RideHttp.Error(StatusCodes.Status400BadRequest, "validation_failed", "passengerId and score 1-5 required", corr);
        }
        var comment = RideHttp.Str(body, "comment");
        var ride = await _rides.ById(id);
        if (ride is null)
        {
            Otel.Emit("HTTP POST /rides/{id}/rating", Otel.KindServer, ids.traceId, ids.spanId, ids.parent, RideHttp.HttpStatus(StatusCodes.Status404NotFound), ids.startMs);
            return RideHttp.Error(StatusCodes.Status404NotFound, "not_found", "ride not found", corr);
        }
        if (!_access.CanMutateAsPassenger(ride, _access.From(req), passengerId))
        {
            Otel.Emit("HTTP POST /rides/{id}/rating", Otel.KindServer, ids.traceId, ids.spanId, ids.parent, RideHttp.HttpStatus(StatusCodes.Status403Forbidden), ids.startMs);
            return RideHttp.Forbidden(corr);
        }
        if (ride.Status != "completed")
        {
            Otel.Emit("HTTP POST /rides/{id}/rating", Otel.KindServer, ids.traceId, ids.spanId, ids.parent, RideHttp.HttpStatus(StatusCodes.Status409Conflict), ids.startMs);
            return RideHttp.Error(StatusCodes.Status409Conflict, "conflict", "only completed rides can be rated", corr);
        }
        var ratedDraft = RideMessages.LifecycleDraft(ride, "ride.rated", Ids.LifecycleEvent("ride-rated", corr), ids, corr, runId);
        var rating = await _rides.Rate(id, passengerId, score, comment, Ids.Rating(corr), ratedDraft);
        if (rating is null)
        {
            Metrics.Rating(score, "conflict");
            Otel.Emit("HTTP POST /rides/{id}/rating", Otel.KindServer, ids.traceId, ids.spanId, ids.parent, RideHttp.HttpStatus(StatusCodes.Status409Conflict), ids.startMs);
            return RideHttp.Error(StatusCodes.Status409Conflict, "conflict", "ride already rated", corr);
        }
        Metrics.Rating(score, "ok");
        Otel.Emit("HTTP POST /rides/{id}/rating", Otel.KindServer, ids.traceId, ids.spanId, ids.parent, RideHttp.HttpStatus(StatusCodes.Status201Created), ids.startMs);
        return Results.Json(new { ratingId = rating.RatingId, rideId = rating.RideId, passengerId = rating.PassengerId, score = rating.Score, comment = rating.Comment }, statusCode: StatusCodes.Status201Created);
    }
}
