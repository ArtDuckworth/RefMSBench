using Npgsql;

namespace RefMSBench.IdentityService;

sealed class PgAccounts : IAccounts
{
    const string SelectAccount =
        "SELECT user_id, email, password_hash, role, status FROM identity.accounts";

    // Bound concurrent database connections during login bursts.
    const int MaxPoolSize = 20;
    const int PoolTimeoutSeconds = 5;

    readonly string _cs;

    public PgAccounts(string url)
    {
        _cs = ToNpgsql(url);
    }

    public Task<Account?> ByEmail(string email) =>
        QueryOne(SelectAccount + " WHERE lower(email)=lower($1)", email);

    public Task<Account?> ById(string id) =>
        QueryOne(SelectAccount + " WHERE user_id=$1", id);

    public Task<bool> Insert(Account account) =>
        WithCmd("Postgres insert identity", async cmd =>
        {
            cmd.CommandText =
                "INSERT INTO identity.accounts (user_id, email, password_hash, role, status) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (email) DO NOTHING";
            cmd.Parameters.AddWithValue(account.UserId);
            cmd.Parameters.AddWithValue(account.Email.Trim().ToLowerInvariant());
            cmd.Parameters.AddWithValue(account.PasswordHash);
            cmd.Parameters.AddWithValue(account.Role);
            cmd.Parameters.AddWithValue(account.Status);
            return await cmd.ExecuteNonQueryAsync() == 1;
        });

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

    Task<Account?> QueryOne(string sql, object arg) =>
        WithCmd("Postgres select identity", async cmd =>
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

    static Account Read(NpgsqlDataReader r) =>
        new(r.GetString(0), r.GetString(1), r.GetString(2), r.GetString(3), r.GetString(4));

    static string ToNpgsql(string url)
    {
        if (!url.StartsWith("postgres://", StringComparison.Ordinal) &&
            !url.StartsWith("postgresql://", StringComparison.Ordinal))
            return url;
        var u = new Uri(url);
        var user = Uri.UnescapeDataString(u.UserInfo.Split(':')[0]);
        var pass = Uri.UnescapeDataString(u.UserInfo.Split(':')[1]);
        var db = u.AbsolutePath.Trim('/');
        const int defaultPostgresPort = 5432;
        var port = u.Port > 0 ? u.Port : defaultPostgresPort;
        return $"Host={u.Host};Port={port};Username={user};Password={pass};Database={db}"
            + $";Maximum Pool Size={MaxPoolSize};Timeout={PoolTimeoutSeconds}";
    }
}
