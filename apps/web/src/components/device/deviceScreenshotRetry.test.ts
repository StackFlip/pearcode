import { DeviceScreenshotError } from "@t3tools/client-runtime/device/screenshot";
import { describe, expect, it } from "vite-plus/test";

import { captureDeviceScreenshotWithRetry } from "./deviceScreenshotRetry";

const staleAccess = {
  httpBase: "http://t3.test/api/device-hub",
  wsBase: "ws://t3.test/api/device-hub",
  query: { wsTicket: "stale-ticket", hostId: "local" },
  credentials: false,
};

const target = {
  access: staleAccess,
  platform: "ios" as const,
  deviceId: "IOS-SIM-1",
};

describe("captureDeviceScreenshotWithRetry", () => {
  it("renews device hub access once on HTTP 401 and retries screenshot capture", async () => {
    const freshAccess = {
      ...staleAccess,
      query: { wsTicket: "fresh-ticket", hostId: "local" },
    };
    const tickets: Array<string | undefined> = [];
    let renewCalls = 0;

    const blob = await captureDeviceScreenshotWithRetry({
      target,
      capture: async (captureTarget) => {
        tickets.push(captureTarget.access.query.wsTicket);
        if (tickets.length === 1) {
          throw new DeviceScreenshotError({ status: 401 });
        }
        return new Blob(["png"], { type: "image/png" });
      },
      renewAccess: async () => {
        renewCalls += 1;
        return freshAccess;
      },
    });

    expect(tickets).toEqual(["stale-ticket", "fresh-ticket"]);
    expect(renewCalls).toBe(1);
    expect(await blob.text()).toBe("png");
  });

  it("rethrows the original 401 error without retrying when renewal returns null", async () => {
    let captureCalls = 0;
    let renewCalls = 0;

    await expect(
      captureDeviceScreenshotWithRetry({
        target,
        capture: async () => {
          captureCalls += 1;
          throw new DeviceScreenshotError({ status: 401 });
        },
        renewAccess: async () => {
          renewCalls += 1;
          return null;
        },
      }),
    ).rejects.toMatchObject({ status: 401 });

    expect(captureCalls).toBe(1);
    expect(renewCalls).toBe(1);
  });

  it("does not renew access and rethrows immediately on non-401 screenshot errors", async () => {
    let renewCalls = 0;

    await expect(
      captureDeviceScreenshotWithRetry({
        target,
        capture: async () => {
          throw new DeviceScreenshotError({ status: 500 });
        },
        renewAccess: async () => {
          renewCalls += 1;
          return staleAccess;
        },
      }),
    ).rejects.toMatchObject({ status: 500 });

    expect(renewCalls).toBe(0);
  });

  it("does not renew access and rethrows immediately on generic errors", async () => {
    let renewCalls = 0;

    await expect(
      captureDeviceScreenshotWithRetry({
        target,
        capture: async () => {
          throw new Error("The device returned an incomplete screenshot. Try again.");
        },
        renewAccess: async () => {
          renewCalls += 1;
          return staleAccess;
        },
      }),
    ).rejects.toThrow("The device returned an incomplete screenshot. Try again.");

    expect(renewCalls).toBe(0);
  });
});
