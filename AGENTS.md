# Neux — Agent Guide

Neux is a lightweight, dependency-free frontend library for building dynamic UIs with declarative elements and reactive signals. This guide is for working on Neux itself; `SKILL.md` is for building apps with it.

## Tech Stack

- TypeScript 6+ (strict); runs in browsers, Node.js is for development only
- Vite for the ESM and UMD bundles, targeting ES2020 to match `browserslist` (`tsc` targets ES2021)
- `node:test` with `tsx` and jsdom for tests
- Prettier (default config) and TypeDoc (HTML and Markdown)

## Structure

```
src/          # Source with co-located tests
  signal.ts   #   signal(), effect(), untrack()
  render.ts   #   render(): elements, bindings, children diff, lifecycle events
  i18n.ts     #   i18n()
  helpers.ts  #   Internal utilities, not exported from the package
  index.ts    #   Package entry point
dist/         # Build output (generated, not in git)
docs/         # TypeDoc output (generated, not in git)
AGENTS.md     # This guide
CHANGELOG.md  # Project changelog
README.md     # User documentation, also the start page of the generated docs
SKILL.md      # Skill for AI agents that use Neux, published with the package
```

## Commands

| Command             | Does                                                                               |
| ------------------- | ---------------------------------------------------------------------------------- |
| `npm install`       | Install dev dependencies                                                           |
| `npm run typecheck` | Type-check the source, tests, and config                                           |
| `npm test`          | Run the tests with coverage; fails below 95% branch coverage                       |
| `npm run format`    | Format the source, docs, and config with Prettier                                  |
| `npm run build`     | Build the bundles and type declarations, then check `dist/` against `browserslist` |
| `npm run docs`      | Generate `docs/`, including `docs/llms.txt` (the README plus the module index)     |

Run one test file with `node --import tsx --test src/signal.test.ts`.

## Conventions

- **Simple and minimal**: every byte ships to the browser, so choose the smallest correct solution and avoid speculative abstractions.
- **Naming**: `camelCase` for variables and functions, `PascalCase` for types, `UPPER_SNAKE_CASE` for module constants.
- **TypeDoc on all exports**: concise prose, with `@param`, `@returns`, and `@throws` as needed.
- **Comments**: start each module with a summary (a TypeDoc `@module` block in public modules, a `//` line in internal ones). Internal functions and types may have a short doc comment. All other comments explain _why_ (quirks, non-obvious ordering, fail-closed rules), never _what_: if code needs that, simplify it. No banners or change history.

## Getter Cache

A signal getter is computed once per **update pass** (`inPass()` in `helpers.ts`: a trigger, an effect run, a `render()`, a `refresh`), so that many bindings can share one lookup. Keep these rules when changing `signal.ts` or `render.ts`:

- The cache lives on the subscribers of the getter's key and goes with the last one. Only tracked reads use it: event handlers and `untrack()` always compute.
- A value never outlives its pass, as getters may read plain data. A write to a property the getter read drops it at once; `refresh` starts a new pass (`PASS.id++`), even inside another one.
- Every reader gets its own copy of an array, but not of a returned signal list, which must stay reactive.
- Never cached: DOM nodes and arrays that hold them (a node has one place in the document), arrays with extra keys or holes (a copy would lose them), getters that throw, and reads through an object that inherits from the signal.
- Writes made by a getter count as the reading effect's own, or the effect would re-run forever.
- Not handled, but documented in `README.md` and `SKILL.md`: changing a returned object, a getter that must give a new or single-use value on every read, and plain data changed within a pass.

## Testing

- Put tests next to the source (`src/**/*.test.ts`) and structure them as **Arrange → Act → Assert**.
- Each test covers a distinct behavior or branch. Do not repeat assertions made elsewhere, or test the same path with trivially different inputs.
- Use only Node built-ins (`node:test`, `node:assert/strict`, always with the `node:` prefix) and jsdom for the DOM; no other test libraries.

## Changelog, Commits, and Releases

- Add user-facing changes to `CHANGELOG.md` under `[Unreleased]`, following [Keep a Changelog](https://keepachangelog.com/en/1.1.0/): `Added`, `Changed`, `Deprecated`, `Removed`, `Fixed`, or `Security`.
- Do NOT create git commits unless explicitly asked. Use Conventional Commits, `<type>: <description>`, with the type `feat`, `fix`, `docs`, `refactor` (no change in behavior), `test`, or `chore` (tooling, dependencies, configuration).
- Releases follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html): bump the version with `npm version [major|minor|patch]`.

## Dev Checklist

1. Edit the source and add or update its tests
2. For public API changes, update TypeDoc, `README.md`, and `SKILL.md`
3. Update `CHANGELOG.md`
4. Run `npm run typecheck`: neither the tests nor the build check the types in test files
5. Run `npm test`
6. Run `npm run format`, and review comments for grammar and spelling
7. Run `npm run build`
8. Check for oversights, regressions, and missed requirements
