import * as Schema from "effect/Schema";
import {
  captureDeviceScreenshot,
  DeviceScreenshotError,
} from "@t3tools/client-runtime/device/screenshot";

const isDeviceScreenshotError = Schema.is(DeviceScreenshotError);

type DeviceScreenshotTarget = Parameters<typeof captureDeviceScreenshot>[0];

export async function captureDeviceScreenshotWithRetry(options: {
  target: DeviceScreenshotTarget;
  capture?: typeof captureDeviceScreenshot;
  renewAccess: () => Promise<DeviceScreenshotTarget["access"] | null>;
}): Promise<Blob> {
  const capture = options.capture ?? captureDeviceScreenshot;
  try {
    return await capture(options.target, new AbortController().signal);
  } catch (cause) {
    if (!isDeviceScreenshotError(cause) || cause.status !== 401) throw cause;
    const renewed = await options.renewAccess();
    if (!renewed) throw cause;
    return await capture({ ...options.target, access: renewed }, new AbortController().signal);
  }
}
