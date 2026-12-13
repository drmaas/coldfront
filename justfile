set shell := ["bash", "-cu"]

default:
    @just --list

web *args:
    cd apps/coldfront-web && pnpm {{ args }}

applet *args:
    just --justfile apps/cosmic-coldfront/justfile {{ args }}

fmt:
    cargo fmt --all -- --check
    cd apps/coldfront-web && pnpm run lint

test:
    cargo test --workspace --locked
    cd apps/coldfront-web && pnpm test

check:
    #!/usr/bin/env bash
    set -euo pipefail
    cargo fmt --all -- --check
    cargo clippy --all-targets --locked -- -D warnings
    cargo test --workspace --locked
    cargo build -p cosmic-coldfront --locked
    # Local .dev.vars and .env add bindings to the generated Env, so
    # `wrangler types --check` then disagrees with the checked-in file.
    # Hide them for the check, then put them back (same as scripts/release.sh).
    web=apps/coldfront-web
    restore_web_env() {
        if [ -f "$web/.dev.vars.check-tmp" ]; then
            mv "$web/.dev.vars.check-tmp" "$web/.dev.vars"
        fi
        if [ -f "$web/.env.check-tmp" ]; then
            mv "$web/.env.check-tmp" "$web/.env"
        fi
    }
    trap restore_web_env EXIT INT TERM
    if [ -f "$web/.dev.vars" ]; then
        mv "$web/.dev.vars" "$web/.dev.vars.check-tmp"
    fi
    if [ -f "$web/.env" ]; then
        mv "$web/.env" "$web/.env.check-tmp"
    fi
    (cd "$web" && pnpm exec wrangler types --include-runtime false --check)
    restore_web_env
    trap - EXIT INT TERM
    (cd "$web" && pnpm run lint && pnpm run typecheck && pnpm test && pnpm run build)

release *args:
    scripts/release.sh {{ args }}

install-applet *args:
    scripts/install-applet.sh {{ args }}

restart-panel *args:
    scripts/restart-panel.sh {{ args }}
