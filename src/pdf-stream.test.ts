import { describe, expect, it, vi } from "vitest";
import { DesktopPdfRangeTransport } from "./pdf";

describe("DesktopPdfRangeTransport", () => {
  it("delivers requested byte ranges and suppresses callbacks after abort", async () => {
    let resolvePending!: (chunk: Uint8Array) => void;
    const fetchRange = vi
      .fn<(begin: number, end: number) => Promise<Uint8Array>>()
      .mockResolvedValueOnce(new Uint8Array([1, 2, 3, 4]))
      .mockImplementationOnce(
        () =>
          new Promise<Uint8Array>((resolve) => {
            resolvePending = resolve;
          }),
      );

    const transport = new DesktopPdfRangeTransport(1024, fetchRange, null);
    const listener = vi.fn();
    transport.transportReady(listener);
    const onDataRange = vi.spyOn(transport, "onDataRange");

    transport.requestDataRange(0, 4);
    await vi.waitFor(() => {
      expect(onDataRange).toHaveBeenCalledWith(0, new Uint8Array([1, 2, 3, 4]));
      expect(listener).toHaveBeenCalledWith({
        type: "range",
        begin: 0,
        chunk: new Uint8Array([1, 2, 3, 4]),
      });
    });

    transport.requestDataRange(10, 14);
    transport.abort();
    resolvePending(new Uint8Array([9, 9, 9, 9]));
    await Promise.resolve();
    await Promise.resolve();

    expect(onDataRange).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
