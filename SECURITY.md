# Security Policy

## Reporting a vulnerability

Please **do not open a public issue** for security problems.

Use GitHub's private vulnerability reporting: open the repository's **Security** tab → **Report a vulnerability**. This creates a private advisory visible only to the maintainer.

Please include:

- affected version (shown in the app's Settings page)
- a description of the issue and its impact
- reproduction steps or a proof of concept, if available

You can expect an initial response within 7 days. Once a fix is ready, the advisory will be published with credit unless you prefer to stay anonymous.

## Scope

tomo is a local-first desktop app. The areas most worth reviewing:

- the local HTTP hook server (`electron/src/server.ts`): random port + token authentication, request validation
- the generated forwarder (`tomo-forwarder.cjs`) and plugin sources written into agent config directories
- IPC between the main process and renderer/preload contexts
- the custom `tomo-res://` protocol and path handling
- ZIP import and extraction of character packages
- dependency and update integrity (electron-updater `sha512` verification)

## Out of scope

- vulnerabilities requiring an already-compromised local machine or administrator privileges
- denial of service through the user's own model provider credentials or quota
- issues in third-party agents, model providers, or the official market service (report those upstream)
- SmartScreen or Gatekeeper warnings caused by the unsigned/ad-hoc builds (see the README)

## Supported versions

Only the latest release receives security fixes.
