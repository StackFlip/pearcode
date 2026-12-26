# Pear Code stable releases

[Release](../../.github/workflows/release.yml) publishes desktop installers, updater metadata, CLI archives and `SHA256SUMS` to `StackFlip/pearcode`. Every successful run publishes a stable release marked latest. There is no scheduled run, nightly promotion, preview draft or dry run. The separate macOS PR preview workflows skip this repository.

## Start a release

- Tag a commit on the default branch with a stable tag such as `v1.2.3`.
- Or run **Release** manually, select the intended ref (normally `main`) and enter `1.2.3` or `v1.2.3` as the version. The selected commit is pinned for the entire build. An existing tag must point to that commit.

Choose a new version greater than the current release. Prerelease suffixes, build metadata and leading zeroes are rejected.

## Critical release invariants

- The GitHub Release must contain all four Linux and macOS desktop targets and three CLI archives (Windows releases are disabled on Pear Code) before any optional npm or hosted web publication.
- **Standalone CLI archives & Node pin:** `engines.node` in root `package.json` must stay exact (Node SEA builds reject mismatches). There is no macOS x64 CLI archive (SEA is unsupported there; x64 desktop uses Electron).
- **Smoke fixture:** `scripts/fixtures/desktop-launch` is intentionally an old SQLite snapshot to verify forward migrations on packaged builds—never regenerate it on schema changes.
- **Managed policy fixtures:** `apps/server/src/policy/fixtures/v*.json` are frozen policy snapshots from shipped releases—never edit or delete their keys on schema changes. On each stable release, copy `apps/server/src/policy/fixtures/current.json` to `vX.Y.Z.json` and freeze any new Windows Group Policy names in `apps/server/src/policy/policyTemplates.test.ts`.

## Optional integrations

GitHub publication uses the workflow token. No third-party credentials are required. Configure these integrations only for accounts and packages you control.

- The release uses the public Clerk and relay identifiers in `.env.example` when no public configuration is set. Cloudflare tracing requires both `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`.
- Set `AUR_SSH_PRIVATE_KEY` to enable [AUR publication](../../packaging/aur/README.md).
- Vercel deployment requires npm publishing plus `VERCEL_TOKEN`, `VERCEL_ORG_ID` and `VERCEL_PROJECT_ID`. Configure the hosted domains before enabling it.
- `RELEASE_APP_ID` and `RELEASE_APP_PRIVATE_KEY` enable the version bump on `main` after a tag push or a manual release from `main`.
- `OPENAI_API_KEY` enables release summaries. Otherwise GitHub generates the notes. Discord announcements require both `DISCORD_RELEASE_WEBHOOK_URL` and `DISCORD_RELEASE_LATEST_ROLE_ID`.

## Upstream T3 Connect relay deployment

`.github/workflows/deploy-relay.yml` deploys Alchemy stage `prod` on every push to `main`. See [infra/relay/README.md](../../infra/relay/README.md#deployment-ci) for required variables/secrets. Keep `.env.example` in sync with `production` public identifiers so preview builds work off non-`main` branches. After editing a secret/variable, manually run **Deploy T3 Connect relay** (with `force` unchecked).

Labeling a same-repo PR `relay:preview` deploys stage `pr-<number>` (cleaned up on unlabel/close).

### Managed tunnel cleanup rollout

`RELAY_TUNNEL_CLEANUP_MODE` and `RELAY_LEGACY_TUNNEL_CLEANUP_MODE` accept `off` (default), `dry-run`, or `enabled` and take effect on the next relay deploy (without `force`). Monitor `relay.managed_endpoint_reaper.sweep` spans in Axiom. To stop cleanup during an incident, set the mode to `off` and redeploy the relay.

## Upstream mobile releases

- **iOS TestFlight / App Store:** Merges to `main` publish compatible OTAs and build TestFlight prereleases (`testflight` profile at `3.0.0`). To cut an App Store build, dispatch **Mobile EAS Production** (`mode=build`, `profile=production`, `platform=ios`, explicit version). Before shipping `3.0.0` to the App Store, advance `build.testflight.env.T3CODE_MOBILE_VERSION` in `apps/mobile/eas.json` to the next unreleased major.
- **Android APK mirror:** `.github/workflows/mobile-android-apk.yml` polls Google Play Alpha hourly and mirrors new Play-signed universal APKs to `android-beta-<build-number>` prereleases (`GOOGLE_PLAY_SERVICE_ACCOUNT_JSON`).

## Windows payload topology and update validation

Windows packages the bundled server in `resources/server.asar`, with native modules and large web assets in `server.asar.unpacked` (updates reuse the assets when they did not change), and embeds the matching-architecture Linux CLI archive as `resources/wsl-runtime.tar.gz` + SHA-256 sidecar (passed via `--wsl-runtime`). Avoid whole-package smart unpacking (keeps unpacked file counts and NSIS differential blockmaps bounded). `scripts/build-desktop-artifact.ts` enforces all structural, native-load, and WSL archive checks at build time.

## One-time credentials setup

### npm OIDC trusted publishing

Configure `t3` on npm with GitHub Actions Trusted Publishing for `.github/workflows/release.yml` (the workflow publishes only the `t3` launcher tarball via `npm publish --provenance`). Set the publisher's environment to `production`, which `publish_cli` declares. Set the repository variable `NPM_TRUSTED_PUBLISHING=true` only after configuring the trusted publisher.

### Apple signing and notarization (macOS)

- **Secrets:** `CSC_LINK` (base64 `.p12`), `CSC_KEY_PASSWORD`, `APPLE_API_KEY` (raw `.p8`), `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`, `MACOS_PROVISIONING_PROFILE` (base64 profile for `com.stackflip.pearcode` with Associated Domains).
- **Variables:** `APPLE_TEAM_ID`, optional `CLERK_PASSKEY_RP_DOMAINS`.
- The packager only enables passkey entitlements (`keychain-access-groups`, `com.apple.developer.web-browser.public-key-credential`) present in the provisioning profile; regenerate and re-upload `MACOS_PROVISIONING_PROFILE` after Apple approves managed capabilities. Complete Clerk AASA setup per [Connect setup](./02_connect-setup.md#desktop-passkeys).

### Azure Trusted Signing (Windows)

Set secrets `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, `AZURE_TRUSTED_SIGNING_ENDPOINT`, `AZURE_TRUSTED_SIGNING_ACCOUNT_NAME`, `AZURE_TRUSTED_SIGNING_CERTIFICATE_PROFILE_NAME`, and `AZURE_TRUSTED_SIGNING_PUBLISHER_NAME` with an Entra service principal granted Trusted Signing permissions.

## Verify publication

Check the release tag and commit, confirm the desktop and CLI assets are attached, verify the CLI archives against `SHA256SUMS`, and smoke-test the downloads. Without signing credentials, macOS binaries use ad hoc signing and Windows installers are unsigned.
