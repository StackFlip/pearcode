import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { DeviceIosSimulatorOptions, DeviceServiceState } from "@t3tools/contracts/device";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import type { RightPanelSurface } from "~/rightPanelStore";

import { act, render } from "../../../test/render";

import type { DeviceViewControls } from "./DeviceStreamView";
import { DevicePanel } from "./DevicePanel";
import "~/index.css";

type CommandResult =
  | {
      _tag: "Success";
      value:
        | DeviceIosSimulatorOptions
        | { hostId: string; deviceId: string }
        | {
            status: "created";
            hostId: string;
            deviceId: string;
            name: string;
            runtimeVersion: string;
          }
        | { status: "missing_runtime"; hostId: string; runtime: "xcode" | "xsim" };
    }
  | { _tag: "Failure"; cause: unknown };
const mocks = vi.hoisted(() => ({
  open: vi.fn<(request: unknown) => Promise<CommandResult>>(),
  close: vi.fn<(request: unknown) => Promise<CommandResult>>(),
  list: vi.fn<(request: unknown) => Promise<CommandResult>>(),
  shutdown: vi.fn<(request: unknown) => Promise<CommandResult>>(),
  listIosSimulatorOptions: vi.fn<(request: unknown) => Promise<CommandResult>>(),
  createIosSimulator: vi.fn<(request: unknown) => Promise<CommandResult>>(),
  pressButton: vi.fn(),
  rotate: vi.fn(),
  openDevice: vi.fn(),
  closeSurface: vi.fn(),
  closeStoppedDevice: vi.fn(),
}));
const phone = {
  hostId: "local",
  id: "phone",
  name: "Phone",
  platform: "ios",
  version: "iOS 19",
  booted: false,
  physical: false,
} as const;
const deviceState: DeviceServiceState = {
  hosts: [
    {
      id: "local",
      kind: "local",
      label: "This Mac",
      platforms: [{ platform: "ios", available: true }],
      hubInstalled: true,
      agentDeviceInstalled: true,
    },
  ],
  hostStatus: "ready",
  hostStatuses: { local: { status: "ready" } },
  devices: [phone],
  sessions: [
    {
      threadId: ThreadId.make("thread-1"),
      hostId: "local",
      deviceId: "phone",
      platform: "ios",
      openedAt: "2026-01-01T00:00:00.000Z",
    },
  ],
  onboardingCompleted: true,
  agentAccessEnabled: true,
  hubBasePath: "/api/device-hub",
  revision: 1,
};
let currentState = deviceState;
// One probe per environment, however many views mount it; each probe sends one list.
vi.mock("~/state/device", async () => {
  const Effect = await import("effect/Effect");
  const { AsyncResult, Atom } = await import("effect/reactivity");
  return {
    deviceEnvironment: {
      list: "list",
      open: "open",
      close: "close",
      shutdown: "shutdown",
      listIosSimulatorOptions: "listIosSimulatorOptions",
      createIosSimulator: "createIosSimulator",
    },
    deviceHostProbeAtom: Atom.family((environmentId: string) =>
      Atom.make(() => Effect.promise(() => mocks.list({ environmentId, input: {} }))),
    ),
    NO_DEVICE_PROBE_ATOM: Atom.make(AsyncResult.initial<void, never>()),
    useDeviceHubAccess: () => null,
    useDeviceState: () => ({ state: currentState, loaded: true }),
  };
});
vi.mock("~/state/use-atom-command", () => ({
  useAtomCommand: (command: keyof typeof mocks) =>
    mocks[command] ?? (() => Promise.resolve({ _tag: "Success", value: {} })),
}));
vi.mock("~/state/query", () => ({ formatEnvironmentQueryError: () => "Device failed" }));
vi.mock("~/rightPanelStore", () => ({
  useRightPanelStore: {
    getState: () => ({
      byThreadKey: {},
      openDevice: mocks.openDevice,
      closeSurface: mocks.closeSurface,
      closeStoppedDevice: mocks.closeStoppedDevice,
    }),
    subscribe: () => () => undefined,
  },
  rightPanelHostRef: (ref: unknown) => ref,
  startPanelOpen: () => (open: () => void) => open(),
  selectThreadRightPanelState: () => ({
    isOpen: true,
    activeSurfaceId: "device",
    surfaces: [picker],
  }),
}));
vi.mock("~/components/preview/agentOpenedPreviews", () => ({
  trackUserDeviceOpen: () => () => undefined,
}));
vi.mock("~/components/device/DeviceHostUpdates", () => ({ DeviceHostUpdates: () => null }));
vi.mock("~/components/device/useDeviceControls", () => ({
  useDeviceControls: () => ({ detail: null, disabled: true }),
}));
vi.mock("~/components/device/DeviceStreamView", () => ({
  DeviceStreamView: ({
    renderControls,
  }: {
    renderControls: (view: DeviceViewControls) => ReactNode;
  }) =>
    renderControls({
      streaming: true,
      phone: false,
      phoneUnavailableReason: null,
      keyboard: null,
      showFlat: vi.fn(),
      showPhone: vi.fn(),
      resetView: vi.fn(),
      handle: { inputConnected, pressButton: mocks.pressButton, rotate: mocks.rotate },
    }),
}));
vi.mock("~/components/preview/PreviewPanelShell", () => ({
  PreviewPanelShell: ({ children }: { children: ReactNode }) => (
    <div className="flex h-full min-h-0 flex-col">{children}</div>
  ),
}));

