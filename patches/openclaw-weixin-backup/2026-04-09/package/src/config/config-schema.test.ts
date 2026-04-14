import { describe, expect, it } from "vitest";

import { WeixinConfigSchema } from "./config-schema.js";

describe("WeixinConfigSchema", () => {
  it("accepts DM history controls at channel and account scope", () => {
    const parsed = WeixinConfigSchema.parse({
      dmHistoryLimit: 8,
      dms: {
        "wx-user-1": {
          historyLimit: 3,
        },
      },
      accounts: {
        primary: {
          routeTag: "88",
          dmHistoryLimit: 5,
          dms: {
            "wx-user-2": {
              historyLimit: 2,
            },
          },
        },
      },
    });

    expect(parsed.dmHistoryLimit).toBe(8);
    expect(parsed.dms?.["wx-user-1"]?.historyLimit).toBe(3);
    expect(parsed.accounts?.primary?.routeTag).toBe("88");
    expect(parsed.accounts?.primary?.dmHistoryLimit).toBe(5);
    expect(parsed.accounts?.primary?.dms?.["wx-user-2"]?.historyLimit).toBe(2);
  });
});
