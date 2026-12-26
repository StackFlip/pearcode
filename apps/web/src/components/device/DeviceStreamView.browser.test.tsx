import { RegistryContext } from "@effect/atom-react";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import "~/index.css";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { act, render, stubGlobal } from "../../../test/render";

vi.mock(import("~/state/device"), async (original) => ({
  ...(await original()),
  useDeviceHubAccess: () => access,
}));
vi.mock(import("./DevicePhoneViewport"), () => ({
  DevicePhoneViewport: () => <></>,
}));
import { DeviceStreamView } from "./DeviceStreamView";

const access = { httpBase: "http://test", wsBase: "ws://test", query: {}, credentials: true };
function setup() {
  const registry = AtomRegistry.make();
  const touches: unknown[] = [];
  const image = vi.spyOn(HTMLImageElement.prototype, "src", "set").mockImplementation(() => {});
  // Select MJPEG without starting a WebCodecs decoder. Input uses the real stream client.
  const decoder = stubGlobal("VideoDecoder", undefined);
  Reflect.deleteProperty(globalThis, "VideoDecoder");
  const fetch = stubGlobal("fetch", () => Promise.resolve(new Response("prime")));
  // The client opens its input socket only after the MJPEG prime resolves.
  type InputSocket = {
    onmessage?: (event: { data: ArrayBuffer }) => void;
  };
  let open!: (socket: InputSocket) => void;
  const opened = new Promise<InputSocket>((resolve) => {
    open = resolve;
  });
  const socket = stubGlobal(
    "WebSocket",
    class {
      static OPEN = 1;
      readyState = 1;
      constructor() {
        open(this);
      }
      onmessage?: (event: { data: ArrayBuffer }) => void;
      send(message: string | Uint8Array) {
        if (typeof message !== "string" && message[0] === 0x03) {
          touches.push(JSON.parse(new TextDecoder().decode(message.subarray(1))));
        }
      }
      close() {}
    },
  );
  return {
    view: () => (
      <RegistryContext.Provider value={registry}>
        <div style={{ width: 400, height: 800 }}>{view()}</div>
      </RegistryContext.Provider>
    ),
    [Symbol.dispose]() {
      registry.dispose();
      image.mockRestore();
      socket[Symbol.dispose]();
      fetch[Symbol.dispose]();
      decoder[Symbol.dispose]();
    },
    touches,
    async configure(inputUnavailable = false) {
      const json = new TextEncoder().encode(
        JSON.stringify({ width: 400, height: 800, orientation: "portrait", inputUnavailable }),
      );
      const packet = new Uint8Array(1 + json.length);
      packet[0] = 0x82;
      packet.set(json, 1);
      const input = await opened;
      input.onmessage?.({ data: Uint8Array.of(0x83).buffer });
      input.onmessage?.({ data: packet.buffer });
    },
  };
}

function view() {
  return (
    <DeviceStreamView
      hostId="local"
      environmentId={EnvironmentId.make("test")}
      deviceId="test"
      platform="ios"
      visible
      allowPhoneView={false}
      renderControls={(controls) => (
        <output>
          {controls.handle?.inputConnected ? "Input connected" : "Input disconnected"}
        </output>
      )}
    />
  );
}

// router: false because the device view renders no links and never navigates.
const options = { router: false } as const;

function flatPointer(container: HTMLElement) {
  const surface = container.querySelector("canvas")!.parentElement!.parentElement!;
  // Synthetic IDs exercise concurrent touches independently of the browser's capture state.
  surface.setPointerCapture = () => {};
  const rect = new DOMRect(0, 0, 400, 800);
  surface.getBoundingClientRect = () => rect;
  return {
    send(type: string, pointerId: number, x = 0.25, y = 0.25) {
      surface.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          pointerId,
          pointerType: "touch",
          clientX: rect.left + rect.width * x,
          clientY: rect.top + rect.height * y,
        }),
      );
    },
  };
}

