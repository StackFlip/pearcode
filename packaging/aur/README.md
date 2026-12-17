# AUR packaging

The stable release workflow calls [Publish AUR package](../../.github/workflows/publish-aur.yml) only when `AUR_SSH_PRIVATE_KEY` is configured. It downloads the x86_64 and ARM64 AppImages from `StackFlip/pearcode`, updates checksums and builds the package before publishing. Enable this only with permission to maintain `t3code-bin`.

The local script also supports upstream nightly packages. GitHub Actions only publishes stable versions.

To validate a release on Arch Linux, leave `AUR_SSH_PRIVATE_KEY` unset and run the following commands.

```bash
sudo pacman -Syu --needed base-devel github-cli jq namcap
GH_TOKEN=$(gh auth token) RELEASE_TAG=v0.1.7 \
  packaging/aur/scripts/release.sh
```
