# Contributing

**This project does not accept pull requests.** PRs are closed automatically. Please do not spend time preparing one.

The reason is practical: tomo is a single-maintainer project with a tightly coupled desktop runtime, and reviewing external patches that touch the database schema, agent hook installation, or the update channel would cost more than it saves. The source is published so that users can audit it, build it, and fork it.

## What is welcome

- **Bug reports**: open an issue using the bug report template. Include the app version, your OS and version, the AI agent you use, and steps to reproduce.
- **Security problems**: do **not** open a public issue. Use GitHub's private vulnerability reporting — see [SECURITY.md](SECURITY.md).
- **Questions and feature discussion**: issues are fine for these too.
- **Forks**: you are free to fork and modify under the MIT License. Please rename the app and replace the brand assets — see [TRADEMARK.md](TRADEMARK.md).

## If you need a fix

You can:

1. open an issue describing the problem, or
2. fork the repository, make the change, and build it yourself. Build instructions are in the README.

Changes made in a fork do not need to be contributed back. If you find a general fix worth sharing, describe it in an issue — a diff or a link to your fork is useful context, but it will not be merged as a PR.
