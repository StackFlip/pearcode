import { DeviceHostUpdates } from "./DeviceHostUpdates";
import { AuthOrchestrationOperateScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  DeviceHostId,
  DeviceIosSimulatorOptions,
  DevicePlatform,
  DeviceServiceState,
} from "@t3tools/contracts/device";
import { Check, CircleAlert, SlidersHorizontal } from "lucide-react";
import { useAtomMount } from "@effect/atom-react";
import { mSource, msg, T, useGT, useMessages, Var } from "gt-react";
import { useState } from "react";

import { startPanelOpen } from "~/rightPanelStore";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { DialogClose } from "~/components/ui/dialog";
import { WizardHeader, WizardPanel, WizardSteps, WizardFooter } from "~/components/ui/wizard";
import { Spinner } from "~/components/ui/spinner";
import { Switch } from "~/components/ui/switch";
import { deviceEnvironment, deviceHostProbeAtom, NO_DEVICE_PROBE_ATOM } from "~/state/device";
import { formatEnvironmentQueryError } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import {
  readEnvironmentScope,
  useEnvironmentScope,
  useEnvironmentScopeDenied,
} from "~/state/session";
import { cn } from "~/lib/utils";
import type { MessageResolver } from "~/i18n/messages";

const platformName = (platform: DevicePlatform) => (platform === "ios" ? "iOS" : "Android");

const deviceHubDescription = msg(
  "Enable this environment to open simulators and emulators, whether they run here or on a remote device host.",
);
const agentDeviceDescription = msg(
  "Allow new agent sessions in this environment to start and control local and remote devices, with required tools set up automatically.",
);

/** Platforms whose latest listing on a ready host may be missing devices. */
export const incompleteListings = (
  status: DeviceServiceState["hostStatuses"][string] | undefined,
) =>
  (["ios", "android"] as const).filter(
    (platform) =>
      status?.status === "ready" &&
      (status.incompletePlatforms?.includes(platform) ||
        (platform === "android" && status.androidDiscoveryIncomplete === true)),
  );

export const isAndroidDiscoveryUncertain = (state: DeviceServiceState) =>
  Object.values(state.hostStatuses).some((status) =>
    incompleteListings(status).includes("android"),
  );

/**
 * `hostStatus` only tracks this machine. A machine without simulator tooling never
 * starts its own hub, so setup and the panel must also count remote device hosts.
 */
export function deviceHubReadiness(state: DeviceServiceState) {
  const statuses = Object.values(state.hostStatuses).map((host) => host.status);
  const ready = state.hostStatus === "ready" || statuses.includes("ready");
  const busy =
    !ready &&
    [state.hostStatus, ...statuses].some(
      (status) => status === "installing" || status === "starting",
    );
  return { ready, busy };
}

/** A ready host keeps its devices usable but may still carry a discovery warning. */
function deviceHostDiagnostics(
  hosts: ReadonlyArray<Pick<DeviceServiceState["hosts"][number], "id" | "label">>,
  hostStatuses: DeviceServiceState["hostStatuses"],
) {
  return hosts.flatMap((host) => {
    const status = hostStatuses[host.id];
    return status?.status === "ready" && status.detail
      ? [{ hostId: host.id, label: host.label, detail: status.detail }]
      : [];
  });
}

function DeviceHostDiagnostics(props: {
  readonly hosts: ReadonlyArray<Pick<DeviceServiceState["hosts"][number], "id" | "label">>;
  readonly hostStatuses: DeviceServiceState["hostStatuses"];
  readonly className?: string;
}) {
  const diagnostics = deviceHostDiagnostics(props.hosts, props.hostStatuses);
  if (diagnostics.length === 0) return null;
  return (
    <div role="status" className={cn("space-y-1 text-xs text-muted-foreground", props.className)}>
      {diagnostics.map(({ hostId, label, detail }) => (
        <p key={hostId} className="whitespace-pre-line break-words">
          <T>
            <Var>{label}</Var>: <Var>{detail}</Var>
          </T>
        </p>
      ))}
    </div>
  );
}

