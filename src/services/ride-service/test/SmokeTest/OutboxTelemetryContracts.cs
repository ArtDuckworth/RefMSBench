using Npgsql;
using RefMSBench.RideService;
using TestTelemetry;

namespace RefMSBench.RideService.Smoke;

static class OutboxTelemetryContracts
{
    public static async Task Verify(Collector capture)
    {
        var empty = await capture.StoreWhen("Postgres idle test", () => Task.FromResult(0), count => count > 0);
        var work = await capture.StoreWhen("Postgres work test", () => Task.FromResult(1), count => count > 0);
        Require(empty == 0 && work == 1, "conditional tracing changed the operation result");

        var unavailable = new PgRideOutbox("Host=127.0.0.1;Port=1;Database=ride;Username=ride;Password=fixture;Timeout=1");
        try
        {
            await unavailable.ClaimUnpublished(1);
            throw new Exception("unavailable outbox database accepted");
        }
        catch (NpgsqlException) { }

        await capture.Drain();
        Require(!Named(capture, "Postgres idle test").Any(), "idle success emitted a trace");
        Require(Named(capture, "Postgres work test").Count() == 1, "nonempty success was not traced once");
        var failed = Named(capture, "Postgres claim outbox").Single();
        Require(Collector.Attribute(failed, "result") == "error"
            && failed.GetProperty("status").GetProperty("code").GetInt32() == 2,
            "failed poll lost its error trace");

        var connectionString = Environment.GetEnvironmentVariable("RECOVERY_DATABASE_URL");
        if (!string.IsNullOrEmpty(connectionString)) await VerifyPostgres(capture, connectionString);
        Console.WriteLine("OK: empty outbox polls are quiet; work and database failures remain traced");
    }

    static async Task VerifyPostgres(Collector capture, string connectionString)
    {
        var store = new PgRideOutbox(connectionString);
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync();
        await using var count = connection.CreateCommand();
        count.CommandText = "SELECT count(*) FROM ride.outbox WHERE published_at IS NULL";
        Require((long)(await count.ExecuteScalarAsync())! == 0, "outbox telemetry test needs an empty dedicated database");
        var before = Named(capture, "Postgres claim outbox").Count();
        Require((await store.ClaimUnpublished(1)).Count == 0, "expected empty claim");
        await capture.Drain();
        Require(Named(capture, "Postgres claim outbox").Count() == before, "real empty PostgreSQL poll emitted a trace");

        var id = "telemetry-outbox-" + Guid.NewGuid().ToString("N");
        var traceId = new string('1', 32);
        var spanId = new string('2', 16);
        try
        {
            await using (var tx = await connection.BeginTransactionAsync())
            {
                await PgRideOutbox.Write(connection, tx, [new OutboxDraft("ride.accepted", "{}",
                    $"00-{traceId}-{spanId}-01", "corr-claim", "run-claim", id, null, id, traceId, spanId, null)]);
                await tx.CommitAsync();
            }
            var claimed = await store.ClaimUnpublished(1);
            Require(claimed.Count == 1 && claimed[0].MessageId == id, "real claim lost the draft");
            Require((await store.ClaimUnpublished(1)).Count == 0, "claim was not exclusive");
            await capture.Drain();
            var successes = Named(capture, "Postgres claim outbox")
                .Where(s => Collector.Attribute(s, "result") == "ok").ToArray();
            Require(successes.Length == 1, "real claimed work must emit exactly one successful span");
        }
        finally
        {
            await using var clean = connection.CreateCommand();
            clean.CommandText = "DELETE FROM ride.outbox WHERE message_id=$1";
            clean.Parameters.AddWithValue(id);
            await clean.ExecuteNonQueryAsync();
        }
        Console.WriteLine("OK: real PostgreSQL empty/nonempty claim telemetry and exclusive claim");
    }

    static IEnumerable<System.Text.Json.JsonElement> Named(Collector capture, string name) =>
        capture.Spans.Where(s => s.GetProperty("name").GetString() == name);

    static void Require(bool ok, string message)
    {
        if (!ok) throw new Exception(message);
    }
}
