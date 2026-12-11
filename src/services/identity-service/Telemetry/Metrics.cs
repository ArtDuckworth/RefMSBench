using System.Collections.Concurrent;
using System.Text;

namespace RefMSBench.IdentityService;

static class Metrics
{
    static readonly ConcurrentDictionary<string, long> Logins = new();

    public static void Login(string result, string role) =>
        Logins.AddOrUpdate($"{result}|{role}", 1, (_, n) => n + 1);

    public static string Render(string serviceName, double uptime)
    {
        var b = new StringBuilder();
        b.Append($"# HELP refmsbench_up 1 if the process is alive\n# TYPE refmsbench_up gauge\nrefmsbench_up{{service=\"{serviceName}\"}} 1\n");
        b.Append($"# HELP refmsbench_uptime_seconds Seconds since process start\n# TYPE refmsbench_uptime_seconds gauge\nrefmsbench_uptime_seconds{{service=\"{serviceName}\"}} {uptime:F3}\n");
        b.Append("# HELP refmsbench_identity_logins_total Login attempts\n# TYPE refmsbench_identity_logins_total counter\n");
        foreach (var kv in Logins)
        {
            var p = kv.Key.Split('|');
            b.Append($"refmsbench_identity_logins_total{{service=\"{serviceName}\",result=\"{p[0]}\",role=\"{p[1]}\"}} {kv.Value}\n");
        }
        b.Append(Catalog.Render(serviceName));
        return b.ToString();
    }
}
