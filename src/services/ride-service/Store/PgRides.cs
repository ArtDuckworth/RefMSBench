using Npgsql;

namespace RefMSBench.RideService;

public sealed class PgRides : IRides
{
    const string SelectColumns = "ride_id, passenger_id, fare_estimate_id, payment_method_id, pickup_lat, pickup_lng, dest_lat, dest_lng, status, payment_status, driver_id, reservation_id, payment_authorization_id, started_at, final_amount_cents, final_currency, created_at, complete_claim_token";
    const string Select = "SELECT " + SelectColumns + " FROM ride.rides";

    // Reserve pool capacity for concurrent outbox claims and ride requests.
    const int MaxPoolSize = 20;
    const int PoolTimeoutSeconds = 5;

    readonly string _cs;
    readonly PgRideOutbox _outbox;

    public PgRides(string url)
    {
        _cs = ToNpgsql(url);
        _outbox = new PgRideOutbox(_cs);
    }

    public Task<bool> Insert(Ride r, params OutboxDraft[] outbox) =>
        Otel.Store("Postgres insert ride", () => WithConn(async conn =>
        {
            await using var tx = await conn.BeginTransactionAsync();
            await using var cmd = conn.CreateCommand();
            cmd.Transaction = tx;
            cmd.CommandText =
                "INSERT INTO ride.rides (ride_id, passenger_id, fare_estimate_id, payment_method_id, pickup_lat, pickup_lng, dest_lat, dest_lng, status, payment_status, driver_id, reservation_id, payment_authorization_id, started_at, final_amount_cents, final_currency, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) ON CONFLICT (ride_id) DO NOTHING";
            BindRide(cmd, r);
            var n = await cmd.ExecuteNonQueryAsync();
            if (n == 0)
            {
                await tx.RollbackAsync();
                return false;
            }
            await PgRideOutbox.Write(conn, tx, outbox);
            await tx.CommitAsync();
            return true;
        }));

    public Task<Ride?> ById(string id) =>
        Otel.Store("Postgres select ride", () => QueryOne(Select + " WHERE ride_id=$1", id));

    public Task<Ride?> ApplyMatch(string rideId, string status, string? driverId, string? reservationId, params OutboxDraft[] outbox) =>
        Transition(rideId, ["requested"], r => r with { Status = status, DriverId = driverId, ReservationId = reservationId }, outbox);

    public Task<Ride?> Transition(string rideId, IReadOnlyCollection<string> from, Func<Ride, Ride> patch, params OutboxDraft[] outbox) =>
        TransitionCore(rideId, from, patch, null, outbox);

    public Task<Ride?> TransitionClaimed(string rideId, string claimToken, Func<Ride, Ride> patch, params OutboxDraft[] outbox) =>
        TransitionCore(rideId, ["started"], patch, claimToken, outbox);

    Task<Ride?> TransitionCore(string rideId, IReadOnlyCollection<string> from, Func<Ride, Ride> patch, string? claimToken, OutboxDraft[] outbox) =>
        Otel.Store("Postgres update ride", () => WithConn(async conn =>
        {
            await using var tx = await conn.BeginTransactionAsync();
            await using var sel = conn.CreateCommand();
            sel.Transaction = tx;
            sel.CommandText = Select + " WHERE ride_id=$1 AND ($2::text IS NULL OR (complete_claim_token=$2 AND complete_claimed_at >= now() - interval '30 seconds')) FOR UPDATE";
            sel.Parameters.AddWithValue(rideId);
            sel.Parameters.AddWithValue(NpgsqlTypes.NpgsqlDbType.Text, (object?)claimToken ?? DBNull.Value);
            await using var reader = await sel.ExecuteReaderAsync();
            if (!await reader.ReadAsync()) { await reader.CloseAsync(); await tx.RollbackAsync(); return (Ride?)null; }
            var current = Read(reader);
            await reader.CloseAsync();
            if (!from.Contains(current.Status)) { await tx.RollbackAsync(); return (Ride?)null; }
            var next = patch(current);
            if (next.FinalAmountCents != current.FinalAmountCents || next.FinalCurrency != current.FinalCurrency
                || next.Status != current.Status || next.PaymentStatus != current.PaymentStatus
                || next.PaymentAuthorizationId != current.PaymentAuthorizationId
                || next.StartedAt != current.StartedAt
                || next.DriverId != current.DriverId || next.ReservationId != current.ReservationId)
            {
                await using var upd = conn.CreateCommand();
                upd.Transaction = tx;
                upd.CommandText =
                    """
                    UPDATE ride.rides SET status=$2, payment_status=$3, driver_id=$4, reservation_id=$5,
                      payment_authorization_id=$6, started_at=$7, final_amount_cents=$8, final_currency=$9
                    WHERE ride_id=$1
                    """;
                upd.Parameters.AddWithValue(next.RideId);
                upd.Parameters.AddWithValue(next.Status);
                upd.Parameters.AddWithValue(next.PaymentStatus);
                upd.Parameters.AddWithValue((object?)next.DriverId ?? DBNull.Value);
                upd.Parameters.AddWithValue((object?)next.ReservationId ?? DBNull.Value);
                upd.Parameters.AddWithValue((object?)next.PaymentAuthorizationId ?? DBNull.Value);
                upd.Parameters.AddWithValue((object?)next.StartedAt ?? DBNull.Value);
                upd.Parameters.AddWithValue((object?)next.FinalAmountCents ?? DBNull.Value);
                upd.Parameters.AddWithValue((object?)next.FinalCurrency ?? DBNull.Value);
                await upd.ExecuteNonQueryAsync();
            }
            await PgRideOutbox.Write(conn, tx, outbox);
            await tx.CommitAsync();
            return next;
        }));

