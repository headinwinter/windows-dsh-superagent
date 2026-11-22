// A minimal `env` for Windows.
//
// Why this exists: dsh-superagent probes account CLIs as `env PATH=... gh api user`, and a git
// credential helper is invoked the same way. Windows has no `env`, and Git for Windows' own
// `env.exe` cannot simply be copied onto PATH because it needs the MSYS DLL directory beside it.
// This is a self-contained reimplementation of just the parts the plugin uses:
//
//   env VAR=value VAR2=value program arg1 arg2 ...
//
// Build (no SDK needed, csc ships with .NET Framework 4.x):
//   %WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe /nologo /target:exe /out:env.exe env-shim.cs
//
// Install: copy env.exe to a directory already on PATH, for example Git's `cmd` directory.

using System;
using System.Diagnostics;
using System.Text;

class EnvShim
{
    static int Main(string[] args)
    {
        // Leading NAME=value arguments become environment variables for the child.
        int i = 0;
        while (i < args.Length && args[i].IndexOf('=') > 0)
        {
            int eq = args[i].IndexOf('=');
            Environment.SetEnvironmentVariable(args[i].Substring(0, eq), args[i].Substring(eq + 1));
            i++;
        }
        if (i >= args.Length)
        {
            Console.Error.WriteLine("usage: env [NAME=value ...] program [args ...]");
            return 1;
        }

        var psi = new ProcessStartInfo();
        psi.FileName = args[i];
        psi.UseShellExecute = false;
        // The caller may pass a `//?/`-style working directory that .NET refuses; pin a sane one.
        psi.WorkingDirectory = Environment.GetEnvironmentVariable("USERPROFILE") ?? "C:\\";

        var sb = new StringBuilder();
        for (int j = i + 1; j < args.Length; j++)
        {
            if (sb.Length > 0) sb.Append(' ');
            sb.Append(Quote(args[j]));
        }
        psi.Arguments = sb.ToString();

        try
        {
            using (var p = Process.Start(psi))
            {
                p.WaitForExit();
                return p.ExitCode;
            }
        }
        catch (Exception error)
        {
            Console.Error.WriteLine("env: " + error.Message);
            return 127;
        }
    }

    /// <summary>Quotes one argument the way the Microsoft C runtime parses a command line.</summary>
    static string Quote(string arg)
    {
        if (arg.Length > 0 && arg.IndexOfAny(new[] { ' ', '\t', '\n', '\r', '"' }) < 0) return arg;
        var sb = new StringBuilder("\"");
        int backslashes = 0;
        foreach (char c in arg)
        {
            if (c == '\\') { backslashes++; continue; }
            if (c == '"')
            {
                sb.Append('\\', backslashes * 2 + 1);
                sb.Append('"');
                backslashes = 0;
                continue;
            }
            sb.Append('\\', backslashes);
            backslashes = 0;
            sb.Append(c);
        }
        sb.Append('\\', backslashes * 2);
        sb.Append('"');
        return sb.ToString();
    }
}