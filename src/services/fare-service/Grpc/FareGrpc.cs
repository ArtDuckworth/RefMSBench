using Grpc.Core;
using RefMSBench.Fare.V1;

namespace RefMSBench.FareService;

public class FareGrpc : global::RefMSBench.Fare.V1.FareService.FareServiceBase
{
    readonly IFares _fares;
    public FareGrpc(IFares fares) => _fares = fares;

    public override Task<ResolveFareEstimateResponse> ResolveFareEstimate(ResolveFareEstimateRequest request, ServerCallContext context) =>
        Trace("ResolveFareEstimate", context, async () =>
        {
            var fare = await _fares.ById(request.FareEstimateId);
            if (fare is null)
                throw new RpcException(new Status(StatusCode.NotFound, "fare estimate not found"));
            var valid = FareResolve.ValidForPassenger(fare, request.PassengerId, FareClock.Now());
            return new ResolveFareEstimateResponse
            {
                FareEstimateId = fare.FareEstimateId,
                AmountCents = fare.AmountCents,
                Currency = fare.Currency,
                Valid = valid
            };
        });

    public override Task<CalculateFinalFareResponse> CalculateFinalFare(CalculateFinalFareRequest request, ServerCallContext context) =>
        Trace("CalculateFinalFare", context, async () =>
        {
            try
            {
                var fare = await _fares.ById(request.FareEstimateId);
                if (fare is null)
                {
                    Metrics.Final("not_found");
                    throw new RpcException(new Status(StatusCode.NotFound, "fare estimate not found"));
                }
                var (cents, currency) = Quotes.Final(fare, request.DistanceMeters, request.StartedAtEpochMs, request.CompletedAtEpochMs);
                Metrics.Final("ok");
                return new CalculateFinalFareResponse
                {
                    RideId = request.RideId,
                    AmountCents = cents,
                    Currency = currency
                };
            }
            catch (OverflowException)
            {
                Metrics.Final("invalid");
                throw new RpcException(new Status(StatusCode.InvalidArgument, "final fare exceeds the supported amount range"));
            }
        });

    static async Task<T> Trace<T>(string method, ServerCallContext context, Func<Task<T>> action)
    {
        var ids = Otel.FromTraceparent(context.RequestHeaders.GetValue("traceparent"));
        var corr = context.RequestHeaders.GetValue("correlation-id") ?? "corr-local";
        using var scope = Otel.Push(ids.traceId, ids.spanId, corr);
        var status = StatusCode.OK;
        try { return await action(); }
        catch (RpcException ex) { status = ex.StatusCode; throw; }
        catch (OperationCanceledException) { status = StatusCode.Cancelled; throw; }
        catch { status = StatusCode.Internal; throw; }
        finally
        {
            var name = $"gRPC refmsbench.fare.v1.FareService/{method}";
            Otel.Emit(name, Otel.KindServer, ids.traceId, ids.spanId, ids.parent,
                new() { ["grpc.status_code"] = ((int)status).ToString() }, ids.startMs);
            Otel.Log(status == StatusCode.OK ? "info" : "error", name, ids.traceId, ids.spanId, corr,
                $"fare.{method}", status == StatusCode.OK ? null : status.ToString());
        }
    }
}
