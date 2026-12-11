using Microsoft.AspNetCore.Http;
using RefMSBench.IdentityService;
using TestTelemetry;

namespace RefMSBench.IdentityService.Smoke;

static class TelemetryContracts
{
    public static async Task Verify()
    {
        await using var capture = await Collector.Start(typeof(App));
        capture.CheckInvalidParents();
        var context = new DefaultHttpContext();
        var trace = new string('7',32);
        context.Request.Method = "GET";
        context.Request.Headers["traceparent"]=$"00-{trace}-{new string('b',16)}-01";
        await new IdentityHttp(new TracedAccounts(capture), Jwt.Load()).Get("missing",context.Request);
        await capture.Flush();
        var parent=capture.Span(trace,"HTTP GET /identities/{userId}");
        var child=capture.Span(trace,"Postgres select identity");
        if(Collector.Attribute(parent,"http.status_code")!="404" || child.GetProperty("parentSpanId").GetString()!=parent.GetProperty("spanId").GetString()) throw new Exception("identity datastore parent/status incorrect");
        Console.WriteLine("OK: identity traceparent validation and datastore parenting");
    }
    sealed class TracedAccounts(Collector capture) : IAccounts
    {
        public Task<Account?> ById(string id) => capture.Store("Postgres select identity",()=>Task.FromResult<Account?>(null));
        public Task<Account?> ByEmail(string email) => ById(email);
        public Task<bool> Insert(Account account) => Task.FromResult(true);
    }
}