/** Components pass `useMessages()` so the message follows a language switch. */
export function platformSetupStatus(
  state: DeviceServiceState,
  platform: DevicePlatform,
  resolve: MessageResolver = mSource,
) {
  const hasDevices = state.devices.some((device) => device.platform === platform);
  if (platform === "android" && !hasDevices && isAndroidDiscoveryUncertain(state)) {
    return {
      ready: false,
      message: resolve(
        msg("The Android device list may be incomplete. Check the device host and try again."),
      ),
    };
  }
  const availabilities = state.hosts.flatMap((host) =>
    host.platforms
      .filter((candidate) => candidate.platform === platform)
      .map((candidate) => ({ ...candidate, host })),
  );
  const supportingAvailabilities = availabilities.filter((candidate) => candidate.available);
  const supportingHosts = supportingAvailabilities.map((candidate) => candidate.host);
  const usesXsim =
    platform === "ios" &&
    supportingAvailabilities.some((candidate) => candidate.runtime === "xsim") &&
    supportingAvailabilities.every((candidate) => candidate.runtime === "xsim");
  if (supportingHosts.length === 0) {
    return {
      ready: false,
      message:
        availabilities[0]?.reason ??
        resolve(msg`${{ platform: platformName(platform) }} support was not detected.`),
    };
  }
  const readyHosts = supportingHosts.filter(
    (host) =>
      state.hostStatuses[host.id]?.status === "ready" ||
      (host.kind === "local" && state.hostStatus === "ready"),
  );
  if (readyHosts.length > 0 && !hasDevices) {
    if (
      readyHosts.some((host) =>
        state.hostStatuses[host.id]?.incompletePlatforms?.includes(platform),
      )
    ) {
      return {
        ready: false,
        message: resolve(
          msg`No ${{ platform: platformName(platform) }} devices were listed because device discovery reported a problem.`,
        ),
      };
    }
    return {
      ready: false,
      message:
        platform === "ios"
          ? usesXsim
            ? resolve(
                msg(
                  "xsim is installed, but no iOS Simulator device was found. Create one below, or check XSIM_STATE_DIR / xtoolbox.",
                ),
              )
            : resolve(
                msg(
                  "Xcode is installed, but no iOS Simulator is available. Install a runtime in Xcode Settings → Components.",
                ),
              )
          : resolve(
              msg(
                "The Android SDK is installed, but no Android device was found. Connect a phone with USB debugging on, or create a virtual device in Android Studio → Device Manager.",
              ),
            ),
    };
  }
  const remoteHost = supportingHosts.every((host) => host.kind !== "local")
    ? supportingHosts[0]
    : undefined;
  const host = remoteHost?.label;
  return {
    ready: true,
    message:
      remoteHost?.kind === "eas"
        ? platform === "ios"
          ? resolve(msg`${{ host }} starts iOS Simulators in the cloud with Expo Simulators.`)
          : resolve(msg`${{ host }} starts Android emulators in the cloud with Expo Simulators.`)
        : platform === "ios"
          ? usesXsim
            ? host
              ? resolve(msg`xsim and iOS Simulator are available on ${{ host }}.`)
              : resolve(msg("xsim and iOS Simulator are available."))
            : host
              ? resolve(msg`Xcode and iOS Simulator are available on ${{ host }}.`)
              : resolve(msg("Xcode and iOS Simulator are available."))
          : host
            ? resolve(msg`The Android SDK and Emulator are available on ${{ host }}.`)
            : resolve(msg("The Android SDK is available.")),
  };
}