it.each(["pointerup"])(
  "ends the owned flat pointer exactly once on %s, then accepts a new pointer",
  async (ending) => {
    using input = setup();
    const { configure, touches } = input;
    await using screen = await render(input.view(), options);
    await act(async () => configure());
    await expect.element(screen.getByText("Input connected", { exact: true })).toBeVisible();
    const { send } = flatPointer(screen.container);
    send("pointerdown", 7);
    send("pointermove", 7, 0.5, 0.5);
    send("lostpointercapture", 8, 0, 0);
    // Capture loss reports its own point; the end must still use the last move.
    const at = ending === "lostpointercapture" ? 0 : 0.5;
    send(ending, 7, at, at);
    send("lostpointercapture", 7, 0, 0);
    send("pointerup", 7);
    send("pointermove", 7);
    send("pointerdown", 9);
    send("pointerup", 9);
    expect(touches).toEqual([
      { type: "begin", x: 0.25, y: 0.25 },
      { type: "move", x: 0.5, y: 0.5 },
      { type: "end", x: 0.5, y: 0.5 },
      { type: "begin", x: 0.25, y: 0.25 },
      { type: "end", x: 0.25, y: 0.25 },
    ]);
  },
);

it("forwards Ctrl+V and Shift+Insert clipboard pastes on avcc iOS sessions", async () => {
  const registry = AtomRegistry.make();
  const sentFrames: Array<[number, unknown]> = [];
  const decoderStub = stubGlobal(
    "VideoDecoder",
    class {
      state = "configured";
      decodeQueueSize = 0;
      configure = vi.fn();
      decode = vi.fn();
      close = vi.fn();
    },
  );
  const chunkStub = stubGlobal("EncodedVideoChunk", vi.fn());
  const fetchStub = stubGlobal("fetch", (url: string) => {
    if (url.includes("stream-settings")) {
      return Promise.resolve(Response.json({ streamSettings: { transport: "http" } }));
    }
    if (url.includes("stream.avcc")) {
      return new Promise<Response>(() => {});
    }
    return Promise.resolve(new Response("ok"));
  });
  let openSocket!: (socket: { onmessage?: (event: { data: ArrayBuffer }) => void }) => void;
  const socketOpened = new Promise<{ onmessage?: (event: { data: ArrayBuffer }) => void }>(
    (resolve) => {
      openSocket = resolve;
    },
  );
  const wsStub = stubGlobal(
    "WebSocket",
    class {
      static OPEN = 1;
      readyState = 1;
      constructor() {
        openSocket(this);
      }
      onmessage?: (event: { data: ArrayBuffer }) => void;
      send(message: string | Uint8Array) {
        if (typeof message !== "string") {
          const tag = message[0]!;
          const body =
            message.byteLength > 1
              ? JSON.parse(new TextDecoder().decode(message.subarray(1)))
              : null;
          sentFrames.push([tag, body]);
        }
      }
      close() {}
    },
  );

  try {
    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <div style={{ width: 400, height: 800 }}>{view()}</div>
      </RegistryContext.Provider>,
      options,
    );
    await act(async () => {
      const sock = await socketOpened;
      const json = new TextEncoder().encode(
        JSON.stringify({
          width: 400,
          height: 800,
          orientation: "portrait",
          inputUnavailable: false,
        }),
      );
      const config = new Uint8Array(1 + json.length);
      config[0] = 0x82;
      config.set(json, 1);
      sock.onmessage?.({ data: Uint8Array.of(0x83).buffer });
      sock.onmessage?.({ data: config.buffer });
    });
    await expect.element(screen.getByText("Input connected", { exact: true })).toBeVisible();

    const surface = screen.container.querySelector("[tabindex='0']") as HTMLElement;
    expect(surface).not.toBeNull();

    // Ctrl+V: hold ControlLeft, press v (not prevented so browser fires paste), then paste
    surface.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Control",
        code: "ControlLeft",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    const ctrlV = new KeyboardEvent("keydown", {
      key: "v",
      code: "KeyV",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    surface.dispatchEvent(ctrlV);
    expect(ctrlV.defaultPrevented).toBe(false);

    const dt1 = new DataTransfer();
    dt1.setData("text/plain", "hello ctrl-v\nこんにちは");
    const paste1 = new ClipboardEvent("paste", {
      clipboardData: dt1,
      bubbles: true,
      cancelable: true,
    });
    surface.dispatchEvent(paste1);
    expect(paste1.defaultPrevented).toBe(true);

    // Shift+Insert: hold ShiftLeft, press Insert (not prevented), then paste
    surface.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Shift",
        code: "ShiftLeft",
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    const shiftIns = new KeyboardEvent("keydown", {
      key: "Insert",
      code: "Insert",
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    surface.dispatchEvent(shiftIns);
    expect(shiftIns.defaultPrevented).toBe(false);

    const dt2 = new DataTransfer();
    dt2.setData("text/plain", "shift insert text");
    surface.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData: dt2,
        bubbles: true,
        cancelable: true,
      }),
    );

    expect(sentFrames).toEqual([
      [0x06, { type: "down", usage: 0xe0 }],
      [0x06, { type: "up", usage: 0xe0 }],
      [0x08, { text: "hello ctrl-v\nこんにちは" }],
      [0x06, { type: "down", usage: 0xe1 }],
      [0x06, { type: "up", usage: 0xe1 }],
      [0x08, { text: "shift insert text" }],
    ]);
  } finally {
    registry.dispose();
    wsStub[Symbol.dispose]();
    fetchStub[Symbol.dispose]();
    chunkStub[Symbol.dispose]();
    decoderStub[Symbol.dispose]();
  }
});