const threadA = {
  environmentId: EnvironmentId.make("environment-a"),
  threadId: ThreadId.make("thread-1"),
};
// The panel stays mounted across both kinds of switch.
const switches = [
  ["another thread", { environmentId: threadA.environmentId, threadId: ThreadId.make("thread-2") }],
  [
    "the same thread id in another environment",
    { ...threadA, environmentId: EnvironmentId.make("environment-b") },
  ],
] as const;
const threadB = switches[0][1];
const picker: Extract<RightPanelSurface, { kind: "device" }> = { id: "device", kind: "device" };
const phoneTarget = { hostId: "local", deviceId: "phone", platform: "ios", name: "Phone" } as const;
const opened = { _tag: "Success", value: { hostId: "local", deviceId: "phone" } } as const;
const failed = { _tag: "Failure", cause: new Error("boom") } as const;

const deferred = () => {
  let settle!: (result: CommandResult) => void;
  const promise = new Promise<CommandResult>((resolve) => (settle = resolve));
  return { promise, settle };
};

let inputConnected: boolean;
let container: HTMLDivElement;
// Fixed key and a changing threadRef, as RightPanelSurfaceContent mounts it.
const devicePanel = (threadRef: ScopedThreadRef, surface = picker) => (
  <DevicePanel
    key="device-panel"
    mode="embedded"
    threadRef={threadRef}
    surface={surface}
    visible
    onDismissSetup={() => undefined}
  />
);
const startButton = () => container.querySelector<HTMLButtonElement>('[aria-label="Start Phone"]');
const click = (button: HTMLButtonElement | null) =>
  act(async () => {
    button!.click();
  });
const errors = () => container.querySelectorAll('[role="alert"]');

function setup() {
  vi.resetAllMocks();
  inputConnected = true;
  mocks.list.mockResolvedValue({ _tag: "Success", value: { hostId: "local", deviceId: "" } });
  currentState = deviceState;
  container = document.createElement("div");
  container.style.width = "480px";
  container.style.height = "800px";
}

describe("DevicePanel thread switches", () => {
  it("keeps the latest pick pending across switches away and back", async () => {
    setup();
    const first = deferred();
    const second = deferred();
    const latest = deferred();
    mocks.open
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
      .mockReturnValueOnce(latest.promise);
    await using screen = await render(devicePanel(threadA), { container });
    await click(startButton());
    await screen.rerender(devicePanel(threadB));
    await click(startButton());
    await screen.rerender(devicePanel(threadA));
    await click(startButton());

    await act(async () => first.settle(failed));

    expect(startButton()).toBeNull();
    expect(errors()).toHaveLength(0);
    expect(mocks.openDevice).not.toHaveBeenCalled();

    await act(async () => second.settle(opened));

    expect(startButton()).toBeNull();
    expect(mocks.openDevice.mock.calls).toEqual([[threadB, phoneTarget]]);

    await act(async () => latest.settle(opened));

    expect(startButton()?.disabled).toBe(false);
    expect(errors()).toHaveLength(0);
    expect(mocks.openDevice.mock.calls).toEqual([
      [threadB, phoneTarget],
      [threadA, phoneTarget],
    ]);
  });
});