export function DeviceSetup(props: {
  readonly environmentId: EnvironmentId;
  readonly state: DeviceServiceState;
  readonly onComplete?: () => void;
}) {
  const canConfigure = useEnvironmentScope(props.environmentId, AuthSettingsWriteScope);
  const gt = useGT();
  const m = useMessages();
  const configure = useAtomCommand(deviceEnvironment.configure);
  const list = useAtomCommand(deviceEnvironment.list, { reportFailure: false });
  const [pending, setPending] = useState<"hub" | "check" | "agent" | "complete" | null>(null);
  const [step, setStep] = useState(0);
  const enabled = props.state.hostStatus !== "disabled";
  const { ready, busy } = deviceHubReadiness(props.state);
  const localPlatformsUnavailable = props.state.hosts.some(
    (host) => host.kind === "local" && !host.platforms.some((platform) => platform.available),
  );

  useAtomMount(enabled ? deviceHostProbeAtom(props.environmentId) : NO_DEVICE_PROBE_ATOM);

  const update = async (
    kind: NonNullable<typeof pending>,
    input: { enabled?: boolean; agentAccessEnabled?: boolean; onboardingCompleted?: boolean },
  ) => {
    if (!readEnvironmentScope(props.environmentId, AuthSettingsWriteScope)) return;
    setPending(kind);
    const openPanel = startPanelOpen();
    const result = await configure({ environmentId: props.environmentId, input });
    setPending(null);
    if (kind === "complete" && result._tag === "Success") openPanel(() => props.onComplete?.());
  };

  return (
    <>
      <WizardHeader
        title={gt`Set up devices`}
        description={gt`Review what runs on this environment before using simulators and emulators.`}
      >
        <WizardSteps
          steps={[gt`Device hub`, gt`Simulators`, gt`Agent access`]}
          currentStep={step}
          onStepChange={setStep}
          isStepDisabled={(requested) => busy || pending !== null || requested > step}
        />
      </WizardHeader>

      <WizardPanel>
        <DeviceHostUpdates state={props.state} environmentId={props.environmentId} />
        {step === 0 ? (
          <section className="space-y-3 text-sm">
            <h3 className="font-medium">
              <T>Enable the device hub</T>
            </h3>
            <div className="flex items-start justify-between gap-4">
              <p className="text-muted-foreground">{m(deviceHubDescription)}</p>
              <Switch
                checked={enabled}
                disabled={!canConfigure || busy || pending !== null}
                aria-label={gt`Enable device hub`}
                onCheckedChange={(checked) =>
                  void update("hub", {
                    enabled: Boolean(checked),
                    ...(checked ? {} : { agentAccessEnabled: false }),
                  })
                }
              />
            </div>
            <DeviceHubSetupStatus
              state={props.state}
              pending={pending === "hub" || (busy && pending !== "agent")}
            />
          </section>
        ) : null}

        {step === 1 || (step === 0 && enabled && localPlatformsUnavailable) ? (
          <section className={cn("space-y-3 text-sm", step === 0 && "mt-4")}>
            <h3 className="font-medium">
              <T>Check simulator support</T>
            </h3>
            <DevicePlatformSetup
              environmentId={props.environmentId}
              state={props.state}
              checking={pending === "check"}
              disabled={!enabled || busy || pending !== null}
              onCheck={() => {
                setPending("check");
                void list({ environmentId: props.environmentId, input: {} }).finally(() =>
                  setPending(null),
                );
              }}
            />
          </section>
        ) : null}

        {step === 2 ? (
          <section className="space-y-3 text-sm">
            <h3 className="font-medium">
              <T>Allow agent control</T>
            </h3>
            <div className="flex items-start justify-between gap-4">
              <p className="text-muted-foreground">{m(agentDeviceDescription)}</p>
              <Switch
                checked={props.state.agentAccessEnabled}
                disabled={!canConfigure || !enabled || busy || pending !== null}
                aria-label={gt`Allow agents to control devices`}
                onCheckedChange={(checked) =>
                  void update("agent", { agentAccessEnabled: Boolean(checked) })
                }
              />
            </div>
            <AgentDeviceSetupStatus state={props.state} pending={pending === "agent"} />
            <p className="text-xs text-muted-foreground">
              <T>Leave this off to keep manual device controls without giving agents access.</T>
            </p>
          </section>
        ) : null}
        {props.state.hostStatus === "failed" && props.state.hostStatusDetail ? (
          <p role="alert" className="mt-3 text-xs text-destructive">
            {props.state.hostStatusDetail}
          </p>
        ) : null}
      </WizardPanel>

      <WizardFooter>
        {step === 0 ? (
          <DialogClose render={<Button variant="outline" />}>
            <T>Cancel</T>
          </DialogClose>
        ) : (
          <Button
            variant="outline"
            disabled={busy || pending !== null}
            onClick={() => setStep(step - 1)}
          >
            <T>Back</T>
          </Button>
        )}
        {step < 2 ? (
          <Button disabled={!ready || pending !== null} onClick={() => setStep(step + 1)}>
            <T>Continue</T>
          </Button>
        ) : (
          <Button
            disabled={!canConfigure || !ready || pending !== null}
            onClick={() => void update("complete", { onboardingCompleted: true })}
          >
            {pending === "complete" ? gt`Saving…` : gt`Done`}
          </Button>
        )}
      </WizardFooter>
    </>
  );
}

