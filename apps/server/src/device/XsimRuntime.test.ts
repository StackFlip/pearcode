// oxlint-disable effecttsgo/node-builtin-import -- Exercises live Unix sockets and temp executables.
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeStream from "node:stream";

import * as HostProcess from "@t3tools/shared/HostProcess";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ProcessRunner from "../processRunner.ts";
import {
  asciiToHidSequence,
  attachJpegStreamParser,
  attachXsf0StreamParser,
  buildAvcDecoderConfigRecord,
  encodeWsClientFrame,
  encodeXsimInputEvent,
  formatRuntimeVersion,
  parseAvccAccessUnit,
  parseSimctlAxJson,
  parseSimctlDevicesJson,
  parseSimctlDeviceTypesJson,
  parseSimctlRuntimesJson,
  parseXsimBootPhase,
  parseXsimBootPhaseMessage,
  parseXsimBootPhasesFile,
  pickUniqueSimulatorName,
  resolveXsimBootPhase,
  resolveXsimEnv,
  resolveXsimRunner,
  resolveXsimRunnerWithStatus,
  resolveXsimServeSocket,
  resolveXsimStateDir,
  iosSimulatorRuntimes,
  simctlInvocation,
  XSIM_HARDWARE_BUTTON,
  XSIM_XSF0_CODEC_H264,
  XSIM_XSF0_HEADER_LEN,
  xsimUnixRequest,
  type XsimXsf0Frame,
} from "./XsimRuntime.ts";

const makeRunOutput = (code: number, stdout = "", stderr = ""): ProcessRunner.ProcessRunOutput => ({
  stdout,
  stderr,
  code: ChildProcessSpawner.ExitCode(code),
  timedOut: false,
  stdoutTruncated: false,
  stderrTruncated: false,
  stdoutInvalidUtf8: false,
  stderrInvalidUtf8: false,
});

const withTempDir = (prefix: string) =>
  Effect.acquireRelease(
    Effect.sync(() => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), prefix))),
    (dir) => Effect.sync(() => NodeFS.rmSync(dir, { recursive: true, force: true })),
  );

