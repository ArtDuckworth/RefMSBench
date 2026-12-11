namespace RefMSBench.RideService;

public sealed class App
{
    readonly IRides _rides;
    readonly Broker _broker;
    readonly RideDownstream _down;

    public App(IRides? rides = null, Broker? broker = null, RideDownstream? down = null)
    {
        _rides = rides ?? CreateStore();
        _broker = broker ?? new Broker(Environment.GetEnvironmentVariable("AMQP_URL"));
        _down = down ?? new RideDownstream();
    }

    public WebApplication Build(string[] args, string serviceName)
    {
        var adminPort = RideHttp.Env("ADMIN_PORT");
        var httpPort = RideHttp.Env("HTTP_PORT");

        var builder = WebApplication.CreateBuilder(args);
        builder.WebHost.ConfigureKestrel(o =>
        {
            o.ListenAnyIP(int.Parse(httpPort));
            o.ListenAnyIP(int.Parse(adminPort));
        });
        var app = builder.Build();
        var startedAt = DateTimeOffset.UtcNow;
        var access = new RideAccess();

        _broker.StartMatchConsumer(new MatchResultConsumer(_rides).Handle);
        _broker.StartPaymentConsumer(new PaymentResultConsumer(_rides).Handle);
        new OutboxDispatcher(_rides, _broker).Start(app.Lifetime.ApplicationStopping);

        app.MapGet("/healthz", () => Results.Ok(new { status = "ok", service = serviceName }));
        app.MapGet("/readyz", () =>
        {
            if (_rides is PgRides pg && !pg.Ping())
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

        new RideQueries(_rides, _down, access).Map(app);
        new RideLifecycle(_rides, _down, access).Map(app);
        return app;
    }

    static IRides CreateStore()
    {
        var url = Environment.GetEnvironmentVariable("DATABASE_URL");
        if (string.IsNullOrEmpty(url))
            throw new InvalidOperationException("DATABASE_URL is required outside tests; inject MemoryRides in tests");
        return new PgRides(url);
    }
}