    public Task<Ride?> ApplyPaymentResult(string rideId, string paymentStatus) =>
        Transition(rideId, ["completed"], r =>
            r.PaymentStatus != "confirmation_pending" ? r : r with { PaymentStatus = paymentStatus });

    public Task<RideRating?> Rate(string rideId, string passengerId, int score, string? comment, string ratingId, params OutboxDraft[] outbox) =>
        Otel.Store("Postgres insert rating", () => WithConn(async conn =>
        {
            await using var tx = await conn.BeginTransactionAsync();
            await using var rideCmd = conn.CreateCommand();
            rideCmd.Transaction = tx;
            rideCmd.CommandText = "SELECT status FROM ride.rides WHERE ride_id=$1";
            rideCmd.Parameters.AddWithValue(rideId);
            var status = await rideCmd.ExecuteScalarAsync() as string;
            if (status != "completed") { await tx.RollbackAsync(); return (RideRating?)null; }
            await using var ins = conn.CreateCommand();
            ins.Transaction = tx;
            ins.CommandText = "INSERT INTO ride.ratings (rating_id, ride_id, passenger_id, score, comment) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (ride_id) DO NOTHING RETURNING rating_id, ride_id, passenger_id, score, comment";
            ins.Parameters.AddWithValue(ratingId);
            ins.Parameters.AddWithValue(rideId);
            ins.Parameters.AddWithValue(passengerId);
            ins.Parameters.AddWithValue(score);
            ins.Parameters.AddWithValue((object?)comment ?? DBNull.Value);
            await using var r = await ins.ExecuteReaderAsync();
            if (!await r.ReadAsync()) { await r.CloseAsync(); await tx.RollbackAsync(); return (RideRating?)null; }
            var rating = new RideRating(r.GetString(0), r.GetString(1), r.GetString(2), r.GetInt32(3), r.IsDBNull(4) ? null : r.GetString(4));
            await r.CloseAsync();
            await PgRideOutbox.Write(conn, tx, outbox);
            await tx.CommitAsync();
            return rating;
        }));

    public Task<IReadOnlyList<Ride>> List(int limit) =>
        Otel.Store("Postgres list rides", () =>
            QueryMany(Select + " ORDER BY created_at DESC NULLS LAST, ride_id DESC LIMIT $1", limit));

    public Task<Ride?> ActiveByDriver(string driverId) =>
        Otel.Store("Postgres select ride", () =>
            QueryOne(Select + " WHERE driver_id=$1 AND status IN ('accepted','started') ORDER BY ride_id DESC LIMIT 1", driverId));

    public Task<Ride?> ClaimComplete(string rideId) =>
        Otel.Store("Postgres claim complete", () =>
            QueryOne(
                """
                UPDATE ride.rides SET payment_status='authorizing', complete_claimed_at=now(), complete_claim_token=$2
                WHERE ride_id=$1 AND status='started' AND (
                  payment_status='not_started'
                  OR (payment_status='authorizing' AND complete_claimed_at IS NOT NULL AND complete_claimed_at < now() - interval '30 seconds')
                )
                RETURNING
                """ + " " + SelectColumns, rideId, Guid.NewGuid().ToString("N")));

    public Task UnclaimComplete(string rideId, string claimToken) =>
        Otel.Store("Postgres unclaim complete", () => WithCmd(async cmd =>
        {
            cmd.CommandText = "UPDATE ride.rides SET payment_status='not_started', complete_claimed_at=NULL, complete_claim_token=NULL WHERE ride_id=$1 AND complete_claim_token=$2 AND status='started' AND payment_status='authorizing'";
            cmd.Parameters.AddWithValue(rideId);
            cmd.Parameters.AddWithValue(claimToken);
            await cmd.ExecuteNonQueryAsync();
        }));

    public Task<IReadOnlyList<OutboxDraft>> ClaimUnpublished(int limit) => _outbox.ClaimUnpublished(limit);
    public Task MarkPublished(string messageId) => _outbox.MarkPublished(messageId);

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

