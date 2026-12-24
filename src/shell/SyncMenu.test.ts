import { describe, expect, it } from "vitest";
import { behindText } from "./SyncMenu";

describe("behindText", () => {
  const now = Date.parse("2026-12-24T04:00:00Z");
  const phone = { label: "Kenna Phone", read: 1667, written: 1803, books: 13104 };

  it("says it in one line, as embre wrote it", () => {
    expect(behindText([{ ...phone, since: "2026-12-24T03:50:00Z" }], now)).toBe("Syncing 136 pending updates from Kenna Phone.");
    expect(behindText([{ ...phone, read: 1802 }], now)).toBe("Syncing 1 pending update from Kenna Phone.");
  });

  it("doesn't say syncing when nothing has come through for a while", () => {
    expect(behindText([{ ...phone, since: "2026-12-23T13:25:00Z" }], now)).toBe("136 pending updates from Kenna Phone, none received for 14 hours.");
    expect(behindText([{ ...phone, since: "2026-12-21T13:25:00Z" }], now)).toBe("136 pending updates from Kenna Phone, none received for 2 days.");
  });

  it("names files waiting to be put right, even when nothing else is pending", () => {
    expect(behindText([{ ...phone, read: 1803, repair: 1 }], now)).toBe("1 update awaiting repair from Kenna Phone.");
    expect(behindText([{ ...phone, read: 1802, repair: 2 }], now)).toBe("2 updates awaiting repair from Kenna Phone. Syncing 1 pending update from Kenna Phone.");
  });
});
