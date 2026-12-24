# AGENTS.md

Guidance for AI coding agents (Claude, Codex, Cursor, etc.) working in this repo.

## What this is

Sunce Wallet: a Stellar wallet (multisig, custom assets, SEP-7/10, WalletConnect). One React + TypeScript web app, wrapped for:

- **Web/PWA** — `index.html`, built by Vite.
- **Desktop** — `electron/` (Linux, Windows, macOS), built with electron-builder (`electron-build.yml`).
- **Mobile** — `cordova/` (Android, iOS), uses `index.{dev,prod}-{android,ios}.html`.

Platform is chosen at build time via `VITE_PLATFORM` (`android` | `ios` | `linux` | `darwin` | `windows`; unset = web).

## Commands

Node 22 (CI uses 22). Java 19 for Android (`.java-version`).

```bash
npm ci
npm run dev:web      # Vite dev server on :3000 (browser)
npm run dev          # Electron + Vite
npm run test:unit    # vitest
npm run test:e2e     # Playwright: the production web build in Chrome against fake Horizon servers. Takes a file name
npm run check        # type and lint errors that are not in scripts/check-baseline.json
npm run build:web    # production web build, then post-build checks
npm run storybook    # component stories on :9001
```

Run all three before finishing. Do not use `npm test`: its type check already fails on `master`, and its lint step checks no files. Unit tests use Vitest and sit next to the code as `src/**/*.test.ts`; run one with `npx vitest run <path>`. Mock modules with `vi.mock("~Feature/...")`. Tests run in Node; there is no DOM environment installed. `scripts/stellar-toml.test.ts` checks the production bundle, so it needs `dist/` and runs from `postbuild:web`, not `test:unit`.

End-to-end tests are in `e2e/` and need Google Chrome. `startApp` and `horizon` from `e2e/app.ts` start the app and control the fake servers, see `e2e/harness.spec.ts` for examples. No other host can be reached from them.

## Layout

- `src/<Feature>/{components,hooks,lib,stories}` — feature modules (Account, Payment, Trading, ManageSigners, WalletConnect, TransferService, ...). Put pure logic in `lib/` so it can be unit-tested without a DOM.
- `src/Generic/` — shared components, hooks (`useHorizon`, `useLiveAccountData*`, `useNetWorker`, ...) and libs (balances, stellar, multisig, routes). Check here before writing a helper.
- `src/Layout/` — layout primitives (`Box`, `Section`, `List`, ...). UI is Material UI v4 (`@material-ui/core`).
- `src/App/` — bootstrap, routes (`routes.ts`), theme, contexts, i18n setup.
- `src/Workers/` — web workers (via `threads`) that talk to Horizon/Stellar; the UI calls them through `useNetWorker`.
- `src/Platform/` — platform adapters. `ipc.ts` dynamically picks `ipc/{electron,cordova,web}.ts`; same for key store, bio-auth, clipboard, etc. Any platform-specific feature needs all three implementations.
- `shared/` — IPC message types and global `.d.ts` shared with Electron. `src/shared` is a **symlink** to `../shared`; edit `shared/`.
- `electron/src/` — Electron main process (compiled to `electron/lib/`, git-ignored).
- `cordova/` — Cordova project with its own `package.json`, plugins and hooks.
- `i18n/` — translations. `i18n/locales/<lang>/*.json`; English (`en`) is the reference. Every user-visible string goes through `react-i18next` (`t("...")`). When adding a key, add it to `en` at minimum; other locales fall back to English.
- `doc/` — design notes for in-progress features.

## Conventions

- Imports: `~Feature/...` aliases `src/Feature/...`. Bare type imports resolve into `shared/types/`.
- Prettier: 120 cols, no semicolons, no trailing commas (`.prettierrc`).
- ESLint (`.eslintrc.json`): no `console` in `src`, `react-hooks/exhaustive-deps` is an error, one class per file, `prefer-const`, `eqeqeq` (smart).
- React 16 with classic JSX runtime: files with JSX must `import React from "react"`.
- Amounts: use `big.js`, never JS floats, for money.
- Commits: Conventional Commits (`fix: ...`, `feat: ...`, `test: ...`, `build: ...`, `ci: ...`, `chore(deps): ...`), imperative, lower-case.
- Branch `master` is the default and the PR target. `origin` is `SunceWallet/sunce`.

## Gotchas

- `@stellar/stellar-sdk` is aliased in `vite.config.ts` to its modular browser entry so the `toml` override in `package.json` applies. Keep it that way; `scripts/stellar-toml.test.ts` verifies the built bundle.
- `eventsource` is aliased to `src/Platform/eventsource.cjs`.
- Secret keys live in the platform key store (`src/Platform/key-store.ts`); never log, persist elsewhere, or send them off-device.
- Don't edit generated/vendored output: `dist/`, `electron/lib/`, `cordova/platforms/`, `cordova/plugins/`, `storybook-static/`, `web/dist/`. `cordova/www` is a symlink to `../dist`.
- `cordova/config.xml` is git-ignored and generated; edit `cordova/config/config.template` instead.
- `.gitlab-ci.yml` is legacy; real CI is `.github/workflows/` (build, deploy, android, iOS/TestFlight, OSV scan).
