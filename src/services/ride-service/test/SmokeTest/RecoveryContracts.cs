using System.Reflection;
using System.Text;
using System.Text.Json;
using RabbitMQ.Client;
using RabbitMQ.Client.Events;
using RefMSBench.RideService;

namespace RefMSBench.RideService.Smoke;

static class RecoveryContracts
{
    public static async Task Verify()
    {
        VerifyInterop();
        await VerifyPostgresLease();
        foreach (var value in new object[] { "corr-one", Encoding.UTF8.GetBytes("corr-one"), new BinaryTableValue(Encoding.UTF8.GetBytes("corr-one")) })
        {
            Require(Broker.DecodeHeader(value) == "corr-one", "AMQP header representation lost");
        }

        var store = new MemoryRides();
        var consumer = new MatchResultConsumer(store);
        for (var i = 0; i < 16; i++)
        {
            var id = $"ride-header-{i}";
            await store.Insert(Ride(id));
            var result = JsonSerializer.SerializeToElement(new { rideId = id, status = "matched", driverId = $"driver-{i}", reservationId = $"reservation-{i}" });
            await consumer.Handle(result, "00-11111111111111111111111111111111-2222222222222222-01", $"corr-{i}", "run-test");
            await consumer.Handle(result, "", $"corr-{i}", "run-test");
        }
        var rows = await store.ClaimUnpublished(100);
        Require(rows.Count == 16 && rows.Select(r => r.MessageId).Distinct().Count() == 16, "acceptance events collapsed or replayed");
        Require(rows.All(r => r.RunId == "run-test" && r.CorrelationId.StartsWith("corr-")), "event context lost");
        await store.Insert(Ride("missing-corr"));
        var missing = JsonSerializer.SerializeToElement(new { rideId = "missing-corr", status = "matched", driverId = "d", reservationId = "r" });
        try { await consumer.Handle(missing, "", "", "run-test"); throw new Exception("missing correlation accepted"); }
        catch (InvalidOperationException) { }
        Require((await store.ById("missing-corr"))!.Status == "requested", "malformed result changed ride");

        var clock = new TestClock();
        var leases = new MemoryRides(clock);
        await leases.Insert(Ride("lease") with { Status = "started" });
        var a = (await leases.ClaimComplete("lease"))!;
        clock.Advance(TimeSpan.FromSeconds(31));
        var b = (await leases.ClaimComplete("lease"))!;
        Require(a.CompleteClaimToken != b.CompleteClaimToken, "reclaim reused ownership");
        await leases.UnclaimComplete("lease", a.CompleteClaimToken!);
        Require((await leases.ById("lease"))!.PaymentStatus == "authorizing", "stale worker released new owner");
        Require(await leases.TransitionClaimed("lease", a.CompleteClaimToken!, r => r with { Status = "completed" }) is null, "stale worker finalized");
        Require(await leases.TransitionClaimed("lease", b.CompleteClaimToken!, r => r with { Status = "completed" }) is not null, "owner could not finalize");
    }

    static void VerifyInterop()
    {
        var url = Environment.GetEnvironmentVariable("RECOVERY_AMQP_URL");
        if (string.IsNullOrEmpty(url)) return;
        using var connection = new ConnectionFactory { Uri = new Uri(url) }.CreateConnection();
        using var channel = connection.CreateModel();
        const string queue = "refmsbench-recovery-headers";
        var message = channel.BasicGet(queue, true) ?? throw new Exception("Go header probe missing");
        var headers = message.BasicProperties.Headers;
        Require(Broker.DecodeHeader(headers["traceparent"]) == "00-11111111111111111111111111111111-2222222222222222-01", "Go traceparent lost");
        Require(Broker.DecodeHeader(headers["correlation_id"]) == "corr-recovery", "Go correlation lost");
        Require(Broker.DecodeHeader(headers["run_id"]) == "run-recovery", "Go run identity lost");
        channel.QueueDelete(queue);
        Console.WriteLine("OK: real Go to RabbitMQ to .NET header interoperability");
    }

    static async Task VerifyPostgresLease()
    {
        var url = Environment.GetEnvironmentVariable("RECOVERY_DATABASE_URL");
        if (string.IsNullOrEmpty(url)) return;
        var store = new PgRides(url);
        var id = "recovery-lease-" + Guid.NewGuid().ToString("N");
        await using var connection = new Npgsql.NpgsqlConnection(url);
        await connection.OpenAsync();
        try
        {
            await store.Insert(Ride(id) with { Status = "started" });
            var first = (await store.ClaimComplete(id))!;
            await using var expire = connection.CreateCommand();
            expire.CommandText = "UPDATE ride.rides SET complete_claimed_at=now()-interval '31 seconds' WHERE ride_id=$1";
            expire.Parameters.AddWithValue(id);
            await expire.ExecuteNonQueryAsync();
            var second = (await store.ClaimComplete(id))!;
            await store.UnclaimComplete(id, first.CompleteClaimToken!);
            Require(await store.TransitionClaimed(id, first.CompleteClaimToken!, r => r with { Status = "completed" }) is null, "Postgres stale completion succeeded");
            Require(await store.TransitionClaimed(id, second.CompleteClaimToken!, r => r with { Status = "completed" }) is not null, "Postgres current owner lost claim");
            var patched = await store.Transition(id, ["completed"], r => r with { FinalAmountCents = 123, FinalCurrency = "USD" });
            Require((await store.ById(id))!.FinalAmountCents == 123, "Postgres final-fields-only patch lost");
        }
        finally
        {
            await using var clean = connection.CreateCommand();
            clean.CommandText = "DELETE FROM ride.rides WHERE ride_id=$1";
            clean.Parameters.AddWithValue(id); await clean.ExecuteNonQueryAsync();
        }
        Console.WriteLine("OK: real PostgreSQL stale lease fencing and adapter parity");
    }

    static Ride Ride(string id) => new(id, "p", "f", "pm", 0, 0, 0, 0, "requested", "not_started", null, null);
    static void Require(bool ok, string message) { if (!ok) throw new Exception(message); }
    sealed class TestClock : TimeProvider
    {
        DateTimeOffset now = DateTimeOffset.UtcNow;
        public override DateTimeOffset GetUtcNow() => now;
        public void Advance(TimeSpan duration) => now += duration;
    }
}
