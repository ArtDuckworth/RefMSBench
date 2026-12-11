using TraceIds = (string traceId, string spanId, string? parent, long startMs);

namespace RefMSBench.RideService;

public enum CompletionFailure { None, NotFound, Conflict, InvalidFare, FareUnavailable, PaymentUnavailable }
public sealed record CompletionResult(Ride? Ride, CompletionFailure Failure = CompletionFailure.None);
public sealed record CompletionContext(TraceIds Trace, string CorrelationId, string RunId);

// Owns the completion workflow. HTTP parsing and response mapping stay in the adapter.
public sealed class CompleteRide(IRides rides, RideDownstream downstream)
{
    public async Task<CompletionResult> Execute(string id, DateTimeOffset completedAt, int distance,
        CompletionContext context, CancellationToken cancellation)
    {
        var current = await rides.ClaimComplete(id);
        if (current is null)
        {
            var existing = await rides.ById(id);
            if (existing is not null) Metrics.Transition(existing.Status, "completed", "conflict");
            return new(null, existing is null ? CompletionFailure.NotFound : CompletionFailure.Conflict);
        }
        using var budget = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        budget.CancelAfter(TimeSpan.FromSeconds(15));
        try { return await CompleteOwned(current, completedAt, distance, context, budget.Token); }
        finally { await rides.UnclaimComplete(id, current.CompleteClaimToken!); }
    }

    async Task<CompletionResult> CompleteOwned(Ride current, DateTimeOffset completedAt, int distance,
        CompletionContext context, CancellationToken cancellation)
    {
        var (fare, failure) = await ResolveFare(current, completedAt, distance, context, cancellation);
        if (fare is null) return new(null, failure);
        var (payment, paymentFailure) = await Authorize(current, fare, context, cancellation);
        if (payment is null) return new(null, paymentFailure);
        var drafts = CompletionDrafts(current, fare, payment, context);
        var updated = await rides.TransitionClaimed(current.RideId, current.CompleteClaimToken!, r => r with
        {
            Status = "completed",
            PaymentStatus = payment.Authorized ? "confirmation_pending" : "failed",
            PaymentAuthorizationId = payment.AuthorizationId,
            FinalAmountCents = fare.AmountCents,
            FinalCurrency = fare.Currency
        }, drafts);
        Metrics.Transition("started", "completed", updated is null ? "conflict" : "ok");
        return new(updated, updated is null ? CompletionFailure.Conflict : CompletionFailure.None);
    }

    async Task<(FinalFare? Fare, CompletionFailure Failure)> ResolveFare(Ride ride, DateTimeOffset completedAt,
        int distance, CompletionContext context, CancellationToken cancellation)
    {
        var ids = context.Trace;
        try
        {
            var value = await downstream.FinalFare(ride, completedAt, distance, ids.traceId, Ids.SpanId(),
                ids.spanId, context.CorrelationId, context.RunId, cancellation);
            return value is null ? (null, CompletionFailure.FareUnavailable)
                : (new FinalFare(value.Value.amountCents, value.Value.currency), CompletionFailure.None);
        }
        catch (FareNotFoundException) { return (null, CompletionFailure.InvalidFare); }
        catch (DownstreamUnavailableException) { return (null, CompletionFailure.FareUnavailable); }
    }

    async Task<(FinalAuthorization? Payment, CompletionFailure Failure)> Authorize(Ride ride, FinalFare fare,
        CompletionContext context, CancellationToken cancellation)
    {
        var ids = context.Trace;
        try
        {
            var value = await downstream.AuthorizeFinal(ride, fare.AmountCents, fare.Currency, ids.traceId,
                Ids.SpanId(), ids.spanId, context.CorrelationId, context.RunId, cancellation);
            return (new FinalAuthorization(value.Authorized, value.AuthorizationId), CompletionFailure.None);
        }
        catch (DownstreamUnavailableException) { return (null, CompletionFailure.PaymentUnavailable); }
    }

    static OutboxDraft[] CompletionDrafts(Ride ride, FinalFare fare, FinalAuthorization payment, CompletionContext context)
    {
        var ids = context.Trace;
        var corr = context.CorrelationId;
        var runId = context.RunId;
        var drafts = new List<OutboxDraft>
        {
            RideMessages.LifecycleDraft(ride, "ride.completed", Ids.LifecycleEvent("ride-completed", corr), ids, corr, runId)
        };
        if (payment.Authorized && payment.AuthorizationId is not null)
        {
            var commandId = Ids.PaymentCommand(corr);
            drafts.Add(RideMessages.PaymentConfirmDraft(new
            {
                commandId, rideId = ride.RideId, passengerId = ride.PassengerId,
                authorizationId = payment.AuthorizationId, amountCents = fare.AmountCents, currency = fare.Currency
            }, commandId, ids.traceId, ids.spanId, corr, runId));
        }
        return [.. drafts];
    }

    sealed record FinalFare(int AmountCents, string Currency);
    sealed record FinalAuthorization(bool Authorized, string? AuthorizationId);
}
