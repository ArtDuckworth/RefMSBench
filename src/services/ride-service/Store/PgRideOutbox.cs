using Npgsql;

namespace RefMSBench.RideService;

// Publication storage is separate from ride persistence; Write receives the
// caller's transaction so domain state and outgoing messages still commit together.
public sealed class PgRideOutbox(string connectionString)
{
    public Task<IReadOnlyList<OutboxDraft>> ClaimUnpublished(int limit) =>
        Otel.StoreWhen("Postgres claim outbox", () => WithConn(async conn =>
        {
            await using var tx = await conn.BeginTransactionAsync();
            await using var cmd = conn.CreateCommand();
            cmd.Transaction = tx;
            cmd.CommandText =
                """
                UPDATE ride.outbox
                SET claimed_at = now()
                WHERE id IN (
                  SELECT id FROM ride.outbox
                  WHERE published_at IS NULL
                    AND (claimed_at IS NULL OR claimed_at < now() - interval '30 seconds')
                  ORDER BY id
                  LIMIT $1
                  FOR UPDATE SKIP LOCKED
                )
                RETURNING routing_key, payload, traceparent, correlation_id, run_id, message_id, command_id, event_id, trace_id, span_id, parent_span_id
                """;
            cmd.Parameters.AddWithValue(limit);
            await using var r = await cmd.ExecuteReaderAsync();
            var items = new List<OutboxDraft>();
            while (await r.ReadAsync())
            {
                items.Add(new OutboxDraft(
                    r.GetString(0), r.GetString(1), r.GetString(2), r.GetString(3), r.GetString(4), r.GetString(5),
                    r.IsDBNull(6) ? null : r.GetString(6),
                    r.IsDBNull(7) ? null : r.GetString(7),
                    r.GetString(8), r.GetString(9),
                    r.IsDBNull(10) ? null : r.GetString(10)));
            }
            await r.DisposeAsync();
            await tx.CommitAsync();
            return (IReadOnlyList<OutboxDraft>)items;
        }), static items => items.Count > 0);

    public Task MarkPublished(string messageId) =>
        Otel.Store("Postgres mark outbox", () => WithConn(async conn =>
        {
            await using var cmd = conn.CreateCommand();
            cmd.CommandText = "UPDATE ride.outbox SET published_at=now() WHERE message_id=$1 AND published_at IS NULL";
            cmd.Parameters.AddWithValue(messageId);
            await cmd.ExecuteNonQueryAsync();
            return 0;
        }));

    public static async Task Write(NpgsqlConnection conn, NpgsqlTransaction tx, OutboxDraft[] outbox)
    {
        foreach (var row in outbox)
        {
            await using var cmd = conn.CreateCommand();
            cmd.Transaction = tx;
            cmd.CommandText =
                """
                INSERT INTO ride.outbox (routing_key, payload, traceparent, correlation_id, run_id, message_id, command_id, event_id, trace_id, span_id, parent_span_id)
                VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
                ON CONFLICT (message_id) DO NOTHING
                """;
            cmd.Parameters.AddWithValue(row.RoutingKey);
            cmd.Parameters.AddWithValue(row.Payload);
            cmd.Parameters.AddWithValue(row.Traceparent);
            cmd.Parameters.AddWithValue(row.CorrelationId);
            cmd.Parameters.AddWithValue(row.RunId);
            cmd.Parameters.AddWithValue(row.MessageId);
            cmd.Parameters.AddWithValue((object?)row.CommandId ?? DBNull.Value);
            cmd.Parameters.AddWithValue((object?)row.EventId ?? DBNull.Value);
            cmd.Parameters.AddWithValue(row.TraceId);
            cmd.Parameters.AddWithValue(row.SpanId);
            cmd.Parameters.AddWithValue((object?)row.ParentSpanId ?? DBNull.Value);
            await cmd.ExecuteNonQueryAsync();
        }
    }

    async Task<T> WithConn<T>(Func<NpgsqlConnection, Task<T>> work)
    {
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync();
        return await work(connection);
    }
}