describe("DevicePanel hardware controls", () => {
  const panel = (
    platform: "ios" | "android",
    kind: "local" | "simlock",
    runtime?: "xsim" | "xcode",
  ) => {
    currentState = {
      ...deviceState,
      hosts: [
        {
          ...deviceState.hosts[0]!,
          kind,
          platforms: [{ platform, available: true, runtime }],
        },
      ],
      devices: [{ ...phone, platform, booted: true }],
      sessions: [{ ...deviceState.sessions[0]!, platform }],
    };
    return devicePanel(threadA, { ...picker, target: { ...phoneTarget, platform } });
  };
  const xsimButtons = ["Volume up", "Volume down", "Toggle software keyboard"];
  const iosButtons = ["App Switcher", "Lock", ...xsimButtons];
  it("gates iOS input on the connection and keeps Android navigation separate", async () => {
    setup();
    inputConnected = false;
    await using screen = await render(panel("ios", "local", "xsim"), { container });
    const button = (name: string) => screen.getByRole("button", { name, exact: true });
    for (const name of iosButtons) await expect.element(button(name)).toBeDisabled();
    inputConnected = true;
    await screen.rerender(panel("ios", "local", "xsim"));
    for (const name of ["Home", ...iosButtons, "Rotate device"]) await button(name).click();
    expect(mocks.pressButton.mock.calls).toEqual([
      ["home"],
      ["appSwitcher"],
      ["power"],
      ["volumeUp"],
      ["volumeDown"],
      ["toggleKeyboard"],
    ]);
    expect(mocks.rotate).toHaveBeenCalledOnce();

    await screen.rerender(panel("ios", "local", "xcode"));
    for (const name of xsimButtons) expect(button(name).query()).toBeNull();
    await expect.element(button("Lock")).toBeEnabled();
    await expect.element(button("App Switcher")).toBeEnabled();

    await screen.rerender(panel("ios", "simlock"));
    for (const name of [...iosButtons, "Rotate device"]) expect(button(name).query()).toBeNull();
    await button("Home").click();

    await screen.rerender(panel("android", "local"));
    for (const name of iosButtons) expect(button(name).query()).toBeNull();
    await button("Back").click();
    await button("Recents").click();
    expect(mocks.pressButton.mock.calls.slice(-3)).toEqual([["home"], ["back"], ["recents"]]);
  });
});

