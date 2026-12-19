# Pear Code

**Pear Code** (`StackFlip/pearcode`) is an unofficial fork based on the MIT-licensed [T3 Code](https://github.com/pingdotgg/t3code) source code. It is maintained by StackFlip and is not affiliated with, endorsed by, or maintained by T3 Tools, Inc.

## What Pear Code Adds

Pear Code adds native Linux **xsim** iOS Simulator support in both the **Device Panel** and **Agent Device Control**:

- **Discovery (`xtoolbox` / `xsim`):** Resolves `xsim` via `XTOOLBOX_XSIM_BIN` / `XSIM_BIN`, `xtoolbox which xsim` / `xtoolbox which simctl`, or `PATH`, alongside `XSIM_STATE_DIR` / `XTOOLBOX_HOME/xsim/state` (`~/.local/share/xtoolbox/xsim/state`).
- **Loopback `serve-sim` Bridge (`XsimServeSimBridge`):** Speaks to `xsim-serve` over its Unix domain socket (`serve.sock`) and exposes the Device Panel's `/vendor/serve-sim/*` HTTP, AVCC seed/MJPEG stream, RFC 6455 WebSocket touch/keyboard/button/orientation channel, and AX endpoints.
- **Agent Automation (`agent-device` / `XsimAgentCli`):** Leases an isolated session per `(threadId, deviceId)` via the standard `device_list`, `device_open`, `device_screenshot`, and `device_close` MCP tools and binds a generated `agent-device` launcher CLI for `apps`, `open`, `snapshot -i`, `press`, `fill`, `type`, `home`, `lock`, `rotate`, `appSwitcher`, `screenshot`, and `close`.

## Installing alongside T3 Code

On Linux the Debian package and desktop executable are both named `pearcode`. On macOS the bundle identifier is `com.stackflip.pearcode`. Both platforms use a separate Electron profile, so you may need to sign in again. Authentication and pairing links still use the shared `t3code` scheme.

The desktop app writes its bundled CLI to `$T3CODE_HOME/bin/pearcode-cli` and leaves an existing upstream `t3` command in place. With the default home, run `~/.t3/bin/pearcode-cli` to select the Pear Code CLI explicitly.

The server still uses `~/.t3` by default. To run both servers at once, give Pear Code a separate home, for example `T3CODE_HOME="$HOME/.pearcode" pearcode` on Linux. If a different build has already migrated the shared database beyond what Pear Code recognizes, use a compatible build or a separate home. Leave the original database and its migration history intact.

## Tracking stable T3 Code releases

[Watch T3 Code stable releases](https://github.com/StackFlip/pearcode/actions/workflows/upstream-release-watch.yml) checks the latest upstream stable every six hours and can also run manually on `main`. It assigns one tracking issue per new tag to `MrPancakes39`. Set the repository variable `UPSTREAM_SYNC_ASSIGNEE` to change the recipient. Enable email for participating conversations in [GitHub notification settings](https://github.com/settings/notifications) to receive the assignment by email.

A clean merge opens a draft PR. Review upstream workflow changes separately, as the draft keeps Pear Code's workflows. Approve CI runs if prompted and use **Create a merge commit** to preserve upstream ancestry. Conflicts are listed in the issue for manual resolution. Fetch upstream tags explicitly with `git fetch --no-tags upstream refs/tags/<tag>` and merge `FETCH_HEAD` on a review branch, since a local tag may refer to a Pear Code release.

Closing the issue or PR stops automatic retries for that tag. If GitHub blocks PR creation, enable **Allow GitHub Actions to create and approve pull requests** under Settings → Actions → General at both organization and repository level, then rerun the workflow. It reuses the tracking issue and branch. The workflow never approves, merges or publishes releases.
