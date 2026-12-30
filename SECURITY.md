# Security Policy

## Scope

This project controls a local Rusted Warfare / RWPP game process. It is not designed to be exposed to a LAN or the public internet.

## Local HTTP authentication

- The Java extension binds only to IPv4 loopback (127.0.0.1).
- On first start it generates a 256-bit random shared HMAC key at `%USERPROFILE%\.rwpp-probe\probe.token` (Windows) or `~/.rwpp-probe/probe.token`.
- The MCP server verifies a server HMAC challenge and sends a one-time client HMAC proof. The shared key itself is never transmitted over HTTP.
- HTTP accepts GET only, requires the exact loopback Host, rejects browser Origin requests, and compares HMAC proofs in constant time and rejects reused or expired challenges.
- The `/cmd` and `/cmdlist` routes and their unused command-execution handlers are removed.
- If the token cannot be created or validated, the HTTP listener fails closed.
- The listener uses one explicit port, `RWPP_PROBE_PORT` (default 17999); it does not silently fall through to another port.

The game and MCP server must run as the same operating-system user. Do not commit, upload, or share the token file. On Windows, token file access inherits the ACL of the user's profile directory; review that ACL on shared or managed machines. Same-user malware remains outside this control's threat boundary because it can generally read the user's files and impersonate the MCP process.

## Privacy defaults

- Chat sender names and message contents are never written to probe logs.
- Keyboard events and cursor positions are not persisted by default.
- Optional diagnostic capture can be explicitly enabled with `RWPP_PROBE_RECORD_KEYS=1` and/or `RWPP_PROBE_RECORD_CURSOR=1`. These settings may capture sensitive activity; disable them on shared systems.

## Operational safety

- Do not expose the probe port through router port forwarding, a tunnel, a reverse proxy, or a LAN bind.
- Review game-changing MCP actions before allowing an autonomous agent to call them.
- Do not run downloaded or unreviewed maintenance scripts. The former external `rwpp-maintain.mjs` execution hook has been removed.
- PowerShell helper scripts are launched without `ExecutionPolicy Bypass`.
- MCP executable helper scripts and static docs are resolved only from the checked-out repository. `RWPP_PROBE_ROOT` can only redirect the records/data directory.

## Reporting

Please report security issues privately to the repository owner before publishing exploit details.
