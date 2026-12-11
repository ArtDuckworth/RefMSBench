using System.Collections.Concurrent;
using System.Text;

namespace RefMSBench.FareService;

static class Metrics
{
    static readonly ConcurrentDictionary<string, long> Estimates = new();
    static readonly ConcurrentDictionary<string, long> Finals = new();

    public static void Estimate(string result) => Estimates.AddOrUpdate(result, 1, (_, n) => n + 1);
    public static void Final(string result) => Finals.AddOrUpdate(result, 1, (_, n) => n + 1);

    public static string Render(string serviceName, double uptime)
    {
        var b = new StringBuilder();
        b.Append($"# HELP refmsbench_up 1 if the process is alive\n# TYPE refmsbench_up gauge\nrefmsbench_up{{service=\"{serviceName}\"}} 1\n");
        b.Append($"# HELP refmsbench_uptime_seconds Seconds since process start\n# TYPE refmsbench_uptime_seconds gauge\nrefmsbench_uptime_seconds{{service=\"{serviceName}\"}} {uptime:F3}\n");
        b.Append("# HELP refmsbench_fare_estimates_total Fare estimate requests\n# TYPE refmsbench_fare_estimates_total counter\n");
        foreach (var kv in Estimates)
            b.Append($"refmsbench_fare_estimates_total{{service=\"{serviceName}\",result=\"{kv.Key}\"}} {kv.Value}\n");
        b.Append("# HELP refmsbench_final_fares_total Final fare calculations\n# TYPE refmsbench_final_fares_total counter\n");
        foreach (var kv in Finals)
            b.Append($"refmsbench_final_fares_total{{service=\"{serviceName}\",result=\"{kv.Key}\"}} {kv.Value}\n");
        b.Append(Catalog.Render(serviceName));
        return b.ToString();
    }
}
