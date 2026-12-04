# Contributing

Issues and pull requests are welcome. Before a pull request:

1. Read [`AGENTS.md`](AGENTS.md): the rules there apply to every change, by people and agents
   alike.
2. Open an issue first for anything that changes what the proxy accepts or forwards, or adds a
   platform.
3. Run `pnpm check`, and `pnpm test:e2e` (needs Docker and Bun) if you touched an adapter.

Commit messages follow [Conventional Commits](https://www.conventionalcommits.org).
