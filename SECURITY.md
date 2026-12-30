# Security Policy

## Scope

This project controls a local Rusted Warfare / RWPP game process. It is not designed to be exposed to a LAN or the public internet.

## Local HTTP authentication

- The Java extension binds only to IPv4 loopback (127.0.0.1).
- On first start it generates a 256-bit random Bearer token at `%USERPROFILE%\\.rwpp-probe\\probe.token` (Windows) or `~/.rwpp-probe/probe.token`.
- The MCP server reads the same token and sends it in the Authorization header.
- HTTP accepts GET only, requires the exact loopback Host, rejects browser Origin requests, and compares the token in constant time.
- The `/cmd` and `/cmdlist` routes are not exposed.
- If the token cannot be created or validated, the HTTP listener fails closed.

The game and MCP server must run as the same operating-system user. Do not commit, upload, or share the token file. Same-user malware remains outside this control's threat boundary because it can generally read the user's files and impersonate the MCP process.

## Privacy defaults

- Chat sender names and message contents are never written to probe logs.
- Keyboard events and cursor positions are not persisted by default.
- Optional diagnostic capture can be explicitly enabled with `RWPP_PROBE_RECORD_KEYS=1` and/or `RWPP_PROBE_RECORD_CURSOR=1`. These settings may capture sensitive activity; disable them on shared systems.

## Operational safety

- Do not expose the probe port through router port forwarding, a tunnel, a reverse proxy, or a LAN bind.
- Review game-changing MCP actions before allowing an autonomous agent to call them.
- Do not run downloaded or unreviewed maintenance scripts. The former external `rwpp-maintain.mjs` execution hook has been removed.
- PowerShell helper scripts are launched without `ExecutionPolicy Bypass`.

## Reporting

Please report security issues privately to the repository owner before publishing exploit details.
