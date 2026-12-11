using System.Net.Mail;

namespace RefMSBench.IdentityService;

internal sealed record Registration(string Email, string Password, string Role)
{
    const int MinPasswordLength = 12;

    public static string NormalizeEmail(string email) => email.Trim().ToLowerInvariant();

    public static Registration? Parse(string? email, string? password, string? role, out string error)
    {
        if (email is null || password is null || role is null)
            error = "email, password, and role are required";
        else if (password.Length < MinPasswordLength)
            error = $"password must be at least {MinPasswordLength} characters";
        else if (role is not ("passenger" or "driver"))
            error = "role must be passenger or driver";
        else
        {
            var normalized = NormalizeEmail(email);
            if (MailAddress.TryCreate(normalized, out var address) && address.Address == normalized)
            {
                error = "";
                return new Registration(normalized, password, role);
            }
            error = "email must be a valid address";
        }
        return null;
    }
}
