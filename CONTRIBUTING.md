# Contributing

This file is how to run Coldfront locally, how to test it, and how to deploy or release it.

Design rules live in [docs/architecture.md](docs/architecture.md). Field lists and Worker routes live in [docs/reference.md](docs/reference.md). Agent rules live in [AGENTS.md](AGENTS.md).

## Prerequisites

Install these tools before the first run:

- Rust stable, with rustfmt and clippy. `rust-toolchain.toml` selects that toolchain. Do not use a compiler older than 1.93. Current libcosmic rejects it.
- Node.js 26 (current LTS) and pnpm 12. `.nvmrc` and `packageManager` in `apps/coldfront-web` pin those. CI installs them with `pnpm/setup`.
- [`just`](https://github.com/casey/just). The root `justfile` is the entry point.

The applet also needs the system libraries from the `rust` job in `.github/workflows/ci.yml`. On Debian and Ubuntu that set includes Wayland, libxkbcommon, OpenSSL, fontconfig, FreeType, expat, Vulkan, libinput, gbm, udev, dbus, EGL, and GL.

## Web app

Run these commands from `apps/coldfront-web`:

```bash
cp .dev.vars.example .dev.vars
pnpm install
pnpm run dev
```

Open `http://localhost:5173`. Leave `MAPTILER_API_KEY` empty to show radar without streets. Leave `AIRNOW_API_KEY` empty to skip AirNow current observations (the AQI heatmap still renders, and the air panel keeps the Open-Meteo model). Leave `ATMOSPORE_API_KEY` empty to skip the pollen request; the Allergies tab then says the forecast is unavailable. `.dev.vars` and `.env` are gitignored. Do not commit them.

Other scripts in that package:

```bash
pnpm test
pnpm run lint
pnpm run typecheck
pnpm run build
pnpm run preview
pnpm test:e2e:install
pnpm test:e2e
```

`pnpm test` runs Vitest on `lib/**/*.test.ts` only. It does not boot the Worker.

`pnpm test:e2e` runs Playwright against the dev server with every API route mocked, so it needs no keys or network. Run `pnpm test:e2e:install` once to download Chromium. On Linux CI, use `pnpm exec playwright install --with-deps chromium` to install the browser libraries too.

Worker binding types are generated from `cloudflare.config.ts` into `.cloudflare/types/index.d.ts`. `pnpm run typecheck` runs `pnpm exec cf workers types --include-runtime false` first; dev and build also regenerate the file. `.cloudflare/` is gitignored; do not commit it.

## Applet

Run these commands from the repository root. `just applet` forwards to `apps/cosmic-coldfront/justfile`.

```bash
just applet build-release
just applet run
```

Run those as yourself. `just applet run` needs your Wayland session. `sudo` drops `~/.cargo/bin` from `PATH`, so root cannot run `cargo`.

Install and uninstall write under `/usr`. Build the release binary first. `install` depends on `build-release`, and `--no-deps` skips that rebuild so root only copies or deletes files:

```bash
just applet build-release
sudo just --justfile apps/cosmic-coldfront/justfile --no-deps install
```

```bash
sudo just --justfile apps/cosmic-coldfront/justfile --no-deps uninstall
```

`install` writes `/usr/bin/cosmic-coldfront`, the desktop file, the metainfo, and the icon. `uninstall` removes those four files. `sudo just applet install` rebuilds as root, fails to find `cargo`, and can leave `target/` owned by root.

The desktop file, metainfo, and icon are static files under `apps/cosmic-coldfront/resources`. Install does not generate them.

A saved ZIP, unit choice, MapTiler key, Atmospore key, and OSM toggle live in cosmic-config for app id `io.github.drmaas.CosmicColdfront`. The forecast and the day's pollen reading are memory only. Restart the applet and open the popup to load weather again. Set `ATMOSPORE_API_KEY` in the environment to override the saved key; without either key the Air & allergies view says the pollen forecast needs a key.

## Tests

From the repository root:

```bash
just test     # cargo test and the web unit tests
just check    # fmt, clippy -D warnings, tests, applet build, web lint, typecheck, test, and build
```

`cargo fmt` uses a line width of 100 (`rustfmt.toml`).

Shared behavior is locked by `fixtures/contract.json`. The Rust test is `crates/coldfront-core/tests/contract.rs`. The TypeScript test is `apps/coldfront-web/lib/contract.test.ts`. Both read the same JSON files under `fixtures/`.

When a shared rule changes, update the fixture and both tests in one change. `just test` must pass before you open a pull request.

CI on pull requests and on `main` runs web, e2e, rust, and secret-scan jobs. A push to `main` that passes those four then runs a deploy job in the same workflow. Manual deploys from your machine still work. CI does not build the Arch package.

## Deploy the web app

### From GitHub Actions

A push to `main` that passes web, e2e, rust, and gitleaks deploys the Worker. Pull requests and `workflow_dispatch` do not deploy. Set repository secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` first. Prefer an Account API token with Workers **Editor** scoped to Worker `coldfront` ([Workers roles](https://developers.cloudflare.com/workers/authorization/workers/)). Legacy Workers Scripts Edit still deploys today; no kill date yet. Then:

```bash
gh secret set CLOUDFLARE_API_TOKEN --repo drmaas/coldfront
gh secret set CLOUDFLARE_ACCOUNT_ID --repo drmaas/coldfront
```

`cf deploy` receives `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` from repository secrets. Do not hardcode `accountId` in `cloudflare.config.ts`. Keep the API token out of tracked files. The deploy job builds the web app with `cf build`, then runs `cf deploy --prebuilt`, same pattern as a second production build after the CI gate.

### From your machine

From `apps/coldfront-web`, copy `.dev.vars.example` to `.dev.vars` and `.env.example` to `.env`. Fill `CLOUDFLARE_ACCOUNT_ID` (and `CLOUDFLARE_API_TOKEN` if you skip `cf auth login`). `cf` reads the Cloudflare CLI vars from `.env`. Then:

```bash
pnpm exec cf workers secrets update MAPTILER_API_KEY --worker coldfront
pnpm exec cf workers secrets update AIRNOW_API_KEY --worker coldfront
pnpm exec cf workers secrets update ATMOSPORE_API_KEY --worker coldfront
pnpm exec cf build && pnpm exec cf deploy --prebuilt
```

Skip the MapTiler secret when the site should serve radar without a street map. The key is not in `cloudflare.config.ts`. A missing MapTiler secret must not fail the deploy. Worker secrets survive later deploys.

> [!WARNING]
> Do not put `MAPTILER_API_KEY`, `AIRNOW_API_KEY`, `ATMOSPORE_API_KEY`, `CLOUDFLARE_API_TOKEN`, or `CLOUDFLARE_ACCOUNT_ID` in source, `cloudflare.config.ts`, or any env file you commit.

`compatibilityDate` in `cloudflare.config.ts` is `2026-11-17`. Workers Logs are enabled. Traces are sampled at 1 percent. The Worker name is `coldfront`. Live URL: `https://coldfront.drmaas.workers.dev`.

## Release the applet

The Arch package release path runs when a `v*` tag is pushed. `.github/workflows/release-arch.yml` runs `scripts/check-version.sh` for that tag, builds `arch/PKGBUILD` in an `archlinux` container, and uploads `cosmic-coldfront-*.pkg.tar.zst` to the GitHub Release. Only a tag **push** publishes; `workflow_dispatch` never uploads to a release even if you select a tag ref. The same workflow also runs on pushes to `main` that touch the applet, workspace crates, or `arch/`, and on `workflow_dispatch`, to warm a shared Cargo cache; those runs skip version check and release upload but still produce an artifact.

Three values must match. The script strips the leading `v` and compares the rest:

- The git tag, for example `v0.2.0`
- `version` in `apps/cosmic-coldfront/Cargo.toml`
- `pkgver` in `arch/PKGBUILD`

`crates/coldfront-core` and `apps/coldfront-web/package.json` are not part of that check.

From a clean `main` that matches `origin/main`, run the release script. It bumps those two files and `Cargo.lock`, runs `just check`, commits, pushes `main`, pushes the `v*` tag, and watches the Arch release workflow:

```bash
scripts/release.sh minor          # or major, patch, or vX.Y.Z
# just release minor
```

Useful flags: `--dry-run` (print the plan only), `--yes` (no prompt), `--skip-check` (skip `just check`).

To verify versions without releasing:

```bash
scripts/check-version.sh vX.Y.Z
```

### Install a released Arch package

On Arch Linux, install the applet from a GitHub Release without building from source. The script downloads `cosmic-coldfront-*-x86_64.pkg.tar.zst` and runs `sudo pacman -U`:

```bash
scripts/install-applet.sh              # latest release
scripts/install-applet.sh 0.2.1        # or v0.2.1
# just install-applet
# just install-applet 0.2.1
```

Useful flags: `--dry-run` (print the plan only), `--yes` (no prompt; `pacman --noconfirm`). Needs `pacman` and `curl`. Uses `gh` when present; otherwise needs `python3` to parse release JSON. Restart the applet in the COSMIC panel after install.

> [!WARNING]
> Do not push a `v*` tag to try the workflow. The workflow publishes a GitHub Release.

To build the package by hand on Arch, from a checkout:

```bash
pkgver=$(sed -n 's/^pkgver=//p' arch/PKGBUILD)
git archive --prefix="coldfront-$pkgver/" -o arch/"coldfront-$pkgver.tar.gz" HEAD
(cd arch && makepkg -si)
```

The archive directory name is `coldfront-$pkgver`, not `cosmic-coldfront-$pkgver`. `sha256sums` is `SKIP` because CI substitutes an archive of the checkout.
