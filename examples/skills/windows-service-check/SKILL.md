---
name: windows-service-check
description: Find out why a Windows service stopped or doesn't start. Use when the user mentions a stopped service or a failed service start.
---
# Windows service check
1. Ask for the service name if it is missing.
2. Read the service's state, start type and account.
3. Read the Service Control Manager events of the last 24 hours in the System log.
4. Name the cause with its evidence, then the fix as text. Don't restart the service.
