namespace RefMSBench.FareService;

public sealed class App
{
    readonly IFares _fares;
    readonly Broker _broker;

    public App(IFares? fares = null, Broker? broker = null)
    {
        _fares = fares ?? CreateStore();
        _broker = broker ?? new Broker(Environment.GetEnvironmentVariable("AMQP_URL"));
    }

    public WebApplication Build(string[] args, string serviceName)
    {
        var adminPort = Env("ADMIN_PORT");
        var httpPort = Env("HTTP_PORT");
        var grpcPort = Environment.GetEnvironmentVariable("GRPC_PORT");

        var builder = WebApplication.CreateBuilder(args);
        builder.WebHost.ConfigureKestrel(o =>
        {
            o.ListenAnyIP(int.Parse(httpPort));
            o.ListenAnyIP(int.Parse(adminPort));
            if (!string.IsNullOrEmpty(grpcPort))
                o.ListenAnyIP(int.Parse(grpcPort), lo => lo.Protocols = Microsoft.AspNetCore.Server.Kestrel.Core.HttpProtocols.Http2);
        });
        builder.Services.AddSingleton(_fares);
        builder.Services.AddGrpc();
        builder.Services.AddGrpcHealthChecks();
        var app = builder.Build();
        var startedAt = DateTimeOffset.UtcNow;
        if (!string.IsNullOrEmpty(grpcPort))
        {
            app.MapGrpcService<FareGrpc>();
            app.MapGrpcHealthChecksService();
        }

        app.MapGet("/healthz", () => Results.Ok(new { status = "ok", service = serviceName }));
        app.MapGet("/readyz", () =>
        {
            if (_fares is PgFares pg && !pg.Ping())
                return Results.Json(new { status = "not_ready" }, statusCode: StatusCodes.Status503ServiceUnavailable);
            if (!string.IsNullOrEmpty(Environment.GetEnvironmentVariable("AMQP_URL")) && !_broker.Ready)
                return Results.Json(new { status = "not_ready" }, statusCode: StatusCodes.Status503ServiceUnavailable);
            return Results.Ok(new { status = "ready", service = serviceName });
        });
        app.MapGet("/metrics", () =>
        {
            var uptime = (DateTimeOffset.UtcNow - startedAt).TotalSeconds;
            return Results.Text(Metrics.Render(serviceName, uptime), "text/plain; version=0.0.4");
        });

        new FareHttp(_fares, _broker).Map(app);
        return app;
    }

    static IFares CreateStore()
    {
        var url = Environment.GetEnvironmentVariable("DATABASE_URL");
        if (string.IsNullOrEmpty(url))
            throw new InvalidOperationException("DATABASE_URL is required outside tests; inject MemoryFares in tests");
        return new PgFares(url);
    }

    static string Env(string name) =>
        Environment.GetEnvironmentVariable(name) ?? throw new InvalidOperationException($"missing required environment variable {name}");
}
