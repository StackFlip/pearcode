// oxlint-disable effecttsgo/node-builtin-import -- Low-level Unix socket HTTP, WebSocket framing, executable stat, and XSF0/MJPEG stream helpers.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";

import { DeviceId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ProcessRunner from "../processRunner.ts";
import type { HostDevice } from "./DeviceHost.ts";

export type XsimRunnerKind = "xtoolbox" | "standalone";

export interface XsimRunner {
  readonly kind: XsimRunnerKind;
  readonly command: string;
  readonly prefixArgs: ReadonlyArray<string>;
}

export interface XsimRunnerResolution {
  readonly runner: XsimRunner | null;
  readonly reason: string | null;
}

export interface XsimEnv {
  readonly stateDir: string;
  readonly runtimesDir: string;
  readonly appleStore: string;
}

export interface XsimAxNode {
  readonly type: string;
  readonly frame: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
  readonly AXLabel: string | null;
  readonly AXUniqueId: string | null;
  readonly AXValue: string | null;
  readonly enabled: boolean;
  readonly children: ReadonlyArray<XsimAxNode>;
}

export interface XsimUnixHttpResponse {
  readonly status: number;
  readonly headers: NodeHttp.IncomingHttpHeaders;
  readonly body: Buffer;
}

export const XSIM_HARDWARE_BUTTON = {
  home: 0,
  lock: 1,
  ringer: 401,
  volumeUp: 405,
  volumeDown: 406,
} as const;

export type XsimHardwareButtonName = keyof typeof XSIM_HARDWARE_BUTTON;

export type XsimInputEvent =
  | { readonly kind: "touchDown"; readonly x: number; readonly y: number }
  | { readonly kind: "touchMove"; readonly x: number; readonly y: number }
  | { readonly kind: "touchUp"; readonly x: number; readonly y: number }
  | { readonly kind: "home" }
  | { readonly kind: "keyPress"; readonly usage: number; readonly pressed: boolean }
  | {
      readonly kind: "hardwareButton";
      readonly button: number;
      readonly pressed: boolean;
    }
  | { readonly kind: "hardwareButtonTap"; readonly button: number }
  | {
      readonly kind: "scrollDelta";
      readonly deltaQuarterLines: number;
      readonly x: number;
      readonly y: number;
    };

export interface XsimHidKeyStep {
  readonly usage: number;
  readonly shift: boolean;
}

const SimctlDeviceSchema = Schema.Struct({
  udid: Schema.String,
  name: Schema.String,
  state: Schema.String,
  isAvailable: Schema.optionalKey(Schema.Boolean),
  deviceTypeIdentifier: Schema.optionalKey(Schema.String),
  dataPath: Schema.optionalKey(Schema.String),
});

const SimctlDevicesJsonSchema = Schema.Struct({
  devices: Schema.Record(Schema.String, Schema.Array(SimctlDeviceSchema)),
});

const decodeSimctlDevicesJson = Schema.decodeEffect(Schema.fromJsonString(SimctlDevicesJsonSchema));

const SimctlDeviceTypeSchema = Schema.Struct({
  identifier: Schema.String,
  name: Schema.String,
  productFamily: Schema.optionalKey(Schema.String),
});

const SimctlRuntimeSchema = Schema.Struct({
  identifier: Schema.String,
  name: Schema.optionalKey(Schema.String),
  version: Schema.optionalKey(Schema.String),
  platform: Schema.optionalKey(Schema.String),
  isAvailable: Schema.optionalKey(Schema.Boolean),
  supportedDeviceTypes: Schema.optionalKey(Schema.Array(SimctlDeviceTypeSchema)),
});

const SimctlRuntimesJsonSchema = Schema.Struct({
  runtimes: Schema.Array(SimctlRuntimeSchema),
});

const SimctlDeviceTypesJsonSchema = Schema.Struct({
  devicetypes: Schema.Array(SimctlDeviceTypeSchema),
});

const decodeSimctlRuntimesJson = Schema.decodeEffect(
  Schema.fromJsonString(SimctlRuntimesJsonSchema),
);
const decodeSimctlDeviceTypesJson = Schema.decodeEffect(
  Schema.fromJsonString(SimctlDeviceTypesJsonSchema),
);

export interface SimctlDeviceType {
  readonly identifier: string;
  readonly name: string;
  readonly productFamily?: string | undefined;
}

export interface SimctlRuntime {
  readonly identifier: string;
  readonly name: string;
  readonly version: string;
  readonly platform: string;
  readonly isAvailable: boolean;
  readonly supportedDeviceTypes: ReadonlyArray<SimctlDeviceType>;
}

const XsimSessionMetaSchema = Schema.Struct({
  socket_dir: Schema.optionalKey(Schema.String),
  standby: Schema.optionalKey(Schema.Boolean),
});

const decodeXsimSessionMeta = Schema.decodeEffect(Schema.fromJsonString(XsimSessionMetaSchema));

const RawAxFrameSchema = Schema.Struct({
  x: Schema.optionalKey(Schema.Number),
  y: Schema.optionalKey(Schema.Number),
  width: Schema.optionalKey(Schema.Number),
  height: Schema.optionalKey(Schema.Number),
});

interface RawAxNode {
  readonly type?: string | undefined;
  readonly role?: string | undefined;
  readonly frame?: {
    readonly x?: number | undefined;
    readonly y?: number | undefined;
    readonly width?: number | undefined;
    readonly height?: number | undefined;
  };
  readonly AXLabel?: string | null | undefined;
  readonly label?: string | null | undefined;
  readonly title?: string | null | undefined;
  readonly AXUniqueId?: string | null | undefined;
  readonly identifier?: string | null | undefined;
  readonly AXValue?: string | null | undefined;
  readonly value?: string | null | undefined;
  readonly enabled?: boolean | undefined;
  readonly children?: ReadonlyArray<RawAxNode> | undefined;
}

const RawAxNodeSchema: Schema.Codec<RawAxNode> = Schema.Struct({
  type: Schema.optionalKey(Schema.String),
  role: Schema.optionalKey(Schema.String),
  frame: Schema.optionalKey(RawAxFrameSchema),
  AXLabel: Schema.optionalKey(Schema.NullOr(Schema.String)),
  label: Schema.optionalKey(Schema.NullOr(Schema.String)),
  title: Schema.optionalKey(Schema.NullOr(Schema.String)),
  AXUniqueId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  identifier: Schema.optionalKey(Schema.NullOr(Schema.String)),
  AXValue: Schema.optionalKey(Schema.NullOr(Schema.String)),
  value: Schema.optionalKey(Schema.NullOr(Schema.String)),
  enabled: Schema.optionalKey(Schema.Boolean),
  children: Schema.optionalKey(Schema.Array(Schema.suspend(() => RawAxNodeSchema))),
});

const A11ySnapshotNodeSchema = Schema.Struct({
  role: Schema.optionalKey(Schema.String),
  type: Schema.optionalKey(Schema.String),
  label: Schema.optionalKey(Schema.NullOr(Schema.String)),
  title: Schema.optionalKey(Schema.NullOr(Schema.String)),
  value: Schema.optionalKey(Schema.NullOr(Schema.String)),
  identifier: Schema.optionalKey(Schema.NullOr(Schema.String)),
  ref_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
  enabled: Schema.optionalKey(Schema.Boolean),
  bounds_pt: Schema.optionalKey(RawAxFrameSchema),
  bounds_px: Schema.optionalKey(RawAxFrameSchema),
  frame: Schema.optionalKey(RawAxFrameSchema),
});

const A11ySnapshotSchema = Schema.Struct({
  screen_width_px: Schema.Number,
  screen_height_px: Schema.Number,
  scale: Schema.optionalKey(Schema.Number),
  nodes: Schema.Array(A11ySnapshotNodeSchema),
});

const decodeAxTreeJson = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Union([A11ySnapshotSchema, Schema.Array(RawAxNodeSchema), RawAxNodeSchema]),
  ),
);