describe("DevicePanel stopping devices", () => {
  const tablet = { ...phone, id: "tablet", name: "Tablet", booted: true } as const;
  const usbPhone = {
    ...phone,
    id: "usb",
    name: "USB Phone",
    booted: true,
    physical: true,
  } as const;
  const shutdownOf = (device: { readonly id: string }) => [
    {
      environmentId: threadA.environmentId,
      input: { hostId: "local", deviceId: device.id, platform: "ios" },
    },
  ];

  it("stops one running device, and stop all stops every running simulator", async () => {
    setup();
    const runningPhone = { ...phone, booted: true };
    currentState = { ...deviceState, devices: [runningPhone, tablet, usbPhone] };
    mocks.shutdown.mockResolvedValue(opened);
    await using screen = await render(devicePanel(threadA), { container });

    await expect
      .element(screen.getByRole("button", { name: "Stop USB Phone" }))
      .not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Stop Tablet" }).click();
    await vi.waitFor(() => expect(mocks.shutdown.mock.calls).toEqual([shutdownOf(tablet)]));

    mocks.shutdown.mockClear();
    await screen.getByRole("button", { name: "Stop all devices" }).click();
    await vi.waitFor(() =>
      expect(mocks.shutdown.mock.calls).toEqual([shutdownOf(runningPhone), shutdownOf(tablet)]),
    );
  });

  it("offers runnable Create iPhone simulator action on empty iOS hosts and displays xtoolbox guidance when runtime is missing", async () => {
    setup();
    currentState = {
      ...deviceState,
      hosts: [
        {
          id: "local",
          kind: "local",
          label: "Linux box",
          platforms: [{ platform: "ios", available: true, runtime: "xsim" }],
          hubInstalled: true,
          agentDeviceInstalled: true,
        },
      ],
      devices: [],
      sessions: [],
    };
    mocks.createIosSimulator.mockResolvedValueOnce({
      _tag: "Success",
      value: { status: "missing_runtime", hostId: "local", runtime: "xsim" },
    });

    await using screen = await render(devicePanel(threadA), { container });
    const createButton = screen.getByRole("button", { name: "Create iPhone simulator" });
    await expect.element(createButton).toBeVisible();
    await createButton.click();

    await vi.waitFor(() =>
      expect(mocks.createIosSimulator.mock.calls).toEqual([
        [{ environmentId: threadA.environmentId, input: { hostId: "local" } }],
      ]),
    );
    await expect
      .element(screen.getByText(/xtoolbox apple download <ver> --kind simulator/))
      .toBeVisible();
    await expect.element(screen.getByText(/xtoolbox simctl runtime add <dmg>/)).toBeVisible();
  });

  it("creates another iPhone using only models compatible with the chosen runtime", async () => {
    setup();
    mocks.listIosSimulatorOptions.mockResolvedValueOnce({
      _tag: "Success",
      value: {
        hostId: "local",
        runtime: "xcode",
        runtimes: [
          {
            identifier: "ios-26",
            name: "iOS 26",
            deviceTypes: [{ identifier: "17-pro", name: "iPhone 17 Pro" }],
          },
          {
            identifier: "ios-18",
            name: "iOS 18",
            deviceTypes: [
              { identifier: "16-pro", name: "iPhone 16 Pro" },
              { identifier: "se", name: "iPhone SE (3rd generation)" },
            ],
          },
        ],
      },
    });
    mocks.createIosSimulator.mockResolvedValueOnce({
      _tag: "Success",
      value: {
        status: "created",
        hostId: "local",
        deviceId: "new",
        name: "QA",
        runtimeVersion: "iOS 18",
      },
    });
    await using screen = await render(devicePanel(threadA), { container });
    await screen.getByRole("button", { name: "Simulator options" }).click();
    await screen.getByRole("combobox", { name: "iOS runtime" }).click();
    await page.getByRole("option", { name: "iOS 18" }).click();
    await screen.getByRole("combobox", { name: "iPhone model" }).click();
    expect(page.getByRole("option", { name: "iPhone 17 Pro" }).query()).toBeNull();
    await page.getByRole("option", { name: "iPhone SE (3rd generation)" }).click();
    await screen.getByRole("textbox", { name: "Simulator name" }).fill("QA");
    await screen.getByRole("button", { name: "Create iPhone simulator" }).click();
    expect(mocks.createIosSimulator).toHaveBeenCalledWith({
      environmentId: threadA.environmentId,
      input: {
        hostId: "local",
        runtimeIdentifier: "ios-18",
        deviceTypeIdentifier: "se",
        name: "QA",
      },
    });
  });

  it("displays live xsim boot phase progress while opening and offers Retry on terminal boot failure", async () => {
    setup();
    const pendingOpen = deferred();
    const retryOpen = deferred();
    mocks.open.mockReturnValueOnce(pendingOpen.promise).mockReturnValueOnce(retryOpen.promise);
    currentState = {
      ...deviceState,
      devices: [phone],
      sessions: [],
      bootingDevices: [],
    };
    await using screen = await render(devicePanel(threadA), { container });

    await click(startButton());
    currentState = {
      ...currentState,
      bootingDevices: [
        { ...phone, threadId: threadA.threadId, detail: "Pulling runtime image..." },
      ],
    };
    await screen.rerender(devicePanel(threadA));
    await expect.element(screen.getByText("Pulling runtime image...")).toBeVisible();

    currentState = {
      ...currentState,
      bootingDevices: [
        { ...phone, threadId: threadA.threadId, detail: "Waiting for SpringBoard..." },
      ],
    };
    await screen.rerender(devicePanel(threadA));
    await expect.element(screen.getByText("Waiting for SpringBoard...")).toBeVisible();

    currentState = {
      ...currentState,
      bootingDevices: [],
    };
    await act(async () => pendingOpen.settle(failed));

    await expect.element(screen.getByRole("alert")).toBeVisible();
    const retryButton = screen.getByRole("button", { name: "Retry" });
    await expect.element(retryButton).toBeVisible();
    await retryButton.click();

    await vi.waitFor(() => expect(mocks.open).toHaveBeenCalledTimes(2));
    await act(async () => retryOpen.settle(opened));
  });
});