    Task<Ride?> QueryOne(string sql, params object[] args) =>
        WithCmd(async cmd =>
        {
            cmd.CommandText = sql;
            foreach (var arg in args) cmd.Parameters.AddWithValue(arg);
            await using var r = await cmd.ExecuteReaderAsync();
            return await r.ReadAsync() ? Read(r) : null;
        });

    Task<IReadOnlyList<Ride>> QueryMany(string sql, object arg) =>
        WithCmd(async cmd =>
        {
            cmd.CommandText = sql;
            cmd.Parameters.AddWithValue(arg);
            await using var r = await cmd.ExecuteReaderAsync();
            var items = new List<Ride>();
            while (await r.ReadAsync()) items.Add(Read(r));
            return (IReadOnlyList<Ride>)items;
        });

    async Task<T> WithConn<T>(Func<NpgsqlConnection, Task<T>> work)
    {
        await using var conn = new NpgsqlConnection(_cs);
        await conn.OpenAsync();
        return await work(conn);
    }

    Task WithConn(Func<NpgsqlConnection, Task> work) =>
        WithConn(async conn =>
        {
            await work(conn);
            return 0;
        });

    Task<T> WithCmd<T>(Func<NpgsqlCommand, Task<T>> work) =>
        WithConn(async conn =>
        {
            await using var cmd = conn.CreateCommand();
            return await work(cmd);
        });

    Task WithCmd(Func<NpgsqlCommand, Task> work) =>
        WithCmd(async cmd =>
        {
            await work(cmd);
            return 0;
        });

    void WithCmdSync(Action<NpgsqlCommand> work)
    {
        using var conn = new NpgsqlConnection(_cs);
        conn.Open();
        using var cmd = conn.CreateCommand();
        work(cmd);
    }

    static void BindRide(NpgsqlCommand cmd, Ride r)
    {
        cmd.Parameters.AddWithValue(r.RideId);
        cmd.Parameters.AddWithValue(r.PassengerId);
        cmd.Parameters.AddWithValue(r.FareEstimateId);
        cmd.Parameters.AddWithValue(r.PaymentMethodId);
        cmd.Parameters.AddWithValue(r.PickupLat);
        cmd.Parameters.AddWithValue(r.PickupLng);
        cmd.Parameters.AddWithValue(r.DestLat);
        cmd.Parameters.AddWithValue(r.DestLng);
        cmd.Parameters.AddWithValue(r.Status);
        cmd.Parameters.AddWithValue(r.PaymentStatus);
        cmd.Parameters.AddWithValue((object?)r.DriverId ?? DBNull.Value);
        cmd.Parameters.AddWithValue((object?)r.ReservationId ?? DBNull.Value);
        cmd.Parameters.AddWithValue((object?)r.PaymentAuthorizationId ?? DBNull.Value);
        cmd.Parameters.AddWithValue((object?)r.StartedAt ?? DBNull.Value);
        cmd.Parameters.AddWithValue((object?)r.FinalAmountCents ?? DBNull.Value);
        cmd.Parameters.AddWithValue((object?)r.FinalCurrency ?? DBNull.Value);
        cmd.Parameters.AddWithValue((object?)r.CreatedAt ?? DBNull.Value);
    }

    static Ride Read(NpgsqlDataReader r) => new(
        r.GetString(0), r.GetString(1), r.GetString(2), r.GetString(3),
        r.GetDouble(4), r.GetDouble(5), r.GetDouble(6), r.GetDouble(7),
        r.GetString(8), r.GetString(9),
        r.IsDBNull(10) ? null : r.GetString(10),
        r.IsDBNull(11) ? null : r.GetString(11),
        r.FieldCount > 12 && !r.IsDBNull(12) ? r.GetString(12) : null,
        r.FieldCount > 13 && !r.IsDBNull(13) ? r.GetFieldValue<DateTimeOffset>(13) : null,
        r.FieldCount > 14 && !r.IsDBNull(14) ? r.GetInt32(14) : null,
        r.FieldCount > 15 && !r.IsDBNull(15) ? r.GetString(15) : null,
        r.FieldCount > 16 && !r.IsDBNull(16) ? r.GetFieldValue<DateTimeOffset>(16) : null,
        r.FieldCount > 17 && !r.IsDBNull(17) ? r.GetString(17) : null);

    static string ToNpgsql(string url)
    {
        if (!url.StartsWith("postgres://", StringComparison.Ordinal) &&
            !url.StartsWith("postgresql://", StringComparison.Ordinal))
            return url;
        var u = new Uri(url);
        var user = Uri.UnescapeDataString(u.UserInfo.Split(':')[0]);
        var pass = Uri.UnescapeDataString(u.UserInfo.Split(':')[1]);
        const int defaultPostgresPort = 5432;
        return $"Host={u.Host};Port={(u.Port > 0 ? u.Port : defaultPostgresPort)};Username={user};Password={pass};Database={u.AbsolutePath.Trim('/')}"
            + $";Maximum Pool Size={MaxPoolSize};Timeout={PoolTimeoutSeconds};Command Timeout=5";
    }
}
