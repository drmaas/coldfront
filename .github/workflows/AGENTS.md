# AGENTS.md

Rules for `.github/workflows`. Also follow the repository [AGENTS.md](../../AGENTS.md). Release steps for people are in [CONTRIBUTING.md](../../CONTRIBUTING.md).

## When to use

Use this file when you add or edit a GitHub Actions workflow.

## When not to use

Do not put product behavior here.

## Workflows

`ci.yml` runs on pull requests, pushes to `main`, and `workflow_dispatch`. It has five jobs.

- `web` and `e2e` use `pnpm/setup@v3` in `apps/coldfront-web` with Node LTS, store cache, and a frozen lockfile. `web` order is install, lint, typecheck (which generates Worker types), test, build.
- `e2e` caches `~/.cache/ms-playwright` by the `package.json` Playwright version, applies the Ubuntu apt mirror rewrite, installs Chromium with `pnpm exec playwright install --with-deps chromium`, then runs `pnpm test:e2e`. The suite mocks every API route and needs no secrets or network beyond the browser download.
- `rust` installs the COSMIC build libraries, then runs fmt, `cargo clippy --all-targets --locked -- -D warnings`, and `cargo test --workspace --locked`. Do not add a separate applet `cargo build` after those steps; clippy and tests already compile the workspace.
- `secrets` runs gitleaks `v8.30.1` with `--redact`. Checkout uses `fetch-depth: 0`.
- `deploy` needs `web`, `e2e`, `rust`, and `secrets`. It runs only when `github.event_name == 'push'` and the ref is `main`. It rebuilds the web app with `pnpm exec cf build`, then runs `pnpm exec cf deploy --prebuilt`. It needs repository secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` on the deploy step only. Pull requests and `workflow_dispatch` never reach this job.

`release-arch.yml` runs on a push of a `v*` tag, on `main` when listed Rust or arch paths change (Cargo cache warm), and on `workflow_dispatch`. Only `push` events with a tag ref publish a GitHub Release; `workflow_dispatch` never runs the release step. Other runs build the package and refresh the Cargo cache but skip `check-version.sh` and release upload. After `git archive`, `chown -R builder arch` before `makepkg` so the unprivileged user can write under `arch/`. It needs `permissions: contents: write`. The job uses the `archlinux:latest` container, `actions/cache` on workspace `.cargo-cache`, and `makepkg --nocheck` (CI already tests the workspace).

## Rules

- Keep CI and Arch release in separate files. Do not build the Arch package on pull requests.
- Keep the Worker deploy job in `ci.yml`. Do not add a second workflow that uses `workflow_run`.
- Do not put `CLOUDFLARE_API_TOKEN` or `CLOUDFLARE_ACCOUNT_ID` on `web`, `e2e`, `rust`, or `secrets`. Only the `deploy` job may reference them.
- Keep the Playwright suite on mocked routes; the `e2e` job must need no secrets or network beyond the browser download.
- Keep `ci.yml` free of `contents: write` and `deployments: write`.
- Deploy runs `pnpm exec cf build` then `pnpm exec cf deploy --prebuilt` from `apps/coldfront-web`. Pass `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` only to the deploy step. Do not hardcode `accountId` in `cloudflare.config.ts`.
- Deploy concurrency group is `coldfront-production` with `cancel-in-progress: false`.
- Web stays on pnpm and Node LTS (`pnpm/setup` with `runtime: node@lts`). Rust stays on `dtolnay/rust-toolchain@stable` with rustfmt and clippy.
- Cargo invocations in CI stay `--locked`. The PKGBUILD stays `--frozen`.
- Keep the Ubuntu apt mirror rewrite in the `rust` and `e2e` jobs. The Azure Ubuntu mirror has failed DNS in this workflow. The `rust` install step timeout stays 3 minutes; the `e2e` Chromium install timeout stays 10 minutes.
- Do not drop a library from the `rust` job or the Arch `pacman` line unless the applet builds without it.
- Release tag runs must run `scripts/check-version.sh "$GITHUB_REF_NAME"` before `makepkg`. The tag, `apps/cosmic-coldfront/Cargo.toml` `version`, and `arch/PKGBUILD` `pkgver` must match. Cache-warm runs on `main` skip that step.
- The source archive prefix stays `coldfront-$pkgver/`. Do not name it `cosmic-coldfront-$pkgver/`.
- Run `makepkg` as the unprivileged `builder` user. Do not run it as root.
- `git config --global --add safe.directory` stays. `actions/checkout` inside the container needs it.
- Upload `dist/*.pkg.tar.zst` with `if-no-files-found: error`.
- If the GitHub Release already exists, `gh release upload --clobber`. Otherwise `gh release create` with `--generate-notes`.
- Do not push a `v*` tag to test this workflow. It publishes a release.
- Pin action major versions already in these files (`checkout@v7`, `pnpm/setup@v3`, `upload-artifact@v7`, `Swatinem/rust-cache@v2`). A gitleaks bump changes the download URL and this file together.

## Failures

- `check-version.sh` exits 1 on a version mismatch and exits 2 when the tag argument is missing. The release stops before `makepkg`.
- gitleaks exits non-zero when it finds a secret. Do not add `--no-git` or a skip that hides tracked history.
- A missing `.pkg.tar.zst` fails the artifact upload. Do not set `if-no-files-found` to `warn` or `ignore`.
- Deploy fails when `CLOUDFLARE_API_TOKEN` or `CLOUDFLARE_ACCOUNT_ID` is missing, or when the token lacks Workers Editor on Worker `coldfront`.

## Example

Good: add a CI step that still uses `--locked` and keeps clippy `-D warnings`.

Bad: trigger `release-arch.yml` from `pull_request`, or start deploy with `workflow_run`.
