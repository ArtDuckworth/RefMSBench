namespace RefMSBench.FareService;

public interface IFares
{
    Task<bool> Insert(FareEstimate fare);
    Task<FareEstimate?> ById(string id);
    Task Delete(string id);
}