export function DeviceHubSetupStatus({
  state,
  pending,
  compact = false,
}: {
  readonly state: DeviceServiceState;
  readonly pending: boolean;
  readonly compact?: boolean;
}) {
  const gt = useGT();
  if (!pending && !deviceHubReadiness(state).ready) return null;
  return (
    <p role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
      {pending ? <Spinner size="xs" /> : <Check className="size-3 text-success" />}
      {pending
        ? state.hostStatus === "installing"
          ? compact
            ? gt`Installing…`
            : gt`Installing device hub…`
          : state.hostStatus === "starting"
            ? compact
              ? gt`Starting…`
              : gt`Starting device hub…`
            : compact
              ? gt`Updating…`
              : gt`Updating device hub…`
        : gt`Device hub is ready.`}
    </p>
  );
}

export function iosSimulatorCreationTarget(state: DeviceServiceState): {
  readonly hostId: DeviceHostId;
  readonly runtime: "xcode" | "xsim";
} | null {
  const readyHosts = state.hosts.filter((host) => {
    if (host.kind !== "local" && host.kind !== "ssh") return false;
    const ready =
      state.hostStatuses[host.id]?.status === "ready" ||
      (host.kind === "local" && state.hostStatus === "ready");
    if (!ready) return false;
    if (state.hostStatuses[host.id]?.incompletePlatforms?.includes("ios")) return false;
    return true;
  });
  for (const host of readyHosts) {
    const ios = host.platforms.find(
      (platform) => platform.platform === "ios" && platform.available,
    );
    if (ios) {
      return { hostId: host.id, runtime: ios.runtime ?? "xcode" };
    }
  }
  return null;
}

