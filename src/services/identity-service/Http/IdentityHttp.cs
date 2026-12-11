using System.Text.Json;

namespace RefMSBench.IdentityService;

public sealed class IdentityHttp
{
    const string RegisterRoute = "/identities/register";
    const string LoginRoute = "/identities/login";
    const string AccountRoute = "/identities/{userId}";
    const string LocalCorrelationId = "corr-local";

    readonly IAccounts _accounts;
    readonly Jwt _jwt;

    public IdentityHttp(IAccounts accounts, Jwt jwt)
    {
        _accounts = accounts;
        _jwt = jwt;
    }

    public void Map(WebApplication app)
    {
        app.MapGet("/.well-known/jwks.json", () => Results.Json(_jwt.Jwks()));
        app.MapPost(RegisterRoute, Register);
        app.MapPost(LoginRoute, Login);
        app.MapGet(AccountRoute, Get);
    }

    public Task<IResult> Register(HttpRequest req) =>
        Trace(req, RegisterRoute, "identity.register", corr => RegisterAccount(req, corr));

    async Task<IResult> RegisterAccount(HttpRequest req, string corr)
    {
        JsonElement body;
        try { body = await req.ReadFromJsonAsync<JsonElement>(); }
        catch
        {
            return Error(StatusCodes.Status400BadRequest, "validation_failed", "invalid json", corr);
        }
        var input = Registration.Parse(Str(body, "email"), Str(body, "password"), Str(body, "role"), out var message);
        if (input is null)
            return Error(StatusCodes.Status400BadRequest, "validation_failed", message, corr);
        var account = new Account(Account.NewId(input.Role), input.Email, Passwords.Hash(input.Password), input.Role, "active");
        if (!await _accounts.Insert(account))
            return Error(StatusCodes.Status409Conflict, "conflict", "email already registered", corr);
        return Results.Json(Public(account), statusCode: StatusCodes.Status201Created);
    }

    public Task<IResult> Login(HttpRequest req) =>
        Trace(req, LoginRoute, "identity.login", corr => IssueToken(req, corr));

    async Task<IResult> IssueToken(HttpRequest req, string corr)
    {
        JsonElement body;
        try { body = await req.ReadFromJsonAsync<JsonElement>(); }
        catch
        {
            Metrics.Login("validation", "unknown");
            return Error(StatusCodes.Status400BadRequest, "validation_failed", "invalid json", corr);
        }
        var email = Str(body, "email");
        var password = Str(body, "password");
        if (email is null || password is null)
        {
            Metrics.Login("validation", "unknown");
            return Error(StatusCodes.Status400BadRequest, "validation_failed", "email and password are required", corr);
        }
        var account = await _accounts.ByEmail(Registration.NormalizeEmail(email));
        if (account is null || !Passwords.Verify(password, account.PasswordHash) || account.Status != "active")
        {
            Metrics.Login("unauthorized", account?.Role ?? "unknown");
            return Error(StatusCodes.Status401Unauthorized, "unauthorized", "invalid credentials", corr);
        }
        string token;
        try
        {
            token = _jwt.Sign(account.UserId, account.Role, account.Email);
        }
        catch (Exception)
        {
            Catalog.Error("identity.login", "jwt_sign");
            Metrics.Login("error", account.Role);
            return Error(StatusCodes.Status500InternalServerError, "unavailable", "token could not be issued", corr);
        }
        Metrics.Login("ok", account.Role);
        return Results.Json(new
        {
            accessToken = token,
            tokenType = "Bearer",
            expiresInSeconds = Jwt.AccessTokenTtlSeconds,
            user = Public(account)
        });
    }

    public Task<IResult> Get(string userId, HttpRequest req) =>
        Trace(req, AccountRoute, "identity.get", async corr =>
        {
            var account = await _accounts.ById(userId);
            return account is null
                ? Error(StatusCodes.Status404NotFound, "not_found", "identity not found", corr)
                : Results.Json(Public(account));
        });

    static async Task<IResult> Trace(HttpRequest req, string route, string operation, Func<string, Task<IResult>> action)
    {
        var corr = req.Headers["X-Correlation-Id"].FirstOrDefault() ?? LocalCorrelationId;
        var ids = Otel.FromRequest(req);
        using var scope = Otel.Push(ids.traceId, ids.spanId, corr);
        var status = StatusCodes.Status500InternalServerError;
        try
        {
            var result = await action(corr);
            status = (result as IStatusCodeHttpResult)?.StatusCode ?? StatusCodes.Status200OK;
            return result;
        }
        finally
        {
            Otel.Emit($"HTTP {req.Method} {route}", Otel.KindServer, ids.traceId, ids.spanId, ids.parent,
                new() { ["http.status_code"] = status.ToString() }, ids.startMs);
            Otel.Log(status >= 500 ? "error" : "info", $"{req.Method} {route} {status}",
                ids.traceId, ids.spanId, corr, operation, status >= 500 ? "http" : null);
        }
    }

    static string? Str(JsonElement body, string name) =>
        body.ValueKind == JsonValueKind.Object && body.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;

    static object Public(Account a) => new { userId = a.UserId, email = a.Email, role = a.Role, status = a.Status };

    static IResult Error(int status, string code, string message, string corr) =>
        Results.Json(new { error = new { code, message, correlationId = corr } }, statusCode: status);
}
