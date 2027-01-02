# Contributing to Prumo

Thank you for your interest in contributing to Prumo.
This guide explains how to contribute effectively and consistently.

## You do not need to code to help

GitHub is public. Never post patient data, article text or unpublished results here.

- **Report a problem or suggest an idea.** In the app, open the user menu. No GitHub account needed.
- **Suggest an extraction template.** Tell us which one your field uses: in the app, open Settings, then About.
- **Fix wording.** If a text in the app or the documentation is unclear or wrong, report it and propose better words.
- **Cite prumo.** The app's About section and GitHub's "Cite this repository" give the citation.

## Submitting issues

Before opening a new issue, search existing issues and discussions to avoid duplicates.
When reporting a bug, include:

- Steps to reproduce
- Expected behavior and actual behavior
- Environment details (OS, browser, Node/Python versions)
- Logs and screenshots when applicable

## Development setup

### Requirements

- Node.js 24+
- Python 3.11+
- Docker Desktop
- Supabase CLI

### Local setup

1. Clone the repository.
2. Run `make setup`.
3. Configure `.env` and `backend/.env`.
4. Run `make start`.

The app is available at:

- Frontend: `http://localhost:8080`
- Backend: `http://localhost:8000`

## Coding guidelines

- Add or update tests for feature and bug-fix changes.
- Keep TypeScript strict and avoid `any` whenever possible.
- Follow existing linting and formatting rules.
- Keep PRs focused and small when feasible.

## Pull request process

1. Fork the repository and create a topic branch from `dev`.
2. Implement the change and add/update tests.
3. Run local checks (`npm run lint`, `npm run test`).
4. Open a PR against `dev` (squash-merged) with a clear description and linked issue.
5. Address review feedback until approval.

## Code of conduct

By participating, you agree to follow [`CODE_OF_CONDUCT.md`](./CODE_OF_CONDUCT.md).

## Commit message conventions

We use [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/):

- `feat:` — new feature
- `fix:` — bug fix
- `docs:` — documentation only
- `chore:` — tooling, deps, repo housekeeping
- `test:` — adding or refactoring tests
- `ci:` — CI configuration
- `refactor:` — refactor without behaviour change
- `perf:` — performance improvement

Scope (optional): `feat(extraction): …`, `fix(worker): …`, `docs(adr): …`.

Body / footer should explain **why**, not what. Mention the affected
spec or ADR when relevant (`Refs: docs/adr/0003-…`).