describe("XsimRuntime", () => {
  it.effect("prefers explicit XSIM_BIN / XTOOLBOX_XSIM_BIN over PATH", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dir = yield* withTempDir("t3-xsim-bin-");
        const explicitBin = NodePath.join(dir, "xsim-simctl");
        const pathDir = NodePath.join(dir, "bin");
        NodeFS.mkdirSync(pathDir, { recursive: true });
        const pathXsim = NodePath.join(pathDir, "xsim");
        NodeFS.writeFileSync(explicitBin, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
        NodeFS.writeFileSync(pathXsim, "#!/bin/sh\nexit 0\n", { mode: 0o755 });

        const resolved = yield* resolveXsimRunner().pipe(
          Effect.provide(
            Layer.mergeAll(
              Layer.succeed(HostProcess.Platform, "linux"),
              Layer.succeed(HostProcess.Environment, {
                XSIM_BIN: explicitBin,
                PATH: pathDir,
              }),
              Layer.succeed(ProcessRunner.ProcessRunner, {
                run: () => Effect.succeed(makeRunOutput(1)),
              }),
            ),
          ),
        );
        assert.deepEqual(resolved, {
          kind: "standalone",
          command: explicitBin,
          prefixArgs: [],
        });

        const inv = simctlInvocation(resolved!, ["list", "devices", "--json"]);
        assert.deepEqual(inv, { command: explicitBin, args: ["list", "devices", "--json"] });
      }),
    ),
  );

  it.effect("resolves xsim via xtoolbox which when explicit env vars are unset", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dir = yield* withTempDir("t3-xtoolbox-which-");
        const managedXsim = NodePath.join(dir, "xsim");
        const xtoolboxBin = NodePath.join(dir, "xtoolbox");
        NodeFS.writeFileSync(managedXsim, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
        NodeFS.writeFileSync(xtoolboxBin, "#!/bin/sh\nexit 0\n", { mode: 0o755 });

        const runnerLayer = Layer.succeed(ProcessRunner.ProcessRunner, {
          run: () => Effect.succeed(makeRunOutput(0, `${managedXsim}\n`)),
        });

        const resolved = yield* resolveXsimRunner().pipe(
          Effect.provide(
            Layer.mergeAll(
              Layer.succeed(HostProcess.Platform, "linux"),
              Layer.succeed(HostProcess.Environment, { XTOOLBOX_BIN: xtoolboxBin, PATH: dir }),
              runnerLayer,
            ),
          ),
        );
        assert.deepEqual(resolved, {
          kind: "xtoolbox",
          command: xtoolboxBin,
          prefixArgs: ["simctl"],
        });
        assert.deepEqual(simctlInvocation(resolved!, ["boot", "U1"]), {
          command: xtoolboxBin,
          args: ["simctl", "boot", "U1"],
        });
      }),
    ),
  );

  it.effect(
    "probes standard xtoolbox install locations in install.sh order and prefers xtoolbox simctl",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const dir = yield* withTempDir("t3-xtoolbox-locations-");
          const dataDir = NodePath.join(dir, "xtb-data");
          const xdgDataHome = NodePath.join(dir, "xdg-data");
          const homeDir = NodePath.join(dir, "home");
          const standaloneDir = NodePath.join(dir, "standalone-bin");

          const dataXtb = NodePath.join(dataDir, "bin", "xtoolbox");
          const xdgXtb = NodePath.join(xdgDataHome, "xtoolbox", "bin", "xtoolbox");
          const homeXtb = NodePath.join(homeDir, ".local", "share", "xtoolbox", "bin", "xtoolbox");
          const standaloneXsim = NodePath.join(standaloneDir, "xsim");
          const managedXsim = NodePath.join(dir, "managed-xsim");

          for (const p of [dataXtb, xdgXtb, homeXtb, standaloneXsim, managedXsim]) {
            NodeFS.mkdirSync(NodePath.dirname(p), { recursive: true });
            NodeFS.writeFileSync(p, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
          }

          const runnerLayer = Layer.succeed(ProcessRunner.ProcessRunner, {
            run: (opts) =>
              Effect.succeed(
                opts.command === dataXtb && opts.args[0] === "which"
                  ? makeRunOutput(0, `${managedXsim}\n`)
                  : opts.command === xdgXtb && opts.args[0] === "which"
                    ? makeRunOutput(0, `${managedXsim}\n`)
                    : opts.command === homeXtb && opts.args[0] === "which"
                      ? makeRunOutput(0, `${managedXsim}\n`)
                      : makeRunOutput(1),
              ),
          });

          const viaDataDir = yield* resolveXsimRunnerWithStatus().pipe(
            Effect.provide(
              Layer.mergeAll(
                Layer.succeed(HostProcess.Platform, "linux"),
                Layer.succeed(HostProcess.Environment, {
                  XTOOLBOX_DATA_DIR: dataDir,
                  XDG_DATA_HOME: xdgDataHome,
                  HOME: homeDir,
                  PATH: standaloneDir,
                }),
                runnerLayer,
              ),
            ),
          );
          assert.deepEqual(viaDataDir, {
            runner: { kind: "xtoolbox", command: dataXtb, prefixArgs: ["simctl"] },
            reason: null,
          });

          const viaXdg = yield* resolveXsimRunnerWithStatus().pipe(
            Effect.provide(
              Layer.mergeAll(
                Layer.succeed(HostProcess.Platform, "linux"),
                Layer.succeed(HostProcess.Environment, {
                  XDG_DATA_HOME: xdgDataHome,
                  HOME: homeDir,
                  PATH: standaloneDir,
                }),
                runnerLayer,
              ),
            ),
          );
          assert.deepEqual(viaXdg, {
            runner: { kind: "xtoolbox", command: xdgXtb, prefixArgs: ["simctl"] },
            reason: null,
          });

          const viaHomeDefault = yield* resolveXsimRunnerWithStatus({
            homeDirectory: homeDir,
          }).pipe(
            Effect.provide(
              Layer.mergeAll(
                Layer.succeed(HostProcess.Platform, "linux"),
                Layer.succeed(HostProcess.Environment, { PATH: standaloneDir }),
                runnerLayer,
              ),
            ),
          );
          assert.deepEqual(viaHomeDefault, {
            runner: { kind: "xtoolbox", command: homeXtb, prefixArgs: ["simctl"] },
            reason: null,
          });
        }),
      ),
  );

  it.effect(
    "excludes unresolved xtoolbox shims and splits missing-xsim vs missing-xtoolbox messages",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const dir = yield* withTempDir("t3-xtoolbox-shims-");
          const homeDir = NodePath.join(dir, "home");
          const pathBin = NodePath.join(dir, "bin");
          const xtbBin = NodePath.join(homeDir, ".local", "share", "xtoolbox", "bin", "xtoolbox");
          const symlinkXsim = NodePath.join(pathBin, "xsim");
          const wrapperXsim = NodePath.join(pathBin, "xsim-simctl");
          const emptyPath = NodePath.join(dir, "empty-bin");

          NodeFS.mkdirSync(NodePath.dirname(xtbBin), { recursive: true });
          NodeFS.mkdirSync(pathBin, { recursive: true });
          NodeFS.mkdirSync(emptyPath, { recursive: true });
          NodeFS.writeFileSync(xtbBin, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
          NodeFS.symlinkSync(xtbBin, symlinkXsim);
          NodeFS.writeFileSync(wrapperXsim, "#!/bin/sh\nexit 1\n", { mode: 0o755 });

          const runnerLayer = Layer.succeed(ProcessRunner.ProcessRunner, {
            run: (opts) =>
              Effect.succeed(
                opts.command === wrapperXsim && opts.args[0] === "help"
                  ? makeRunOutput(1, "", "xsim is not installed — run xtoolbox install xsim")
                  : makeRunOutput(1, "", "not installed"),
              ),
          });

          const withXtoolboxNoXsim = yield* resolveXsimRunnerWithStatus().pipe(
            Effect.provide(
              Layer.mergeAll(
                Layer.succeed(HostProcess.Platform, "linux"),
                Layer.succeed(HostProcess.Environment, { HOME: homeDir, PATH: pathBin }),
                runnerLayer,
              ),
            ),
          );
          assert.deepEqual(withXtoolboxNoXsim, {
            runner: null,
            reason: `xtoolbox found at ${xtbBin}, but the xsim component is not installed: run xtoolbox install xsim`,
          });

          const withoutXtoolbox = yield* resolveXsimRunnerWithStatus().pipe(
            Effect.provide(
              Layer.mergeAll(
                Layer.succeed(HostProcess.Platform, "linux"),
                Layer.succeed(HostProcess.Environment, {
                  HOME: NodePath.join(dir, "clean-home"),
                  PATH: emptyPath,
                }),
                runnerLayer,
              ),
            ),
          );
          assert.deepEqual(withoutXtoolbox, {
            runner: null,
            reason: "xtoolbox not found: install xtoolbox and xsim",
          });

          // Standalone xsim on PATH still works when xtoolbox exists without xsim.
          const standalonePath = NodePath.join(dir, "standalone-bin");
          const realStandalone = NodePath.join(standalonePath, "xsim");
          NodeFS.mkdirSync(standalonePath, { recursive: true });
          NodeFS.writeFileSync(realStandalone, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
          const fallbackStandalone = yield* resolveXsimRunnerWithStatus().pipe(
            Effect.provide(
              Layer.mergeAll(
                Layer.succeed(HostProcess.Platform, "linux"),
                Layer.succeed(HostProcess.Environment, {
                  HOME: homeDir,
                  PATH: `${pathBin}${NodePath.delimiter}${standalonePath}`,
                }),
                Layer.succeed(ProcessRunner.ProcessRunner, {
                  run: (opts) =>
                    Effect.succeed(
                      opts.command === realStandalone && opts.args[0] === "help"
                        ? makeRunOutput(0, "xsim usage")
                        : opts.command === wrapperXsim && opts.args[0] === "help"
                          ? makeRunOutput(
                              1,
                              "",
                              "xsim is not installed — run xtoolbox install xsim",
                            )
                          : makeRunOutput(1, "", "not installed"),
                    ),
                }),
              ),
            ),
          );
          assert.deepEqual(fallbackStandalone, {
            runner: { kind: "standalone", command: realStandalone, prefixArgs: ["simctl"] },
            reason: null,
          });
        }),
      ),
  );

  it.effect("returns null off Linux hosts", () =>
    resolveXsimRunner().pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.succeed(HostProcess.Platform, "darwin"),
          Layer.succeed(HostProcess.Environment, { XSIM_BIN: "/bin/sh" }),
          Layer.succeed(ProcessRunner.ProcessRunner, {
            run: () => Effect.succeed(makeRunOutput(1)),
          }),
        ),
      ),
      Effect.map((result) => assert.isNull(result)),
    ),
  );

  it("resolves XSIM_STATE_DIR, XTOOLBOX_STATE_DIR, XTOOLBOX_HOME, XDG_STATE_HOME, and runtime formatting", () => {
    assert.equal(
      resolveXsimStateDir({ XSIM_STATE_DIR: "/var/lib/xsim" }, "/home/tester"),
      "/var/lib/xsim",
    );
    assert.equal(
      resolveXsimStateDir({ XTOOLBOX_STATE_DIR: "/opt/state" }, "/home/tester"),
      "/opt/state/xsim",
    );
    assert.equal(
      resolveXsimStateDir({ XTOOLBOX_HOME: "/opt/xtb" }, "/home/tester"),
      "/opt/xtb/state/xsim",
    );
    assert.equal(
      resolveXsimStateDir({ XDG_STATE_HOME: "/home/tester/.state" }, "/home/tester"),
      "/home/tester/.state/xtoolbox/xsim",
    );
    assert.equal(
      resolveXsimStateDir({}, "/home/tester"),
      "/home/tester/.local/state/xtoolbox/xsim",
    );
    assert.deepEqual(resolveXsimEnv("xtoolbox", {}, "/home/tester"), {
      stateDir: "/home/tester/.local/state/xtoolbox/xsim",
      runtimesDir: "/home/tester/.local/share/xtoolbox/runtimes",
      appleStore: "/home/tester/.local/share/xtoolbox/apple",
    });
    assert.deepEqual(
      resolveXsimEnv(
        "standalone",
        { XDG_STATE_HOME: "/xdg-state", XDG_DATA_HOME: "/xdg-data" },
        "/home/tester",
      ),
      {
        stateDir: "/xdg-state/xsim",
        runtimesDir: "/xdg-data/xsim/runtimes",
        appleStore: "/xdg-data/xsim/apple",
      },
    );
    assert.deepEqual(
      resolveXsimEnv(
        "xtoolbox",
        {
          XSIM_STATE_DIR: "/override/state",
          XSIM_RUNTIMES_DIR: "/override/runtimes",
          XSIM_APPLE_STORE: "/override/apple",
          XTOOLBOX_DATA_DIR: "/ignored/data",
        },
        "/home/tester",
      ),
      {
        stateDir: "/override/state",
        runtimesDir: "/override/runtimes",
        appleStore: "/override/apple",
      },
    );
    assert.equal(formatRuntimeVersion("com.apple.CoreSimulator.SimRuntime.iOS-18-5"), "iOS 18.5");
  });

  it.effect("parses runtimes and devicetypes and selects default iOS runtime + iPhone", () =>
    Effect.gen(function* () {
      const runtimes = yield* parseSimctlRuntimesJson(
        JSON.stringify({
          runtimes: [
            {
              identifier: "com.apple.CoreSimulator.SimRuntime.iOS-18-2",
              name: "iOS 18.2",
              version: "18.2",
              platform: "iOS",
              isAvailable: true,
              supportedDeviceTypes: [
                {
                  identifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-SE-3rd-generation",
                  name: "iPhone SE (3rd generation)",
                  productFamily: "iPhone",
                },
                {
                  identifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-16-Pro",
                  name: "iPhone 16 Pro",
                  productFamily: "iPhone",
                },
                {
                  identifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-16",
                  name: "iPhone 16",
                  productFamily: "iPhone",
                },
              ],
            },
            {
              identifier: "com.apple.CoreSimulator.SimRuntime.iOS-26-5",
              name: "iOS 26.5",
              version: "26.5",
              platform: "iOS",
              isAvailable: true,
              supportedDeviceTypes: [
                {
                  identifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-17e",
                  name: "iPhone 17e",
                  productFamily: "iPhone",
                },
              ],
            },
            {
              identifier: "com.apple.CoreSimulator.SimRuntime.iOS-27-0",
              name: "iOS 27.0",
              version: "27.0",
              platform: "iOS",
              isAvailable: false,
            },
          ],
        }),
      );
      const profiles = [
        "17",
        "17 Pro",
        "17 Pro Max",
        "Air",
        "17e",
        "16",
        "16 Plus",
        "16 Pro",
        "16 Pro Max",
        "16e",
        "SE (3rd generation)",
      ].map((model) => ({
        identifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-" + model.replaceAll(" ", "-"),
        name: "iPhone " + model,
      }));
      const deviceTypes = yield* parseSimctlDeviceTypesJson(
        JSON.stringify({ devicetypes: [...profiles, { identifier: "iPad", name: "iPad" }] }),
      );

      const options = iosSimulatorRuntimes(runtimes, deviceTypes);
      assert.deepEqual(
        options.map((runtime) => [runtime.name, runtime.deviceTypes.map((phone) => phone.name)]),
        [
          ["iOS 26.5", ["iPhone 17e"]],
          ["iOS 18.2", ["iPhone 16", "iPhone 16 Pro", "iPhone SE (3rd generation)"]],
        ],
      );

      const fallback = iosSimulatorRuntimes(
        [{ ...runtimes[0]!, supportedDeviceTypes: [] }],
        deviceTypes,
      );
      assert.deepEqual(
        fallback[0]?.deviceTypes.map((phone) => phone.identifier).sort(),
        profiles.map((phone) => phone.identifier).sort(),
      );
      assert.deepEqual(iosSimulatorRuntimes([], deviceTypes), []);
      assert.equal(pickUniqueSimulatorName("iPhone 17e", ["iPhone 16"]), "iPhone 17e");
      assert.equal(
        pickUniqueSimulatorName("iPhone 17e", ["iPhone 17e", "iPhone 17e (2)"]),
        "iPhone 17e (3)",
      );
    }),
  );

  it.effect("parses simctl list devices JSON and ax JSON cleanly", () =>
    Effect.gen(function* () {
      const devices = yield* parseSimctlDevicesJson(
        JSON.stringify({
          devices: {
            "com.apple.CoreSimulator.SimRuntime.iOS-18-5": [
              { udid: "AAA-111", name: "iPhone 16 Pro", state: "Booted", isAvailable: true },
              { udid: "BBB-222", name: "iPhone SE", state: "Shutdown", isAvailable: true },
              { udid: "CCC-333", name: "Unavailable", state: "Shutdown", isAvailable: false },
            ],
          },
        }),
      );
      assert.deepEqual(devices, [
        {
          id: "AAA-111",
          platform: "ios",
          name: "iPhone 16 Pro",
          version: "iOS 18.5",
          booted: true,
          physical: false,
        },
        {
          id: "BBB-222",
          platform: "ios",
          name: "iPhone SE",
          version: "iOS 18.5",
          booted: false,
          physical: false,
        },
      ]);

      const ax = yield* parseSimctlAxJson(
        JSON.stringify([
          {
            type: "Button",
            AXLabel: "Sign In",
            frame: { x: 10, y: 20, width: 100, height: 44 },
            children: [],
          },
        ]),
      );
      assert.equal(ax.length, 1);
      assert.equal(ax[0]?.AXLabel, "Sign In");
      assert.equal(ax[0]?.frame.width, 100);

      const snapshotAx = yield* parseSimctlAxJson(
        JSON.stringify({
          screen_width_px: 1170,
          screen_height_px: 2532,
          scale: 3,
          nodes: [
            {
              role: "Button",
              label: "Play",
              identifier: "play-btn",
              bounds_pt: { x: 12, y: 34, width: 100, height: 44 },
            },
            {
              role: "StaticText",
              title: "Subtitle",
              ref_id: "subtitle-ref",
              bounds_px: { x: 60, y: 120, width: 300, height: 90 },
            },
          ],
        }),
      );
      assert.equal(snapshotAx.length, 1);
      assert.equal(snapshotAx[0]?.type, "Application");
      assert.deepEqual(snapshotAx[0]?.frame, { x: 0, y: 0, width: 390, height: 844 });
      assert.equal(snapshotAx[0]?.children.length, 2);
      assert.equal(snapshotAx[0]?.children[0]?.type, "Button");
      assert.equal(snapshotAx[0]?.children[0]?.AXLabel, "Play");
      assert.equal(snapshotAx[0]?.children[0]?.AXUniqueId, "play-btn");
      assert.deepEqual(snapshotAx[0]?.children[0]?.frame, { x: 12, y: 34, width: 100, height: 44 });
      assert.equal(snapshotAx[0]?.children[1]?.type, "StaticText");
      assert.equal(snapshotAx[0]?.children[1]?.AXLabel, "Subtitle");
      assert.equal(snapshotAx[0]?.children[1]?.AXUniqueId, "subtitle-ref");
      assert.deepEqual(snapshotAx[0]?.children[1]?.frame, { x: 20, y: 40, width: 100, height: 30 });
    }),
  );

  it("encodes 6-byte big-endian xsim InputEvent packets and ASCII HID steps", () => {
    assert.deepEqual(
      Array.from(encodeXsimInputEvent({ kind: "touchDown", x: 0.5, y: 0.25 })),
      [1, 0, 0x13, 0x88, 0x09, 0xc4],
    );
    assert.deepEqual(
      Array.from(encodeXsimInputEvent({ kind: "touchUp", x: 1.5, y: -0.2 })),
      [3, 0, 0x27, 0x10, 0x00, 0x00],
    );
    assert.deepEqual(Array.from(encodeXsimInputEvent({ kind: "home" })), [4, 0, 0, 0, 0, 0]);
    assert.deepEqual(
      Array.from(encodeXsimInputEvent({ kind: "keyPress", usage: 0x04, pressed: true })),
      [5, 0, 0x00, 0x04, 0x00, 0x01],
    );
    assert.deepEqual(
      Array.from(
        encodeXsimInputEvent({
          kind: "hardwareButtonTap",
          button: XSIM_HARDWARE_BUTTON.lock,
        }),
      ),
      [10, 0, 0x00, 0x01, 0x00, 0x00],
    );

    const steps = asciiToHidSequence("Hi!");
    assert.deepEqual(steps, [
      { usage: 0x0b, shift: true },
      { usage: 0x0c, shift: false },
      { usage: 0x1e, shift: true },
    ]);
  });

  it.effect(
    "resolves session.json serve.sock and exchanges Unix socket HTTP requests + MJPEG frames",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const dir = yield* withTempDir("t3-xsim-sock-");
          const udid = "UDID-1234";
          const customSockDir = NodePath.join(dir, "runtime-sock");
          const deviceDir = NodePath.join(dir, "devices", udid);
          NodeFS.mkdirSync(customSockDir, { recursive: true });
          NodeFS.mkdirSync(deviceDir, { recursive: true });
          const socketPath = NodePath.join(customSockDir, "serve.sock");

          const server = NodeHttp.createServer((req, res) => {
            const chunks: Array<Buffer> = [];
            req.on("data", (c: Buffer) => chunks.push(c));
            req.on("end", () => {
              if (req.url === "/health") {
                res.writeHead(200, { "content-type": "application/json" });
                res.end(JSON.stringify({ ok: true, width: 390, height: 844 }));
                return;
              }
              res.writeHead(200);
              res.end(Buffer.concat(chunks));
            });
          });

          yield* Effect.acquireRelease(
            Effect.promise(
              () =>
                new Promise<void>((resolve) => {
                  server.listen(socketPath, () => resolve());
                }),
            ),
            () =>
              Effect.promise(() => new Promise<void>((resolve) => server.close(() => resolve()))),
          );

          const fallbackDir = NodePath.join(deviceDir, "session");
          NodeFS.mkdirSync(fallbackDir);
          NodeFS.symlinkSync(socketPath, NodePath.join(fallbackDir, "serve.sock"));
          for (const standby of [undefined, true, false]) {
            NodeFS.writeFileSync(
              NodePath.join(deviceDir, "session.json"),
              JSON.stringify({ socket_dir: customSockDir, standby }),
            );
            assert.equal(yield* resolveXsimServeSocket(dir, udid), standby ? null : socketPath);
          }

          const health = yield* Effect.promise(() =>
            xsimUnixRequest(socketPath, { path: "/health" }),
          );
          assert.equal(health.status, 200);
          assert.include(health.body.toString("utf8"), '"width":390');

          const frames: Array<Buffer> = [];
          const stream = new NodeStream.PassThrough();
          const detach = attachJpegStreamParser(stream, (jpeg) => frames.push(jpeg));
          const jpg1 = Buffer.from([0xff, 0xd8, 0xaa, 0xbb, 0xff, 0xd9]);
          const jpg2 = Buffer.from([0xff, 0xd8, 0xcc, 0xdd, 0xee, 0xff, 0xd9]);
          stream.write(Buffer.from("--xsimframe\r\nContent-Type: image/jpeg\r\n\r\n"));
          stream.write(jpg1.subarray(0, 3));
          stream.write(jpg1.subarray(3));
          stream.write(Buffer.from("\r\n--xsimframe\r\nContent-Type: image/jpeg\r\n\r\n"));
          stream.write(jpg2);
          stream.end();
          detach();

          assert.equal(frames.length, 2);
          assert.deepEqual(frames[0], jpg1);
          assert.deepEqual(frames[1], jpg2);
        }),
      ),
  );

  it("parses chunked XSF0 streams, builds avcC records, and masks WS client frames", () => {
    const sps = Buffer.from([0x67, 0x64, 0x00, 0x28, 0xac]);
    const pps = Buffer.from([0x68, 0xee, 0x3c, 0x80]);
    const idr = Buffer.from([0x65, 0x88, 0x84, 0x21]);
    const delta = Buffer.from([0x41, 0x9a, 0x11]);
    const lenPrefixed = (nal: Buffer) => {
      const out = Buffer.allocUnsafe(4 + nal.byteLength);
      out.writeUInt32BE(nal.byteLength, 0);
      nal.copy(out, 4);
      return out;
    };
    const keyAu = Buffer.concat([lenPrefixed(sps), lenPrefixed(pps), lenPrefixed(idr)]);
    const deltaAu = lenPrefixed(delta);

    const makeXsf0 = (seq: bigint, payload: Buffer) => {
      const hdr = Buffer.allocUnsafe(XSIM_XSF0_HEADER_LEN);
      hdr.write("XSF0", 0, "ascii");
      hdr[4] = XSIM_XSF0_CODEC_H264;
      hdr.writeUInt32BE(1170, 5);
      hdr.writeUInt32BE(2532, 9);
      hdr.writeBigUInt64BE(seq, 13);
      hdr.writeUInt32BE(payload.byteLength, 21);
      return Buffer.concat([hdr, payload]);
    };

    const pkt1 = makeXsf0(1n, keyAu);
    const pkt2 = makeXsf0(2n, deltaAu);
    const combined = Buffer.concat([pkt1, pkt2]);

    const parsedFrames: Array<XsimXsf0Frame> = [];
    const errors: Array<Error> = [];
    const xsf0Stream = new NodeStream.PassThrough();
    const detach = attachXsf0StreamParser(
      xsf0Stream,
      (frame) => parsedFrames.push(frame),
      (err) => errors.push(err),
    );
    xsf0Stream.write(combined.subarray(0, 11));
    xsf0Stream.write(combined.subarray(11, pkt1.byteLength + 7));
    xsf0Stream.write(combined.subarray(pkt1.byteLength + 7));
    detach();

    assert.equal(errors.length, 0);
    assert.equal(parsedFrames.length, 2);
    assert.equal(parsedFrames[0]!.seq, 1n);
    assert.equal(parsedFrames[0]!.width, 1170);
    assert.equal(parsedFrames[0]!.height, 2532);

    const keyParts = parseAvccAccessUnit(parsedFrames[0]!.payload);
    assert.deepEqual(keyParts.sps, sps);
    assert.deepEqual(keyParts.pps, pps);
    assert.isTrue(keyParts.isKeyframe);
    assert.deepEqual(keyParts.samplePayload, lenPrefixed(idr));

    const avcC = buildAvcDecoderConfigRecord(keyParts.sps!, keyParts.pps!);
    assert.deepEqual(Array.from(avcC!), [
      0x01,
      0x64,
      0x00,
      0x28,
      0xff,
      0xe1,
      0x00,
      sps.byteLength,
      ...sps,
      0x01,
      0x00,
      pps.byteLength,
      ...pps,
    ]);

    const deltaParts = parseAvccAccessUnit(parsedFrames[1]!.payload);
    assert.isNull(deltaParts.sps);
    assert.isNull(deltaParts.pps);
    assert.isFalse(deltaParts.isKeyframe);
    assert.deepEqual(deltaParts.samplePayload, lenPrefixed(delta));

    const badStream = new NodeStream.PassThrough();
    const badErrors: Array<Error> = [];
    const detachBad = attachXsf0StreamParser(
      badStream,
      () => {},
      (err) => badErrors.push(err),
    );
    badStream.write(Buffer.alloc(XSIM_XSF0_HEADER_LEN, 0x41));
    detachBad();
    assert.equal(badErrors.length, 1);

    const inputEvt = encodeXsimInputEvent({ kind: "touchDown", x: 0.5, y: 0.25 });
    const frame = encodeWsClientFrame(0x02, inputEvt);
    assert.equal(frame[0], 0x82);
    assert.equal(frame[1], 0x80 | 6);
    const maskKey = frame.subarray(2, 6);
    const unmasked = Buffer.from(frame.subarray(6));
    for (let i = 0; i < unmasked.byteLength; i += 1) {
      unmasked[i] = unmasked[i]! ^ maskKey[i % 4]!;
    }
    assert.deepEqual(unmasked, Buffer.from(inputEvt));
  });

  it("parses xsim stderr lines and boot-phases.json into normalized boot phases", () => {
    assert.deepEqual(
      parseXsimBootPhase("Pulling xsim runtime image ghcr.io/org/xsim:latest via podman..."),
      { message: "Pulling runtime image...", rank: 1 },
    );
    assert.equal(
      parseXsimBootPhaseMessage("[boot 2/5] Starting host display, audio, and power daemons..."),
      "Starting simulator...",
    );
    assert.deepEqual(parseXsimBootPhase("  [guest] guest launchd environment initialized"), {
      message: "Starting simulator...",
      rank: 2,
    });
    assert.deepEqual(
      parseXsimBootPhase("[boot 4/5] Waiting for guest launchd_sim and first SpringBoard frame..."),
      { message: "Waiting for SpringBoard...", rank: 3 },
    );
    assert.equal(
      parseXsimBootPhaseMessage("  [guest] SpringBoard UI jobs dispatched"),
      "Waiting for SpringBoard...",
    );
    assert.isNull(parseXsimBootPhase("   "));
    assert.isNull(parseXsimBootPhaseMessage("diagnostic noise line"));

    assert.deepEqual(
      parseXsimBootPhasesFile(JSON.stringify({ phases_ms: { darlingserver_ready_ms: 4200 } })),
      { message: "Starting simulator...", rank: 2 },
    );
    assert.deepEqual(
      parseXsimBootPhasesFile(
        JSON.stringify({
          phases_ms: { darlingserver_ready_ms: 4200, register_and_import_ui_ms: 9100 },
        }),
      ),
      { message: "Waiting for SpringBoard...", rank: 3 },
    );
    assert.isNull(parseXsimBootPhasesFile("not json"));

    const stateDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "xsim-boot-phases-"));
    try {
      const udid = "SIM-PHASES-1";
      assert.isNull(resolveXsimBootPhase(stateDir, udid));
      const sessionDir = NodePath.join(stateDir, "devices", udid, "session");
      NodeFS.mkdirSync(sessionDir, { recursive: true });
      NodeFS.writeFileSync(
        NodePath.join(sessionDir, "boot-phases.json"),
        JSON.stringify({ phases_ms: { first_frame_ms: 14_500 } }),
        "utf8",
      );
      assert.deepEqual(resolveXsimBootPhase(stateDir, udid), {
        message: "Waiting for SpringBoard...",
        rank: 3,
      });

      const aliasUdid = "SIM-PHASES-ALIAS";
      const aliasDir = NodePath.join(stateDir, "sessions", aliasUdid);
      NodeFS.mkdirSync(aliasDir, { recursive: true });
      NodeFS.writeFileSync(
        NodePath.join(aliasDir, "boot-phases.json"),
        JSON.stringify({ phases_ms: { darlingserver_ready_ms: 3_000 } }),
        "utf8",
      );
      assert.deepEqual(resolveXsimBootPhase(stateDir, aliasUdid), {
        message: "Starting simulator...",
        rank: 2,
      });
    } finally {
      NodeFS.rmSync(stateDir, { recursive: true, force: true });
    }
  });
});
