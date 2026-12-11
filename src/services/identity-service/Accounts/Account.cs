using System.Security.Cryptography;

namespace RefMSBench.IdentityService;

public sealed record Account(string UserId, string Email, string PasswordHash, string Role, string Status)
{
    const int UserIdEntropyBytes = 6;

    public static string NewId(string role)
    {
        var prefix = role == "driver" ? "drv_" : role == "admin" ? "adm_" : "psg_";
        return prefix + Convert.ToHexString(RandomNumberGenerator.GetBytes(UserIdEntropyBytes)).ToLowerInvariant();
    }
}
