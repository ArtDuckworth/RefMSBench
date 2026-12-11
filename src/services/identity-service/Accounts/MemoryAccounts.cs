namespace RefMSBench.IdentityService;

// Both indexes form one store transaction, just as the database constraints do.
public sealed class MemoryAccounts : IAccounts
{
    readonly object _gate = new();
    readonly Dictionary<string, Account> _byEmail = new(StringComparer.OrdinalIgnoreCase);
    readonly Dictionary<string, Account> _byId = new();

    public Task<Account?> ByEmail(string email)
    {
        lock (_gate) return Task.FromResult(_byEmail.GetValueOrDefault(email.Trim()));
    }

    public Task<Account?> ById(string id)
    {
        lock (_gate) return Task.FromResult(_byId.GetValueOrDefault(id));
    }

    public Task<bool> Insert(Account account)
    {
        lock (_gate)
        {
            var normalized = account with { Email = account.Email.Trim().ToLowerInvariant() };
            if (_byEmail.ContainsKey(normalized.Email) || _byId.ContainsKey(normalized.UserId))
                return Task.FromResult(false);
            _byEmail.Add(normalized.Email, normalized);
            _byId.Add(normalized.UserId, normalized);
            return Task.FromResult(true);
        }
    }
}
