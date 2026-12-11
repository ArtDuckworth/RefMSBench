using System.Globalization;
using System.Net;
using System.Text;
using System.Text.Json;
using System.Threading.Channels;

namespace RefMSBench.Telemetry;

// The capacity covers queued and active exports. Export failure must not block
// application requests or grow memory without bound when the collector stalls.
public sealed class OtlpExporter
{
    readonly Channel<(string Url, string Payload)> _queue;
    readonly SemaphoreSlim _slots;
    readonly CancellationTokenSource _stop = new();
    readonly HttpClient _client = new(new HttpClientHandler { AllowAutoRedirect = false });
    readonly TimeSpan _timeout;
    readonly Action<string> _failure;
    readonly Task[] _workers;
    int _pending;
    int _closing;
    public int Pending => Volatile.Read(ref _pending);

    public OtlpExporter(Action<string> failure, int capacity = 256, int concurrency = 8, TimeSpan? timeout = null)
    {
        ArgumentOutOfRangeException.ThrowIfLessThan(capacity, 1);
        ArgumentOutOfRangeException.ThrowIfLessThan(concurrency, 1);
        _failure = failure;
        _slots = new SemaphoreSlim(capacity, capacity);
        _queue = Channel.CreateBounded<(string, string)>(capacity);
        _timeout = timeout ?? TimeSpan.FromSeconds(2);
        _workers = Enumerable.Range(0, concurrency).Select(_ => Work()).ToArray();
    }

    public void Send(string url, string payload)
    {
        if (Volatile.Read(ref _closing) != 0) { _failure("shutdown"); return; }
        if (!_slots.Wait(0)) { _failure("queue_full"); return; }
        Interlocked.Increment(ref _pending);
        if (_queue.Writer.TryWrite((url, payload))) return;
        Release();
        _failure("shutdown");
    }

    public async Task<bool> Flush(TimeSpan budget)
    {
        Interlocked.Exchange(ref _closing, 1);
        _queue.Writer.TryComplete();
        var all = Task.WhenAll(_workers);
        try { await all.WaitAsync(budget); }
        catch (TimeoutException)
        {
            _stop.Cancel();
            // HTTP cancellation is cooperative; never wait indefinitely at exit.
            await Task.WhenAny(all, Task.Delay(TimeSpan.FromSeconds(1)));
        }
        return Pending == 0;
    }

    async Task Work()
    {
        await foreach (var job in _queue.Reader.ReadAllAsync())
        {
            try
            {
                if (_stop.IsCancellationRequested) _failure("shutdown");
                else await Transmit(job.Url, job.Payload);
            }
            finally { Release(); }
        }
    }

    void Release()
    {
        Interlocked.Decrement(ref _pending);
        _slots.Release();
    }

    async Task Transmit(string url, string payload)
    {
        var reason = "transport";
        for (var attempt = 0; attempt < 3; attempt++)
        {
            try
            {
                using var deadline = CancellationTokenSource.CreateLinkedTokenSource(_stop.Token);
                deadline.CancelAfter(_timeout);
                using var request = new HttpRequestMessage(HttpMethod.Post, url)
                { Content = new StringContent(payload, Encoding.UTF8, "application/json") };
                using var response = await _client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, deadline.Token);
                if (response.StatusCode == HttpStatusCode.OK)
                {
                    var failure = await ReadResult(response.Content, deadline.Token);
                    if (failure is not null) _failure(_stop.IsCancellationRequested ? "shutdown" : failure);
                    return;
                }
                var status = (int)response.StatusCode;
                reason = "status_" + status;
                if (status is not (408 or 429 or 502 or 503 or 504)) break;
            }
            catch (Exception ex) when (ex is HttpRequestException or OperationCanceledException or UriFormatException or InvalidOperationException)
            {
                reason = _stop.IsCancellationRequested ? "shutdown" : "transport";
            }
            if (_stop.IsCancellationRequested) break;
            if (attempt < 2)
            {
                try { await Task.Delay(50 * (1 << attempt), _stop.Token); }
                catch (OperationCanceledException) { reason = "shutdown"; break; }
            }
        }
        _failure(reason);
    }

    static async Task<string?> ReadResult(HttpContent content, CancellationToken cancellation)
    {
        try
        {
            await content.LoadIntoBufferAsync(65536, cancellation);
            return ResponseFailure(await content.ReadAsStringAsync(cancellation));
        }
        catch (Exception ex) when (ex is HttpRequestException or OperationCanceledException)
        {
            return "invalid_response";
        }
    }

    static string? ResponseFailure(string body)
    {
        try
        {
            using var document = JsonDocument.Parse(body);
            var root = document.RootElement;
            if (root.ValueKind != JsonValueKind.Object) return "invalid_response";
            if (!root.TryGetProperty("partialSuccess", out var partial)) return null;
            if (partial.ValueKind != JsonValueKind.Object) return "invalid_response";
            if (!partial.TryGetProperty("rejectedSpans", out var value)) return null;
            var text = value.ValueKind == JsonValueKind.String ? value.GetString() : value.GetRawText();
            if (!long.TryParse(text, NumberStyles.None, CultureInfo.InvariantCulture, out var rejected)) return "invalid_response";
            return rejected > 0 ? "partial_success" : null;
        }
        catch (JsonException) { return "invalid_response"; }
    }
}
