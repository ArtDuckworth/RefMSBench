namespace RefMSBench.IdentityService;

public interface IAccounts
{
    Task<Account?> ByEmail(string email);
    Task<Account?> ById(string id);
    Task<bool> Insert(Account account);
}