const isExecutableFile = (candidate: string): boolean => {
  try {
    const stat = NodeFS.statSync(candidate);
    if (!stat.isFile()) return false;
    NodeFS.accessSync(candidate, NodeFS.constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

const isAbsolutePath = (value: string): boolean =>
  NodePath.isAbsolute(value) || /^[A-Za-z]:[\\/]/.test(value);

const safeRealpath = (candidate: string): string => {
  try {
    return NodeFS.realpathSync(candidate);
  } catch {
    return NodePath.resolve(candidate);
  }
};

const findExecutablesOnPath = (binary: string, env: NodeJS.ProcessEnv): Array<string> => {
  const pathEnv = env.PATH;
  if (!pathEnv) return [];
  const matches: Array<string> = [];
  for (const dir of pathEnv.split(NodePath.delimiter)) {
    if (!dir) continue;
    const candidate = NodePath.join(dir, binary);
    if (isExecutableFile(candidate)) matches.push(candidate);
  }
  return matches;
};

const runnerForExecutable = (command: string, kind: XsimRunnerKind): XsimRunner => {
  const base = NodePath.basename(command);
  if (base === "simctl" || base === "xsim-simctl") {
    return { kind, command, prefixArgs: [] };
  }
  return { kind, command, prefixArgs: ["simctl"] };
};

const resolveViaXtoolbox = Effect.fn("XsimRuntime.resolveViaXtoolbox")(function* (
  xtoolboxCommand: string,
  env: NodeJS.ProcessEnv,
) {
  const runnerOption = yield* Effect.serviceOption(ProcessRunner.ProcessRunner);
  if (runnerOption._tag === "None") return null;
  const runner = runnerOption.value;
  for (const target of ["xsim", "simctl"] as const) {
    const result = yield* runner
      .run({
        command: xtoolboxCommand,
        args: ["which", target],
        env,
        timeout: Duration.seconds(3),
        timeoutBehavior: "timedOutResult",
      })
      .pipe(Effect.orElseSucceed(() => null));
    if (!result || result.timedOut || result.code !== 0) continue;
    const resolved = result.stdout.trim().split(/\r?\n/)[0]?.trim() ?? "";
    if (resolved && isExecutableFile(resolved)) {
      return { kind: "xtoolbox", command: xtoolboxCommand, prefixArgs: ["simctl"] } as const;
    }
  }
  return null;
});

const isUnresolvedXtoolboxShimOutput = Effect.fn("XsimRuntime.isUnresolvedXtoolboxShimOutput")(
  function* (candidate: XsimRunner, env: NodeJS.ProcessEnv) {
    const runnerOption = yield* Effect.serviceOption(ProcessRunner.ProcessRunner);
    if (runnerOption._tag === "None") return false;
    const runner = runnerOption.value;
    const invocation = simctlInvocation(candidate, ["help"]);
    const result = yield* runner
      .run({
        command: invocation.command,
        args: invocation.args,
        env,
        timeout: Duration.seconds(3),
        timeoutBehavior: "timedOutResult",
      })
      .pipe(Effect.orElseSucceed(() => null));
    if (!result || result.timedOut || result.code === 0) return false;
    const combined = `${result.stdout}\n${result.stderr}`;
    return /xtoolbox|xsim[^a-z0-9]+(?:is\s+)?(?:not\s+installed|missing)|install\s+xsim/i.test(
      combined,
    );
  },
);

const collectXtoolboxCandidates = (
  env: NodeJS.ProcessEnv,
  effectiveHome: string,
): Array<string> => {
  const candidates: Array<string> = [];
  const push = (candidate: string | undefined | null) => {
    const trimmed = candidate?.trim();
    if (!trimmed) return;
    candidates.push(trimmed);
  };

  push(env.XTOOLBOX_BIN);

  const dataDir = env.XTOOLBOX_DATA_DIR?.trim();
  if (dataDir) push(NodePath.join(dataDir, "bin", "xtoolbox"));

  const toolboxHome = env.XTOOLBOX_HOME?.trim();
  if (toolboxHome) push(NodePath.join(toolboxHome, "data", "bin", "xtoolbox"));

  const xdgDataHome = env.XDG_DATA_HOME?.trim();
  if (xdgDataHome && isAbsolutePath(xdgDataHome)) {
    push(NodePath.join(xdgDataHome, "xtoolbox", "bin", "xtoolbox"));
  }

  if (effectiveHome && isAbsolutePath(effectiveHome)) {
    push(NodePath.join(effectiveHome, ".local", "share", "xtoolbox", "bin", "xtoolbox"));
  }

  for (const onPath of findExecutablesOnPath("xtoolbox", env)) {
    push(onPath);
  }

  return candidates;
};

/** Resolves the Linux xsim CLI runner and remediation reason when unavailable. */
export const resolveXsimRunnerWithStatus = Effect.fn("XsimRuntime.resolveXsimRunnerWithStatus")(
  function* (options?: {
    readonly homeDirectory?: string;
  }): Effect.fn.Return<XsimRunnerResolution> {
    const platform = yield* HostProcess.Platform;
    if (platform !== "linux") return { runner: null, reason: null };
    const env = yield* HostProcess.Environment;

    const explicitXtoolboxXsim = env.XTOOLBOX_XSIM_BIN?.trim();
    if (explicitXtoolboxXsim && isExecutableFile(explicitXtoolboxXsim)) {
      return { runner: runnerForExecutable(explicitXtoolboxXsim, "xtoolbox"), reason: null };
    }

    const explicitStandalone = env.XSIM_BIN?.trim();
    if (explicitStandalone && isExecutableFile(explicitStandalone)) {
      return { runner: runnerForExecutable(explicitStandalone, "standalone"), reason: null };
    }

    const explicitHome = env.HOME?.trim();
    const effectiveHome =
      env.HOME !== undefined
        ? (explicitHome ?? "")
        : options?.homeDirectory !== undefined
          ? options.homeDirectory
          : env === process.env
            ? yield* HostProcess.HomeDirectory
            : "";

    const seenCandidates = new Set<string>();
    const unresolvedRealpaths = new Set<string>();
    let firstFoundXtoolbox: string | null = null;

    for (const candidate of collectXtoolboxCandidates(env, effectiveHome)) {
      const normalized = NodePath.resolve(candidate);
      if (seenCandidates.has(normalized)) continue;
      seenCandidates.add(normalized);
      if (!isExecutableFile(candidate)) continue;

      const realpath = safeRealpath(candidate);
      if (unresolvedRealpaths.has(realpath)) {
        firstFoundXtoolbox ??= candidate;
        continue;
      }

      firstFoundXtoolbox ??= candidate;
      const fromXtoolbox = yield* resolveViaXtoolbox(candidate, env);
      if (fromXtoolbox) return { runner: fromXtoolbox, reason: null };
      unresolvedRealpaths.add(realpath);
    }

    for (const name of ["xsim", "xsim-simctl"] as const) {
      for (const found of findExecutablesOnPath(name, env)) {
        const realpath = safeRealpath(found);
        if (unresolvedRealpaths.has(realpath)) continue;
        if (NodePath.basename(realpath) === "xtoolbox" && realpath !== found) {
          firstFoundXtoolbox ??= realpath;
          const fromShimTarget = yield* resolveViaXtoolbox(realpath, env);
          if (fromShimTarget) return { runner: fromShimTarget, reason: null };
          unresolvedRealpaths.add(realpath);
          continue;
        }
        const candidateRunner = runnerForExecutable(found, "standalone");
        if (yield* isUnresolvedXtoolboxShimOutput(candidateRunner, env)) {
          const siblingXtoolbox = NodePath.join(NodePath.dirname(found), "xtoolbox");
          if (isExecutableFile(siblingXtoolbox)) {
            firstFoundXtoolbox ??= siblingXtoolbox;
          }
          continue;
        }
        return { runner: candidateRunner, reason: null };
      }
    }

    if (firstFoundXtoolbox) {
      return {
        runner: null,
        reason: `xtoolbox found at ${firstFoundXtoolbox}, but the xsim component is not installed: run xtoolbox install xsim`,
      };
    }

    return {
      runner: null,
      reason: "xtoolbox not found: install xtoolbox and xsim",
    };
  },
);

/** Resolves the Linux xsim CLI runner (`xtoolbox`-managed or `PATH`), or `null` when unavailable. */
export const resolveXsimRunner = Effect.fn("XsimRuntime.resolveXsimRunner")(function* (options?: {
  readonly homeDirectory?: string;
}): Effect.fn.Return<XsimRunner | null> {
  const resolved = yield* resolveXsimRunnerWithStatus(options);
  return resolved.runner;
});

/** Translates `simctl ...` arguments into a concrete `xsim` or `xsim-simctl` command invocation. */
export const simctlInvocation = (
  runner: XsimRunner,
  simctlArgs: ReadonlyArray<string>,
): { readonly command: string; readonly args: ReadonlyArray<string> } => ({
  command: runner.command,
  args: [...runner.prefixArgs, ...simctlArgs],
});

const resolveXsimDataSubdir = (
  kind: XsimRunnerKind,
  env: Readonly<Record<string, string | undefined>>,
  homeDirectory: string,
  path: Pick<Path.Path, "join">,
  subdir: "runtimes" | "apple",
): string => {
  if (kind === "standalone") {
    const xdgDataHome = env.XDG_DATA_HOME?.trim();
    if (xdgDataHome && isAbsolutePath(xdgDataHome)) {
      return path.join(xdgDataHome, "xsim", subdir);
    }
    return path.join(homeDirectory, ".local", "share", "xsim", subdir);
  }
  const toolboxDataDir = env.XTOOLBOX_DATA_DIR?.trim();
  if (toolboxDataDir) return path.join(toolboxDataDir, subdir);
  const toolboxHome = env.XTOOLBOX_HOME?.trim();
  if (toolboxHome) return path.join(toolboxHome, "data", subdir);
  const xdgDataHome = env.XDG_DATA_HOME?.trim();
  if (xdgDataHome && isAbsolutePath(xdgDataHome)) {
    return path.join(xdgDataHome, "xtoolbox", subdir);
  }
  return path.join(homeDirectory, ".local", "share", "xtoolbox", subdir);
};

/** Resolves effective `XSIM_STATE_DIR`, `XSIM_RUNTIMES_DIR`, and `XSIM_APPLE_STORE` for the active runner kind. */
export const resolveXsimEnv = (
  kind: XsimRunnerKind,
  env: Readonly<Record<string, string | undefined>>,
  homeDirectory: string,
  path: Pick<Path.Path, "join"> = NodePath,
): XsimEnv => {
  const effectiveHome = env.HOME?.trim() || homeDirectory;
  const explicitState = env.XSIM_STATE_DIR?.trim();
  let stateDir: string;
  if (explicitState) {
    stateDir = explicitState;
  } else if (kind === "standalone") {
    const xdgStateHome = env.XDG_STATE_HOME?.trim();
    stateDir =
      xdgStateHome && isAbsolutePath(xdgStateHome)
        ? path.join(xdgStateHome, "xsim")
        : path.join(effectiveHome, ".local", "state", "xsim");
  } else {
    const toolboxStateDir = env.XTOOLBOX_STATE_DIR?.trim();
    const toolboxHome = env.XTOOLBOX_HOME?.trim();
    const xdgStateHome = env.XDG_STATE_HOME?.trim();
    stateDir = toolboxStateDir
      ? path.join(toolboxStateDir, "xsim")
      : toolboxHome
        ? path.join(toolboxHome, "state", "xsim")
        : xdgStateHome && isAbsolutePath(xdgStateHome)
          ? path.join(xdgStateHome, "xtoolbox", "xsim")
          : path.join(effectiveHome, ".local", "state", "xtoolbox", "xsim");
  }

  const explicitRuntimes = env.XSIM_RUNTIMES_DIR?.trim();
  const runtimesDir =
    explicitRuntimes || resolveXsimDataSubdir(kind, env, effectiveHome, path, "runtimes");

  const explicitAppleStore = env.XSIM_APPLE_STORE?.trim();
  const appleStore =
    explicitAppleStore || resolveXsimDataSubdir(kind, env, effectiveHome, path, "apple");

  return { stateDir, runtimesDir, appleStore };
};

/** Resolves the xsim state root directory (`XSIM_STATE_DIR` -> `XTOOLBOX_STATE_DIR` -> `XTOOLBOX_HOME` -> `XDG_STATE_HOME` -> default). */
export const resolveXsimStateDir = (
  env: Readonly<Record<string, string | undefined>>,
  homeDirectory: string,
  path: Pick<Path.Path, "join"> = NodePath,
  kind: XsimRunnerKind = "xtoolbox",
): string => resolveXsimEnv(kind, env, homeDirectory, path).stateDir;

const isUnixSocket = (candidate: string): boolean => {
  try {
    return NodeFS.statSync(candidate).isSocket();
  } catch {
    return false;
  }
};

const readOptionalUtf8 = (filePath: string): string | null => {
  try {
    return NodeFS.readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
};

/** Resolves the live `xsim-serve` Unix domain socket (`serve.sock`) for `udid`, or `null`. */
export const resolveXsimServeSocket = Effect.fn("XsimRuntime.resolveXsimServeSocket")(function* (
  stateDir: string,
  udid: string,
): Effect.fn.Return<string | null> {
  const deviceDir = NodePath.join(stateDir, "devices", udid);
  const metaPath = NodePath.join(deviceDir, "session.json");
  const raw = yield* Effect.sync(() => readOptionalUtf8(metaPath));
  if (raw !== null) {
    const parsed = yield* decodeXsimSessionMeta(raw).pipe(Effect.orElseSucceed(() => null));
    // A frozen xsim-serve leaves its socket on disk but cannot respond until simctl boot.
    if (parsed?.standby === true) return null;
    const socketDir = parsed?.socket_dir?.trim();
    if (socketDir) {
      const candidate = NodePath.join(socketDir, "serve.sock");
      if (isUnixSocket(candidate)) return candidate;
    }
  }
  const fallback = NodePath.join(deviceDir, "session", "serve.sock");
  return isUnixSocket(fallback) ? fallback : null;
});

export interface XsimBootPhaseUpdate {
  readonly message: string;
  readonly rank: number;
}

const XsimBootPhasesFileSchema = Schema.Struct({
  phases_ms: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
});
const decodeXsimBootPhasesFile = Schema.decodeUnknownOption(
  Schema.fromJsonString(XsimBootPhasesFileSchema),
);

/** Parses a single `xsim` stderr progress line into a normalized user-facing phase update. */
export const parseXsimBootPhase = (line: string): XsimBootPhaseUpdate | null => {
  const trimmed = line.trim();
  if (!trimmed) return null;
  if (/pulling\s+(?:xsim\s+)?runtime\s+image\b/i.test(trimmed)) {
    return { message: "Pulling runtime image...", rank: 1 };
  }
  if (
    /\[boot\s+[45]\/5\]/i.test(trimmed) ||
    /\bspringboard\b/i.test(trimmed) ||
    /\bfirst guest display frame rendered\b/i.test(trimmed)
  ) {
    return { message: "Waiting for SpringBoard...", rank: 3 };
  }
  if (
    /\[boot\s+[1-3]\/5\]/i.test(trimmed) ||
    /\bguest launchd environment initialized\b/i.test(trimmed) ||
    /\bstarting (?:host display|xsim|container|simulator)\b/i.test(trimmed)
  ) {
    return { message: "Starting simulator...", rank: 2 };
  }
  return null;
};

/** Formats a single `xsim` stderr line into a user-facing phase message, or `null`. */
export const parseXsimBootPhaseMessage = (line: string): string | null =>
  parseXsimBootPhase(line)?.message ?? null;

/** Parses `boot-phases.json` contents into a normalized boot phase update, or `null`. */
export const parseXsimBootPhasesFile = (raw: string): XsimBootPhaseUpdate | null => {
  const parsed = Option.getOrNull(decodeXsimBootPhasesFile(raw));
  const phases = parsed?.phases_ms;
  if (!phases) return null;
  if (
    typeof phases.first_frame_ms === "number" ||
    typeof phases.register_and_import_ui_ms === "number"
  ) {
    return { message: "Waiting for SpringBoard...", rank: 3 };
  }
  if (typeof phases.darlingserver_ready_ms === "number" || Object.keys(phases).length > 0) {
    return { message: "Starting simulator...", rank: 2 };
  }
  return null;
};

/** Reads the latest `boot-phases.json` phase for `udid` under `stateDir`, or `null`. */
export const resolveXsimBootPhase = (
  stateDir: string,
  udid: string,
): XsimBootPhaseUpdate | null => {
  for (const candidate of [
    NodePath.join(stateDir, "devices", udid, "session", "boot-phases.json"),
    NodePath.join(stateDir, "sessions", udid, "boot-phases.json"),
  ]) {
    const raw = readOptionalUtf8(candidate);
    if (raw !== null) {
      const phase = parseXsimBootPhasesFile(raw);
      if (phase) return phase;
    }
  }
  return null;
};

/** Formats a CoreSimulator runtime identifier such as `com.apple.CoreSimulator.SimRuntime.iOS-18-5`. */
export const formatRuntimeVersion = (runtimeKey: string): string => {
  const prefix = "com.apple.CoreSimulator.SimRuntime.";
  const tail = runtimeKey.startsWith(prefix) ? runtimeKey.slice(prefix.length) : runtimeKey;
  const match = /^([A-Za-z]+OS)-(\d+(?:-\d+)*)$/.exec(tail);
  if (match) {
    return `${match[1]} ${match[2]!.replaceAll("-", ".")}`;
  }
  return tail || "iOS";
};

/** Parses `simctl list devices --json` stdout into normalized `HostDevice` entries. */
export const parseSimctlDevicesJson = Effect.fn("XsimRuntime.parseSimctlDevicesJson")(function* (
  stdout: string,
) {
  const decoded = yield* decodeSimctlDevicesJson(stdout);
  const devices: Array<HostDevice> = [];
  for (const [runtimeKey, entries] of Object.entries(decoded.devices)) {
    const version = formatRuntimeVersion(runtimeKey);
    for (const entry of entries) {
      if (entry.isAvailable === false) continue;
      devices.push({
        id: DeviceId.make(entry.udid),
        platform: "ios",
        name: entry.name.trim() || entry.udid,
        version,
        booted: entry.state === "Booted",
        physical: false,
      });
    }
  }
  return devices;
});

const parseVersionTuple = (value: string): Array<number> =>
  value
    .split(/[^0-9]+/)
    .filter(Boolean)
    .map((segment) => Number.parseInt(segment, 10))
    .filter((segment) => Number.isFinite(segment));

const compareVersionDesc = (left: string, right: string): number => {
  const a = parseVersionTuple(left);
  const b = parseVersionTuple(right);
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    const diff = (b[i] ?? 0) - (a[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return right.localeCompare(left);
};

const inferRuntimeVersion = (runtime: {
  readonly identifier: string;
  readonly name?: string | undefined;
  readonly version?: string | undefined;
}): string => {
  const explicit = runtime.version?.trim();
  if (explicit) return explicit;
  const fromName = /\b(\d+(?:\.\d+)+)\b/.exec(runtime.name ?? "");
  if (fromName?.[1]) return fromName[1];
  const fromId = /\.([A-Za-z]+OS)-(\d+(?:-\d+)*)$/.exec(runtime.identifier);
  if (fromId?.[2]) return fromId[2].replaceAll("-", ".");
  return "";
};

const inferRuntimePlatform = (runtime: {
  readonly identifier: string;
  readonly name?: string | undefined;
  readonly platform?: string | undefined;
}): string => {
  const explicit = runtime.platform?.trim();
  if (explicit) return explicit;
  const fromId = /\.([A-Za-z]+OS)-\d/.exec(runtime.identifier);
  if (fromId?.[1]) return fromId[1];
  const fromName = /^([A-Za-z]+OS)\b/.exec(runtime.name?.trim() ?? "");
  if (fromName?.[1]) return fromName[1];
  return "";
};

/** Parses `simctl list runtimes --json` stdout into normalized runtime entries. */
export const parseSimctlRuntimesJson = Effect.fn("XsimRuntime.parseSimctlRuntimesJson")(function* (
  stdout: string,
) {
  const decoded = yield* decodeSimctlRuntimesJson(stdout);
  return decoded.runtimes.map((runtime): SimctlRuntime => ({
    identifier: runtime.identifier,
    name: runtime.name?.trim() || formatRuntimeVersion(runtime.identifier),
    version: inferRuntimeVersion(runtime),
    platform: inferRuntimePlatform(runtime),
    isAvailable: runtime.isAvailable !== false,
    supportedDeviceTypes: (runtime.supportedDeviceTypes ?? []).map((deviceType) => ({
      identifier: deviceType.identifier,
      name: deviceType.name,
      ...(deviceType.productFamily !== undefined
        ? { productFamily: deviceType.productFamily }
        : {}),
    })),
  }));
});

/** Parses `simctl list devicetypes --json` stdout into normalized device types. */
export const parseSimctlDeviceTypesJson = Effect.fn("XsimRuntime.parseSimctlDeviceTypesJson")(
  function* (stdout: string) {
    const decoded = yield* decodeSimctlDeviceTypesJson(stdout);
    return decoded.devicetypes.map((deviceType): SimctlDeviceType => ({
      identifier: deviceType.identifier,
      name: deviceType.name,
      ...(deviceType.productFamily !== undefined
        ? { productFamily: deviceType.productFamily }
        : {}),
    }));
  },
);

const isIosRuntime = (runtime: SimctlRuntime): boolean =>
  runtime.platform.toLowerCase() === "ios" ||
  runtime.identifier.includes(".iOS-") ||
  /^iOS\b/i.test(runtime.name);

const isIphoneDeviceType = (deviceType: SimctlDeviceType): boolean =>
  deviceType.productFamily?.toLowerCase() === "iphone" ||
  deviceType.identifier.includes("iPhone") ||
  /\biPhone\b/i.test(deviceType.name);

const iphoneGeneration = (name: string): number => {
  const match = /\biPhone\s+(\d+)/i.exec(name);
  return match?.[1] ? Number.parseInt(match[1], 10) : 0;
};

const compareIphonePreference = (left: SimctlDeviceType, right: SimctlDeviceType): number => {
  const leftSe = /\biPhone\s+SE\b/i.test(left.name) ? 1 : 0;
  const rightSe = /\biPhone\s+SE\b/i.test(right.name) ? 1 : 0;
  if (leftSe !== rightSe) return leftSe - rightSe;

  const genDiff = iphoneGeneration(right.name) - iphoneGeneration(left.name);
  if (genDiff !== 0) return genDiff;

  const variantPattern = /\b(Pro|Max|Plus|mini|Air)\b/i;
  const leftVariant = variantPattern.test(left.name) ? 1 : 0;
  const rightVariant = variantPattern.test(right.name) ? 1 : 0;
  if (leftVariant !== rightVariant) return leftVariant - rightVariant;

  return left.name.localeCompare(right.name);
};

/** Selects the newest available iOS runtime and default iPhone device type for simulator creation. */
export const selectDefaultIosRuntimeAndPhone = (
  runtimes: ReadonlyArray<SimctlRuntime>,
  deviceTypes: ReadonlyArray<SimctlDeviceType>,
): {
  readonly runtime: SimctlRuntime;
  readonly deviceType: SimctlDeviceType;
} | null => {
  const availableIosRuntimes = runtimes
    .filter((runtime) => runtime.isAvailable && isIosRuntime(runtime))
    .toSorted((a, b) => compareVersionDesc(a.version, b.version));

  for (const runtime of availableIosRuntimes) {
    const supportedPhones = runtime.supportedDeviceTypes.filter(isIphoneDeviceType);
    const pool =
      supportedPhones.length > 0 ? supportedPhones : deviceTypes.filter(isIphoneDeviceType);
    const preferred = pool.toSorted(compareIphonePreference)[0];
    if (preferred) {
      return { runtime, deviceType: preferred };
    }
  }
  return null;
};

/** Picks a simulator name based on `baseName` that avoids colliding with existing device names. */
export const pickUniqueSimulatorName = (
  baseName: string,
  existingNames: ReadonlyArray<string>,
): string => {
  const trimmedBase = baseName.trim() || "iPhone";
  const taken = new Set(existingNames.map((name) => name.trim().toLowerCase()));
  if (!taken.has(trimmedBase.toLowerCase())) return trimmedBase;
  for (let suffix = 2; suffix <= taken.size + 2; suffix += 1) {
    const candidate = `${trimmedBase} (${suffix})`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return `${trimmedBase} (${taken.size + 2})`;
};

const normalizeAxNode = (node: RawAxNode): XsimAxNode => ({
  type: node.type?.trim() || node.role?.trim() || "Unknown",
  frame: {
    x: node.frame?.x ?? 0,
    y: node.frame?.y ?? 0,
    width: node.frame?.width ?? 0,
    height: node.frame?.height ?? 0,
  },
  AXLabel: node.AXLabel ?? node.label ?? node.title ?? null,
  AXUniqueId: node.AXUniqueId ?? node.identifier ?? null,
  AXValue: node.AXValue ?? node.value ?? null,
  enabled: node.enabled ?? true,
  children: (node.children ?? []).map(normalizeAxNode),
});

/** Parses `xsim simctl a11y snapshot <udid> --json` or legacy `ax` output into normalized nodes. */
export const parseSimctlAxJson = Effect.fn("XsimRuntime.parseSimctlAxJson")(function* (
  stdout: string,
) {
  const trimmed = stdout.trim();
  if (!trimmed) return [] as ReadonlyArray<XsimAxNode>;
  const decoded = yield* decodeAxTreeJson(trimmed);
  if (!Array.isArray(decoded) && "nodes" in decoded) {
    const scale = decoded.scale && decoded.scale > 0 ? decoded.scale : 1;
    const rootWidth = decoded.screen_width_px > 0 ? decoded.screen_width_px / scale : 0;
    const rootHeight = decoded.screen_height_px > 0 ? decoded.screen_height_px / scale : 0;
    const children: ReadonlyArray<XsimAxNode> = decoded.nodes.map((node) => {
      const pt = node.bounds_pt ?? node.frame;
      const frame = pt
        ? {
            x: pt.x ?? 0,
            y: pt.y ?? 0,
            width: pt.width ?? 0,
            height: pt.height ?? 0,
          }
        : {
            x: (node.bounds_px?.x ?? 0) / scale,
            y: (node.bounds_px?.y ?? 0) / scale,
            width: (node.bounds_px?.width ?? 0) / scale,
            height: (node.bounds_px?.height ?? 0) / scale,
          };
      return {
        type: node.role?.trim() || node.type?.trim() || "Unknown",
        frame,
        AXLabel: node.label ?? node.title ?? null,
        AXUniqueId: node.identifier ?? node.ref_id ?? null,
        AXValue: node.value ?? null,
        enabled: node.enabled ?? true,
        children: [],
      };
    });
    return [
      {
        type: "Application",
        frame: { x: 0, y: 0, width: rootWidth, height: rootHeight },
        AXLabel: null,
        AXUniqueId: null,
        AXValue: null,
        enabled: true,
        children,
      },
    ];
  }
  const roots = Array.isArray(decoded) ? decoded : [decoded];
  return roots.map(normalizeAxNode);
});

const clampBasisPoints = (ratio: number): number => {
  if (!Number.isFinite(ratio)) return 0;
  return Math.max(0, Math.min(10_000, Math.round(ratio * 10_000)));
};

const packInputEvent = (type: number, flags: number, p1: number, p2: number): Uint8Array => {
  const bytes = new Uint8Array(6);
  bytes[0] = type & 0xff;
  bytes[1] = flags & 0xff;
  bytes[2] = (p1 >> 8) & 0xff;
  bytes[3] = p1 & 0xff;
  bytes[4] = (p2 >> 8) & 0xff;
  bytes[5] = p2 & 0xff;
  return bytes;
};

/** Encodes a semantic input event into `xsim-serve`'s 6-byte big-endian `POST /input` packet. */
export const encodeXsimInputEvent = (event: XsimInputEvent): Uint8Array => {
  switch (event.kind) {
    case "touchDown":
      return packInputEvent(1, 0, clampBasisPoints(event.x), clampBasisPoints(event.y));
    case "touchMove":
      return packInputEvent(2, 0, clampBasisPoints(event.x), clampBasisPoints(event.y));
    case "touchUp":
      return packInputEvent(3, 0, clampBasisPoints(event.x), clampBasisPoints(event.y));
    case "home":
      return packInputEvent(4, 0, 0, 0);
    case "keyPress":
      return packInputEvent(5, 0, event.usage & 0xffff, event.pressed ? 1 : 0);
    case "hardwareButton":
      return packInputEvent(9, event.pressed ? 1 : 0, event.button & 0xffff, 0);
    case "hardwareButtonTap":
      return packInputEvent(10, 0, event.button & 0xffff, 0);
    case "scrollDelta": {
      const signedDelta = Math.max(-128, Math.min(127, Math.trunc(event.deltaQuarterLines)));
      return packInputEvent(
        11,
        signedDelta & 0xff,
        clampBasisPoints(event.x),
        clampBasisPoints(event.y),
      );
    }
  }
};

const SHIFTED_SYMBOLS: Readonly<Record<string, number>> = {
  "!": 0x1e,
  "@": 0x1f,
  "#": 0x20,
  $: 0x21,
  "%": 0x22,
  "^": 0x23,
  "&": 0x24,
  "*": 0x25,
  "(": 0x26,
  ")": 0x27,
  _: 0x2d,
  "+": 0x2e,
  "{": 0x2f,
  "}": 0x30,
  "|": 0x31,
  ":": 0x33,
  '"': 0x34,
  "~": 0x35,
  "<": 0x36,
  ">": 0x37,
  "?": 0x38,
};

const UNSHIFTED_SYMBOLS: Readonly<Record<string, number>> = {
  "\n": 0x28,
  "\r": 0x28,
  "\b": 0x2a,
  "\t": 0x2b,
  " ": 0x2c,
  "-": 0x2d,
  "=": 0x2e,
  "[": 0x2f,
  "]": 0x30,
  "\\": 0x31,
  ";": 0x33,
  "'": 0x34,
  "`": 0x35,
  ",": 0x36,
  ".": 0x37,
  "/": 0x38,
};

/** Maps UTF-8 ASCII text into USB HID keyboard usage codes paired with Shift state. */
export const asciiToHidSequence = (text: string): ReadonlyArray<XsimHidKeyStep> => {
  const steps: Array<XsimHidKeyStep> = [];
  for (const ch of text) {
    const code = ch.charCodeAt(0);
    if (code >= 97 && code <= 122) {
      steps.push({ usage: 0x04 + (code - 97), shift: false });
      continue;
    }
    if (code >= 65 && code <= 90) {
      steps.push({ usage: 0x04 + (code - 65), shift: true });
      continue;
    }
    if (code >= 49 && code <= 57) {
      steps.push({ usage: 0x1e + (code - 49), shift: false });
      continue;
    }
    if (ch === "0") {
      steps.push({ usage: 0x27, shift: false });
      continue;
    }
    const shifted = SHIFTED_SYMBOLS[ch];
    if (shifted !== undefined) {
      steps.push({ usage: shifted, shift: true });
      continue;
    }
    const plain = UNSHIFTED_SYMBOLS[ch];
    if (plain !== undefined) {
      steps.push({ usage: plain, shift: false });
    }
  }
  return steps;
};

/** Sends a buffered HTTP request over an `xsim-serve` Unix domain socket. */
export const xsimUnixRequest = (
  socketPath: string,
  options: {
    readonly path: string;
    readonly method?: "GET" | "POST" | "HEAD";
    readonly body?: Buffer | Uint8Array | string | undefined;
    readonly headers?: Readonly<Record<string, string>> | undefined;
    readonly timeoutMs?: number | undefined;
  },
): Promise<XsimUnixHttpResponse> =>
  new Promise((resolve, reject) => {
    const bodyBuffer =
      options.body === undefined
        ? undefined
        : typeof options.body === "string"
          ? Buffer.from(options.body, "utf8")
          : Buffer.from(options.body);
    const req = NodeHttp.request(
      {
        socketPath,
        path: options.path,
        method: options.method ?? "GET",
        headers: {
          ...(bodyBuffer !== undefined ? { "content-length": String(bodyBuffer.byteLength) } : {}),
          ...options.headers,
        },
        timeout: options.timeoutMs ?? 5_000,
      },
      (res) => {
        const chunks: Array<Buffer> = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          resolve({
            status: res.statusCode ?? 500,
            headers: res.headers,
            body: Buffer.concat(chunks),
          });
        });
        res.on("error", reject);
      },
    );
    req.on("timeout", () => {
      req.destroy(new Error(`Unix socket request timed out: ${options.path}`));
    });
    req.on("error", reject);
    if (bodyBuffer !== undefined) {
      req.write(bodyBuffer);
    }
    req.end();
  });

/** Opens a streaming GET request against an `xsim-serve` Unix domain socket. */
export const xsimUnixStream = (
  socketPath: string,
  path: string,
  onResponse: (res: NodeHttp.IncomingMessage) => void,
  onError: (err: Error) => void,
): NodeHttp.ClientRequest => {
  const req = NodeHttp.request(
    {
      socketPath,
      path,
      method: "GET",
    },
    (res) => {
      onResponse(res);
    },
  );
  req.on("error", onError);
  req.end();
  return req;
};

/** Extracts individual JPEG frames from an `xsim-serve` multipart MJPEG byte stream. */
export const attachJpegStreamParser = (
  readable: NodeJS.ReadableStream,
  onFrame: (jpeg: Buffer) => void,
): (() => void) => {
  let buffer: Buffer<ArrayBufferLike> = Buffer.alloc(0);

  const onData = (chunk: Buffer) => {
    buffer = buffer.byteLength === 0 ? chunk : Buffer.concat([buffer, chunk]);
    while (buffer.byteLength >= 4) {
      const soi = buffer.indexOf(Buffer.from([0xff, 0xd8]));
      if (soi === -1) {
        buffer = Buffer.alloc(0);
        return;
      }
      if (soi > 0) {
        buffer = buffer.subarray(soi);
      }
      const eoi = buffer.indexOf(Buffer.from([0xff, 0xd9]), 2);
      if (eoi === -1) {
        return;
      }
      const frame = Buffer.from(buffer.subarray(0, eoi + 2));
      buffer = buffer.subarray(eoi + 2);
      onFrame(frame);
    }
  };

  readable.on("data", onData);
  return () => {
    readable.off("data", onData);
    buffer = Buffer.alloc(0);
  };
};

export const XSIM_XSF0_HEADER_LEN = 25;
export const XSIM_XSF0_CODEC_H264 = 1;
export const XSIM_XSF0_CODEC_MJPEG = 2;
const XSIM_XSF0_MAX_PAYLOAD_BYTES = 16 * 1024 * 1024;
const XSIM_XSF0_MAGIC = Buffer.from("XSF0", "ascii");

export interface XsimXsf0Frame {
  readonly codec: number;
  readonly width: number;
  readonly height: number;
  readonly seq: bigint;
  readonly payload: Buffer;
}

export interface AvccAccessUnitParts {
  readonly sps: Buffer | null;
  readonly pps: Buffer | null;
  readonly isKeyframe: boolean;
  readonly samplePayload: Buffer;
}

/** Parses 25-byte `XSF0` video packets from an `xsim-serve` stream into typed frames. */
export const attachXsf0StreamParser = (
  readable: NodeJS.ReadableStream,
  onFrame: (frame: XsimXsf0Frame) => void,
  onError?: (err: Error) => void,
): (() => void) => {
  let buffer: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  let detached = false;

  const detach = () => {
    if (detached) return;
    detached = true;
    readable.off("data", onData);
    buffer = Buffer.alloc(0);
  };

  const fail = (message: string) => {
    detach();
    onError?.(new Error(message));
  };

  const onData = (chunk: Buffer) => {
    if (detached) return;
    buffer = buffer.byteLength === 0 ? chunk : Buffer.concat([buffer, chunk]);
    while (buffer.byteLength >= XSIM_XSF0_HEADER_LEN) {
      if (!buffer.subarray(0, 4).equals(XSIM_XSF0_MAGIC)) {
        fail("Invalid XSF0 stream magic");
        return;
      }
      const codec = buffer[4]!;
      const width = buffer.readUInt32BE(5);
      const height = buffer.readUInt32BE(9);
      const seq = buffer.readBigUInt64BE(13);
      const payloadLen = buffer.readUInt32BE(21);
      if (
        (codec !== XSIM_XSF0_CODEC_H264 && codec !== XSIM_XSF0_CODEC_MJPEG) ||
        width === 0 ||
        height === 0 ||
        payloadLen > XSIM_XSF0_MAX_PAYLOAD_BYTES
      ) {
        fail(`Invalid XSF0 header (codec=${codec}, ${width}x${height}, len=${payloadLen})`);
        return;
      }
      if (buffer.byteLength < XSIM_XSF0_HEADER_LEN + payloadLen) {
        return;
      }
      const payload = Buffer.from(
        buffer.subarray(XSIM_XSF0_HEADER_LEN, XSIM_XSF0_HEADER_LEN + payloadLen),
      );
      buffer = buffer.subarray(XSIM_XSF0_HEADER_LEN + payloadLen);
      onFrame({ codec, width, height, seq, payload });
      if (detached) return;
    }
  };

  readable.on("data", onData);
  return detach;
};

/** Splits an `xsim-serve` 4-byte length-prefixed AVCC access unit into SPS/PPS parameter sets and slice NALs. */
export const parseAvccAccessUnit = (avccPayload: Buffer): AvccAccessUnitParts => {
  let sps: Buffer | null = null;
  let pps: Buffer | null = null;
  let isKeyframe = false;
  const sampleChunks: Array<Buffer> = [];
  let offset = 0;

  while (offset + 4 <= avccPayload.byteLength) {
    const nalLen = avccPayload.readUInt32BE(offset);
    if (nalLen === 0 || offset + 4 + nalLen > avccPayload.byteLength) {
      break;
    }
    const nal = avccPayload.subarray(offset + 4, offset + 4 + nalLen);
    const nalType = nal[0]! & 0x1f;
    if (nalType === 7) {
      sps = Buffer.from(nal);
    } else if (nalType === 8) {
      pps = Buffer.from(nal);
    } else {
      if (nalType === 5) {
        isKeyframe = true;
      }
      sampleChunks.push(avccPayload.subarray(offset, offset + 4 + nalLen));
    }
    offset += 4 + nalLen;
  }

  return {
    sps,
    pps,
    isKeyframe,
    samplePayload: sampleChunks.length === 0 ? Buffer.alloc(0) : Buffer.concat(sampleChunks),
  };
};

/** Encodes ISO/IEC 14496-15 `AVCDecoderConfigurationRecord` (`avcC`) from single SPS and PPS NAL units. */
export const buildAvcDecoderConfigRecord = (sps: Buffer, pps: Buffer): Buffer | null => {
  if (
    sps.byteLength < 4 ||
    pps.byteLength < 1 ||
    sps.byteLength > 0xffff ||
    pps.byteLength > 0xffff
  ) {
    return null;
  }
  const record = Buffer.allocUnsafe(11 + sps.byteLength + pps.byteLength);
  record[0] = 0x01;
  record[1] = sps[1]!;
  record[2] = sps[2]!;
  record[3] = sps[3]!;
  record[4] = 0xff;
  record[5] = 0xe1;
  record.writeUInt16BE(sps.byteLength, 6);
  sps.copy(record, 8);
  const ppsOffset = 8 + sps.byteLength;
  record[ppsOffset] = 0x01;
  record.writeUInt16BE(pps.byteLength, ppsOffset + 1);
  pps.copy(record, ppsOffset + 3);
  return record;
};

/** Encodes a single RFC 6455 masked client WebSocket frame. */
export const encodeWsClientFrame = (opcode: number, payload: Uint8Array): Buffer => {
  const len = payload.byteLength;
  let header: Buffer;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 0x80 | len;
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  const mask = NodeCrypto.randomBytes(4);
  const masked = Buffer.from(payload);
  for (let i = 0; i < masked.byteLength; i += 1) {
    masked[i] = masked[i]! ^ mask[i % 4]!;
  }
  return Buffer.concat([header, mask, masked]);
};