function SimulatorSelect(props: {
  readonly label: string;
  readonly options: ReadonlyArray<{ identifier: string; name: string }>;
  readonly value: { identifier: string; name: string };
  readonly disabled: boolean;
  readonly onChange: (identifier: string) => void;
}) {
  return (
    <Select
      value={props.value.identifier}
      disabled={props.disabled || props.options.length === 1}
      onValueChange={(value) => {
        if (value) props.onChange(value);
      }}
    >
      <SelectTrigger size="sm" aria-label={props.label}>
        <SelectValue>{props.value.name}</SelectValue>
      </SelectTrigger>
      <SelectPopup alignItemWithTrigger={false}>
        {props.options.map((option) => (
          <SelectItem key={option.identifier} value={option.identifier}>
            {option.name}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

type CreateIosSimulatorProps = {
  readonly environmentId: EnvironmentId;
  readonly disabled?: boolean;
  readonly align?: "start" | "center";
  readonly size?: "sm" | "compact";
};

export function CreateIosSimulatorAction({
  state,
  ...props
}: CreateIosSimulatorProps & {
  readonly state: DeviceServiceState;
}) {
  const target = iosSimulatorCreationTarget(state);
  return target ? (
    <SimulatorCreator
      key={JSON.stringify([props.environmentId, target.hostId])}
      {...props}
      hostId={target.hostId}
    />
  ) : null;
}

function SimulatorCreator(props: CreateIosSimulatorProps & { readonly hostId: DeviceHostId }) {
  const m = useMessages();
  const gt = useGT();
  const createIosSimulator = useAtomCommand(deviceEnvironment.createIosSimulator, {
    reportFailure: false,
  });
  const createDenied = useEnvironmentScopeDenied(
    props.environmentId,
    AuthOrchestrationOperateScope,
  );
  const listOptions = useAtomCommand(deviceEnvironment.listIosSimulatorOptions, {
    reportFailure: false,
  });
  const [pending, setPending] = useState<"list" | "create" | null>(null);
  const [missingRuntime, setMissingRuntime] = useState<"xcode" | "xsim" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [options, setOptions] = useState<DeviceIosSimulatorOptions | null>(null);
  const [runtimeId, setRuntimeId] = useState<string | null>(null);
  const [modelId, setModelId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const runtime =
    options?.runtimes.find((entry) => entry.identifier === runtimeId) ?? options?.runtimes[0];
  const model =
    runtime?.deviceTypes.find((entry) => entry.identifier === modelId) ?? runtime?.deviceTypes[0];
  const disabled = pending !== null || props.disabled === true || createDenied;
  const request = { environmentId: props.environmentId, input: { hostId: props.hostId } };

  const toggleOptions = async () => {
    if (disabled) return;
    setMissingRuntime(null);
    setError(null);
    if (options) {
      setOptions(null);
      return;
    }
    setPending("list");
    const result = await listOptions(request);
    setPending(null);
    if (result._tag === "Failure") {
      setError(formatEnvironmentQueryError(result.cause, m));
    } else if (!result.value.runtimes.length) {
      setMissingRuntime(result.value.runtime);
    } else {
      setRuntimeId(null);
      setModelId(null);
      setName("");
      setOptions(result.value);
    }
  };

  const handleCreate = async () => {
    if (disabled) return;
    setPending("create");
    setMissingRuntime(null);
    setError(null);
    const result = await createIosSimulator(
      runtime && model
        ? {
            environmentId: props.environmentId,
            input: {
              hostId: props.hostId,
              runtimeIdentifier: runtime.identifier,
              deviceTypeIdentifier: model.identifier,
              ...(name.trim() ? { name: name.trim() } : {}),
            },
          }
        : request,
    );
    setPending(null);
    if (result._tag === "Failure") {
      setError(formatEnvironmentQueryError(result.cause, m));
      return;
    }
    setOptions(null);
    if (result.value.status === "missing_runtime") {
      setMissingRuntime(result.value.runtime);
    }
  };

  const centered = props.align === "center";
  return (
    <div
      className={cn(
        "flex flex-col gap-2",
        centered ? "items-center text-center" : "items-start text-left",
      )}
    >
      {options && runtime && model ? (
        <div className="grid w-60 max-w-full gap-2">
          <SimulatorSelect
            label={gt`iOS runtime`}
            options={options.runtimes}
            value={runtime}
            disabled={disabled}
            onChange={setRuntimeId}
          />
          <SimulatorSelect
            label={gt`iPhone model`}
            options={runtime.deviceTypes}
            value={model}
            disabled={disabled}
            onChange={setModelId}
          />
          <Input
            size="sm"
            aria-label={gt`Simulator name`}
            placeholder={gt`Simulator name`}
            disabled={disabled}
            maxLength={128}
            value={name}
            onValueChange={setName}
          />
        </div>
      ) : null}
      <div className="flex items-center gap-1">
        <Button
          size={props.size ?? "sm"}
          variant="outline"
          disabled={disabled}
          onClick={() => void handleCreate()}
        >
          {pending === "create" ? <Spinner size="xs" /> : null}
          {pending === "create" ? gt`Creating iPhone simulator…` : gt`Create iPhone simulator`}
        </Button>
        <Button
          size="icon-sm"
          variant={options ? "secondary" : "outline"}
          disabled={disabled}
          aria-label={gt`Simulator options`}
          title={gt`Simulator options`}
          aria-expanded={options !== null}
          onClick={() => void toggleOptions()}
        >
          {pending === "list" ? <Spinner size="xs" /> : <SlidersHorizontal />}
        </Button>
      </div>
      {missingRuntime === "xsim" ? (
        <p className="max-w-sm text-xs text-muted-foreground">
          <T>
            No iOS simulator runtime is installed. Download one with{" "}
            <code className="rounded bg-muted px-1 py-px font-mono text-2xs text-foreground">
              <Var>{"xtoolbox apple download <ver> --kind simulator"}</Var>
            </code>{" "}
            and stage it with{" "}
            <code className="rounded bg-muted px-1 py-px font-mono text-2xs text-foreground">
              <Var>{"xtoolbox simctl runtime add <dmg>"}</Var>
            </code>
            , then try again.
          </T>
        </p>
      ) : missingRuntime === "xcode" ? (
        <p className="max-w-sm text-xs text-muted-foreground">
          <T>
            No iOS simulator runtime is installed. Install an iOS runtime in Xcode Settings →
            Components, then try again.
          </T>
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="max-w-sm text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function DevicePlatformSetup(props: {
  readonly environmentId: EnvironmentId;
  readonly state: DeviceServiceState;
  readonly checking: boolean;
  readonly disabled: boolean;
  readonly onCheck: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  return (
    <div className="space-y-3">
      <PlatformStatus platform="iOS" status={platformSetupStatus(props.state, "ios", m)} />
      <PlatformStatus platform="Android" status={platformSetupStatus(props.state, "android", m)} />
      <DeviceHostDiagnostics hosts={props.state.hosts} hostStatuses={props.state.hostStatuses} />
      <p className="text-xs text-muted-foreground">
        <T>You can use either platform. Fixing a missing platform does not block the other one.</T>
      </p>
      <div className="flex flex-wrap items-start gap-2">
        <Button size="compact" variant="outline" disabled={props.disabled} onClick={props.onCheck}>
          {props.checking ? <Spinner size="xs" /> : null}
          {props.checking ? gt`Checking…` : gt`Check again`}
        </Button>
        <CreateIosSimulatorAction
          environmentId={props.environmentId}
          state={props.state}
          disabled={props.disabled}
          size="compact"
        />
      </div>
    </div>
  );
}

export function AgentDeviceSetupStatus(props: {
  readonly state: DeviceServiceState;
  readonly pending: boolean;
  readonly compact?: boolean;
}) {
  const gt = useGT();
  if (props.pending) {
    const label =
      props.state.hostStatus === "installing"
        ? props.compact
          ? gt`Installing…`
          : gt`Installing agent tools…`
        : props.state.hostStatus === "starting"
          ? props.compact
            ? gt`Starting…`
            : gt`Starting agent tools…`
          : props.compact
            ? gt`Updating…`
            : gt`Updating agent access…`;
    return (
      <p role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
        <Spinner size="xs" />
        {label}
      </p>
    );
  }
  if (
    props.state.agentAccessEnabled &&
    deviceHubReadiness(props.state).ready &&
    props.state.hosts.some((host) => host.agentDeviceInstalled)
  ) {
    return (
      <p role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
        <Check className="size-3 text-success" />
        <T>Agent tools are ready.</T>
      </p>
    );
  }
  return null;
}

function PlatformStatus(props: {
  readonly platform: string;
  readonly status: { readonly ready: boolean; readonly message: string };
  readonly compact?: boolean;
}) {
  const gt = useGT();
  return (
    <div
      className={cn("flex gap-2", !props.compact && "rounded-md border border-border/60 px-3 py-2")}
    >
      {props.status.ready ? (
        <Check className="mt-0.5 size-4 shrink-0 text-success" />
      ) : (
        <CircleAlert className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      )}
      <div className={cn(props.compact && props.status.ready && "flex items-center gap-2")}>
        <p className="font-medium">{props.platform}</p>
        <p className="text-xs text-muted-foreground">
          {props.compact && props.status.ready
            ? gt({ context: "platform status" })`Ready`
            : props.status.message}
        </p>
      </div>
    </div>
  );
}
