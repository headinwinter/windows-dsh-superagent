// A shim that forwards to a real executable, optionally injecting environment variables.
//
// Why this exists: DSH launches plugins with Node's child_process, which on Windows cannot execute
// a `.cmd` or a `#!/bin/sh` script -- it fails with EINVAL. A dsh-superagent Source is configured
// with "a command name or absolute path"; pointing that at a `.cmd` wrapper therefore breaks at
// runtime. This shim is a real `.exe`, so the plugin can spawn it, and it forwards to the real CLI
// while pinning that CLI's own configuration directory.
//
// Each shim is configured by two files beside the executable, both UTF-8:
//
//   <name>.target    first line: absolute path of the executable to run
//   <name>.env       optional, one KEY=VALUE per line; set in the child environment
//
// Example (shown in windows/build-wrappers.ps1):
//   gh-agent.target  ->  C:\Users\me\.local\bin\gh.exe
//   gh-agent.env     ->  GH_CONFIG_DIR=C:\Users\me\.config\gh-agent
//
// Build:
//   %WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe /nologo /target:exe /out:gh-agent.exe cli-wrapper.cs

using System;
using System.Diagnostics;
using System.IO;
using System.Text;

class CliWrapper
{
    static int Main(string[] args)
    {
        var exe = Process.GetCurrentProcess().MainModule.FileName;
        var baseName = Path.Combine(Path.GetDirectoryName(exe) ?? ".", Path.GetFileNameWithoutExtension(exe));
        var targetFile = baseName + ".target";
        if (!File.Exists(targetFile))
        {
            Console.Error.WriteLine("missing " + targetFile);
            return 127;
        }
        var target = File.ReadAllLines(targetFile, Encoding.UTF8)[0].Trim();
        if (target.Length == 0)
        {
            Console.Error.WriteLine("empty " + targetFile);
            return 127;
        }

        var envFile = baseName + ".env";
        if (File.Exists(envFile))
        {
            foreach (var raw in File.ReadAllLines(envFile, Encoding.UTF8))
            {
                var line = raw.Trim();
                if (line.Length == 0 || line.StartsWith("#")) continue;
                var eq = line.IndexOf('=');
                if (eq <= 0) continue;
                Environment.SetEnvironmentVariable(line.Substring(0, eq).Trim(), line.Substring(eq + 1));
            }
        }

        var psi = new ProcessStartInfo();
        psi.FileName = target;
        psi.UseShellExecute = false;
        // A `//?/`-style caller working directory is rejected by .NET; the target does not depend on it.
        psi.WorkingDirectory = Environment.GetEnvironmentVariable("USERPROFILE") ?? "C:\\";

        var sb = new StringBuilder();
        foreach (var arg in args)
        {
            if (sb.Length > 0) sb.Append(' ');
            sb.Append(Quote(arg));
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
            Console.Error.WriteLine("running " + target + " failed: " + error.Message);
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
