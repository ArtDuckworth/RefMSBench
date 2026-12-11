namespace RefMSBench.IdentityService;

public sealed class App
{
    const string DefaultAdminEmail = "admin@refmsbench.local";
    const string DefaultAdminPassword = "refmsbench-admin";
    const string LocalDeploymentEnvironment = "local";
    const string DemoAdminId = "adm_local1";
    const string DemoPassengerEmail = "passenger@refmsbench.local";
    const string DemoPassengerId = "psg_1001";
    const string DemoDriverEmail = "driver@refmsbench.local";
    const string DemoDriverId = "drv_1001";
    const string DemoUserPassword = "correct-horse-battery";

    readonly IAccounts _accounts;
    readonly Jwt _jwt;

    public App(IAccounts? accounts = null, Jwt? jwt = null)
    {
        _jwt = jwt ?? Jwt.Load();
        _accounts = accounts ?? CreateStore();
        EnsureLocalAccounts(_accounts);
    }

    public WebApplication Build(string[] args, string serviceName)
    {
        var adminPort = Env("ADMIN_PORT");
        var httpPort = Env("HTTP_PORT");
        var http = new IdentityHttp(_accounts, _jwt);

        var builder = WebApplication.CreateBuilder(args);
        builder.WebHost.UseUrls($"http://0.0.0.0:{httpPort}", $"http://0.0.0.0:{adminPort}");
        var app = builder.Build();
        var startedAt = DateTimeOffset.UtcNow;

        app.MapGet("/healthz", () => Results.Ok(new { status = "ok", service = serviceName }));
        app.MapGet("/readyz", () =>
        {
            if (_accounts is PgAccounts pg && !pg.Ping())
                return Results.Json(new { status = "not_ready", service = serviceName }, statusCode: StatusCodes.Status503ServiceUnavailable);
            return Results.Ok(new { status = "ready", service = serviceName });
        });
        app.MapGet("/metrics", () =>
        {
            var uptime = (DateTimeOffset.UtcNow - startedAt).TotalSeconds;
            return Results.Text(Metrics.Render(serviceName, uptime), "text/plain; version=0.0.4");
        });

        http.Map(app);
        return app;
    }

    static void EnsureLocalAccounts(IAccounts accounts)
    {
        var environment = Environment.GetEnvironmentVariable("DEPLOYMENT_ENVIRONMENT") ?? LocalDeploymentEnvironment;
        var email = Environment.GetEnvironmentVariable("ADMIN_EMAIL") ?? DefaultAdminEmail;
        var password = Environment.GetEnvironmentVariable("ADMIN_PASSWORD");
        if (string.IsNullOrEmpty(password))
        {
            if (!string.Equals(environment, LocalDeploymentEnvironment, StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("ADMIN_PASSWORD is required when DEPLOYMENT_ENVIRONMENT is not local");
            password = DefaultAdminPassword;
        }
        try
        {
            EnsureAccount(accounts, DemoAdminId, email, password, "admin");
            if (!string.Equals(environment, LocalDeploymentEnvironment, StringComparison.OrdinalIgnoreCase))
                return;
            EnsureAccount(accounts, DemoPassengerId, DemoPassengerEmail, DemoUserPassword, "passenger");
            EnsureAccount(accounts, DemoDriverId, DemoDriverEmail, DemoUserPassword, "driver");
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine($"local account seed skipped: {ex.Message}");
        }
    }

    static void EnsureAccount(IAccounts accounts, string userId, string email, string password, string role)
    {
        if (accounts.ByEmail(email).GetAwaiter().GetResult() is not null) return;
        if (accounts.ById(userId).GetAwaiter().GetResult() is not null) return;
        accounts.Insert(new Account(userId, email, Passwords.Hash(password), role, "active"))
            .GetAwaiter().GetResult();
    }

    static IAccounts CreateStore()
    {
        var url = Environment.GetEnvironmentVariable("DATABASE_URL");
        if (string.IsNullOrEmpty(url))
            throw new InvalidOperationException("DATABASE_URL is required outside tests; inject MemoryAccounts in tests");
        return new PgAccounts(url);
    }

    static string Env(string name) =>
        Environment.GetEnvironmentVariable(name)
        ?? throw new InvalidOperationException($"missing required environment variable {name}");
}