it("displays connecting serve.sock detail and terminal xsim-serve error with a working Retry button", async () => {
  const registry = AtomRegistry.make();
  const decoderStub = stubGlobal(
    "VideoDecoder",
    class {
      static isConfigSupported = vi.fn(async () => ({ supported: true }));
      state = "configured";
      decodeQueueSize = 0;
      configure = vi.fn();
      decode = vi.fn();
      close = vi.fn();
    },
  );
  const chunkStub = stubGlobal("EncodedVideoChunk", vi.fn());

  let mode: "missing-sock" | "terminal-error" | "hang-open" = "missing-sock";
  let avccFetchCount = 0;
  const fetchStub = stubGlobal("fetch", (url: string) => {
    if (!url.includes("stream.avcc")) return Promise.resolve(new Response("prime"));
    avccFetchCount += 1;
    if (mode === "missing-sock") {
      return Promise.resolve(
        new Response(JSON.stringify({ ok: false, error: "No serve.sock found for test" }), {
          status: 503,
          headers: { "content-type": "application/json" },
        }),
      );
    }
    if (mode === "terminal-error") {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            ok: false,
            terminal: true,
            error: "xsim boot failed: runtime image corrupt",
          }),
          { status: 503, headers: { "content-type": "application/json" } },
        ),
      );
    }
    return new Promise<Response>(() => {});
  });
  const wsStub = stubGlobal(
    "WebSocket",
    class {
      static OPEN = 1;
      readyState = 1;
      onmessage?: (event: { data: ArrayBuffer }) => void;
      send() {}
      close() {}
    },
  );

  try {
    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <div style={{ width: 400, height: 800 }}>{view()}</div>
      </RegistryContext.Provider>,
      options,
    );

    await expect.element(screen.getByText("Waiting for simulator display…")).toBeVisible();

    mode = "terminal-error";
    await expect.element(screen.getByText("xsim boot failed: runtime image corrupt")).toBeVisible();
    const retryButton = screen.getByRole("button", { name: "Retry" });
    await expect.element(retryButton).toBeVisible();

    const callsBeforeRetry = avccFetchCount;
    mode = "hang-open";
    await retryButton.click();
    await vi.waitFor(() => expect(avccFetchCount).toBeGreaterThan(callsBeforeRetry));
  } finally {
    registry.dispose();
    wsStub[Symbol.dispose]();
    fetchStub[Symbol.dispose]();
    chunkStub[Symbol.dispose]();
    decoderStub[Symbol.dispose]();
  }
});

it("lets Tab and Shift+Tab leave the screen while input is unavailable", async () => {
  using input = setup();
  await using screen = await render(
    <>
      <button type="button">Before</button>
      {input.view()}
      <button type="button">After</button>
    </>,
    options,
  );
  await act(() => input.configure(true));
  await expect.element(screen.getByText("Input disconnected", { exact: true })).toBeVisible();
  const deviceScreen = screen.getByRole("application");
  deviceScreen.element().focus();
  await userEvent.tab();
  await expect.element(screen.getByRole("button", { name: "After" })).toHaveFocus();
  deviceScreen.element().focus();
  await userEvent.tab({ shift: true });
  await expect.element(screen.getByRole("button", { name: "Before" })).toHaveFocus();
});
