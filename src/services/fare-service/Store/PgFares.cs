using Npgsql;

namespace RefMSBench.FareService;

public sealed class PgFares : IFares
{
    const string SelectEstimate =
        "SELECT fare_estimate_id, passenger_id, pickup_lat, pickup_lng, dest_lat, dest_lng, amount_cents, currency, estimated_eta_seconds, created_at, expires_at FROM fare.estimates";

    // Keep pool acquisition below the gateway timeout.
    const int MaxPoolSize = 10;
    const int DefaultPostgresPort = 5432;
    const int PoolTimeoutSeconds = 5;

    readonly string _cs;

    public PgFares(string url)
    {
        _cs = ToNpgsql(url);
    }

    public Task<bool> Insert(FareEstimate f) =>
        WithCmd("Postgres insert fare", async cmd =>
        {
            cmd.CommandText =
                "INSERT INTO fare.estimates VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)";
            cmd.Parameters.AddWithValue(f.FareEstimateId);
            cmd.Parameters.AddWithValue(f.PassengerId);
            cmd.Parameters.AddWithValue(f.PickupLat);
            cmd.Parameters.AddWithValue(f.PickupLng);
            cmd.Parameters.AddWithValue(f.DestLat);
            cmd.Parameters.AddWithValue(f.DestLng);
            cmd.Parameters.AddWithValue(f.AmountCents);
            cmd.Parameters.AddWithValue(f.Currency);
            cmd.Parameters.AddWithValue(f.EstimatedEtaSeconds);
            cmd.Parameters.AddWithValue(f.CreatedAt);
            cmd.Parameters.AddWithValue(f.ExpiresAt);
            try
            {
                await cmd.ExecuteNonQueryAsync();
                return true;
            }
            catch (PostgresException ex) when (ex.SqlState == PostgresErrorCodes.UniqueViolation)
            {
                return false;
            }
        });

    public Task Delete(string id) =>
        WithCmd("Postgres delete fare", async cmd =>
        {
            cmd.CommandText = "DELETE FROM fare.estimates WHERE fare_estimate_id=$1";
            cmd.Parameters.AddWithValue(id);
            await cmd.ExecuteNonQueryAsync();
            return true;
        });

    public Task<FareEstimate?> ById(string id) =>
        QueryOne(SelectEstimate + " WHERE fare_estimate_id=$1", id);

    public bool Ping()
    {
        try
        {
            WithCmdSync(cmd =>
            {
                cmd.CommandText = "SELECT 1";
                cmd.ExecuteScalar();
            });
            return true;
        }
        catch (Exception)
        {
            return false;
        }
    }

    Task<FareEstimate?> QueryOne(string sql, object arg) =>
        WithCmd("Postgres select fare", async cmd =>
        {
            cmd.CommandText = sql;
            cmd.Parameters.AddWithValue(arg);
            await using var r = await cmd.ExecuteReaderAsync();
            return await r.ReadAsync() ? Read(r) : null;
        });

    Task<T> WithCmd<T>(string span, Func<NpgsqlCommand, Task<T>> work) =>
        Otel.Store(span, async () =>
        {
            await using var conn = new NpgsqlConnection(_cs);
            await conn.OpenAsync();
            await using var cmd = conn.CreateCommand();
            return await work(cmd);
        });

    void WithCmdSync(Action<NpgsqlCommand> work)
    {
        using var conn = new NpgsqlConnection(_cs);
        conn.Open();
        using var cmd = conn.CreateCommand();
        work(cmd);
    }

    static FareEstimate Read(NpgsqlDataReader r) =>
        new(r.GetString(0), r.GetString(1), r.GetDouble(2), r.GetDouble(3), r.GetDouble(4), r.GetDouble(5), r.GetInt32(6), r.GetString(7), r.GetInt32(8), r.GetFieldValue<DateTimeOffset>(9), r.GetFieldValue<DateTimeOffset>(10));

    static string ToNpgsql(string url)
    {
        if (!url.StartsWith("postgres://", StringComparison.Ordinal) &&
            !url.StartsWith("postgresql://", StringComparison.Ordinal))
            return url;
        var u = new Uri(url);
        var user = Uri.UnescapeDataString(u.UserInfo.Split(':')[0]);
        var pass = Uri.UnescapeDataString(u.UserInfo.Split(':')[1]);
        return $"Host={u.Host};Port={(u.Port > 0 ? u.Port : DefaultPostgresPort)};Username={user};Password={pass};Database={u.AbsolutePath.Trim('/')}"
            + $";Maximum Pool Size={MaxPoolSize};Timeout={PoolTimeoutSeconds}";
    }
}
