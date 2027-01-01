# Contributing

Fixes, ideas and questions are welcome. Open an [issue](https://github.com/WebEferen/maxelle/issues) for a problem or a larger idea, so we can agree on it before you write much code. For something small, send a pull request right away. Never put keys, passwords or private conversations in either.

What you send in is published under the [MIT License](LICENSE), like the rest of the code.

## Start

You need Node.js 24 or newer.

```sh
npm ci
npm run preview
```

Open <http://127.0.0.1:4173>. The browser preview keeps its data in IndexedDB. Models, dictation, notifications and live integrations need the desktop app.

## Build the desktop app

Install Rust 1.92 or newer and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your system, then:

```sh
cargo install tauri-cli --version "^2" --locked
npm ci
npm run runtime:prepare
npm run desktop
```

Only one copy of the desktop app runs for a user. A second launch, including a development build while the installed app is open, focuses the window that is already running. Both share the same data folder and the runtime port `127.0.0.1:47831`.

`npm run bundle` builds an installer for the machine you are on. [GitHub Actions](.github/workflows/desktop.yml) builds a DMG for Apple silicon, an EXE installer for Windows x64 and a DEB for Linux x64. Builds without a publisher certificate are for testing: macOS will ask you to confirm opening one.

[Releases](.github/workflows/release.yml) are set to go out every Monday from `main` when something changed, with a changelog made from the commits. End a commit message with `Changelog: <words for people who use the app>` to say it better there, or with `Changelog: skip` to leave it out. To write the changelog of one version by hand, add `docs/releases/<version>.md`: it replaces the list made from the commits, and commits after its last change are added below it. Releases need the signing keys in the repository secrets.

## Run the phone app

The iPhone and Android app is in [`apps/mobile`](apps/mobile). Its database is encrypted with SQLCipher, so your data needs a development build (Xcode or Android Studio). Expo Go is fine for a look around:

```sh
npm ci
npm run ios -w @maxelle/mobile       # or: npm run android -w @maxelle/mobile
npm run web -w @maxelle/mobile       # a preview in the browser: not encrypted, no reminders
```

`npm test` covers its logic and renders its screens. Signing in uses the addresses and the public key in [`packages/sync/cloud.ts`](packages/sync/cloud.ts).

### Payments

A local or preview server takes only a Stripe test key: a live one is refused outside production. Keep the test key in `.env.local`, which Git ignores, and name the accounts that may pay in `BILLING_TESTERS`. `node scripts/stripe-setup.ts` creates the products, prices and portal in the mode of the key it gets. In production everybody can buy only once `BILLING_OPEN=1` is set.

## Before you send a change

```sh
npm run check          # types, lint, formatting
npm test
npm run build:web
npm run build:landing
cargo test --locked --manifest-path apps/desktop/src-tauri/Cargo.toml   # after runtime:prepare
```

[Walks through the whole app](tests/e2e/README.md) run in WebKit with `npm run test:e2e` and `npm run test:visual`.

## Where things are

| Path                                                                                               | What lives there                                                |
| -------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| [`apps/desktop`](apps/desktop)                                                                     | The Tauri app: TypeScript interface, typed bridge and Rust host |
| [`docs/linux.md`](docs/linux.md)                                                                   | Installing the Linux package and unlocking the credential store |
| [`apps/landing`](apps/landing)                                                                     | The website (`npm run preview:landing`)                         |
| [`apps/mobile`](apps/mobile)                                                                       | The Expo app for iPhone and Android                             |
| [`packages/sync`](packages/sync)                                                                   | Encrypted syncing: merging, sealing and the service             |
| [`packages/core`](packages/core)                                                                   | Workspace data and pure state changes                           |
| [`packages/design-system`](packages/design-system)                                                 | Glass surfaces, controls and icons                              |
| [`packages/providers`](packages/providers)                                                         | Model adapters                                                  |
| [`packages/control`](packages/control)                                                             | Browser and computer control, and the rules for asking first    |
| [`packages/cloud-computer`](packages/cloud-computer)                                               | The program that runs on the cloud computer                     |
| [`packages/integrations`](packages/integrations/README.md), [`packages/runtime`](packages/runtime) | MCP, webhooks and the local service                             |
| [`vendor`](vendor)                                                                                 | The routine engine as a versioned WebAssembly package           |

Every build, including one from a fork, uses the engine package in `vendor`. Its source is private and there is no substitute for it, so the app does not build without that file.

[Architecture](docs/architecture.md) explains storage, trust boundaries and how the app decides to act.
