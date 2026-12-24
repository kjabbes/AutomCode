---
name: windows-service-check
description: Find out why a Windows service stopped or doesn't start. Use when the user mentions a stopped service or a failed service start.
---
# Windows service check
1. If the user names no service, or asks for all, list the automatic services that aren't running. An ExitCode other than 0 and 1077 is a problem.
2. For a named service, and for each one with a problem, read its state, start type, account and ExitCode.
3. Read the errors of the Service Control Manager from the last 7 days in the System log. For several services, read them all at once, without a filter by name.
4. If the named service is running and the log has no error about it, say so and stop there.
5. Name the cause in the words of Windows: the meaning of the ExitCode, or the error in the log. If they don't explain it, say so instead of guessing. Then give the fix as text. For several services, use a table of the stopped ones: name, ExitCode, cause. Don't restart any service.
