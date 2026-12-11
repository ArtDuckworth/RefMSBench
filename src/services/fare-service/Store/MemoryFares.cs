using System.Collections.Concurrent;

namespace RefMSBench.FareService;

public sealed class MemoryFares : IFares
{
    readonly ConcurrentDictionary<string, FareEstimate> _items = new();
    public Task<bool> Insert(FareEstimate fare) => Task.FromResult(_items.TryAdd(fare.FareEstimateId, fare));
    public Task<FareEstimate?> ById(string id) => Task.FromResult(_items.TryGetValue(id, out var f) ? f : null);
    public Task Delete(string id)
    {
        _items.TryRemove(id, out _);
        return Task.CompletedTask;
    }
}
