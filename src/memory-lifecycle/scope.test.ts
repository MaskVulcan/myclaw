import { describe, expect, it } from "vitest";
import { resolveMemoryLifecycleScope } from "./scope.js";

describe("resolveMemoryLifecycleScope", () => {
  it("keeps main sessions as shared by default", () => {
    expect(
      resolveMemoryLifecycleScope({
        sessionKey: "agent:main:main",
      }),
    ).toEqual({
      visibility: "shared",
      sessionKey: "agent:main:main",
      channelId: "main",
    });
  });

  it("infers private scope from direct session keys", () => {
    expect(
      resolveMemoryLifecycleScope({
        sessionKey: "agent:main:telegram:direct:user-1",
      }),
    ).toEqual({
      visibility: "private",
      sessionKey: "agent:main:telegram:direct:user-1",
      channelId: "telegram",
      userId: "user-1",
      chatId: "user-1",
    });
  });

  it("infers private account-scoped direct sessions", () => {
    expect(
      resolveMemoryLifecycleScope({
        sessionKey: "agent:main:openclaw-weixin:primary:direct:wx-user-1",
      }),
    ).toEqual({
      visibility: "private",
      sessionKey: "agent:main:openclaw-weixin:primary:direct:wx-user-1",
      channelId: "openclaw-weixin",
      userId: "wx-user-1",
      chatId: "wx-user-1",
    });
  });

  it("infers group scope from group session keys", () => {
    expect(
      resolveMemoryLifecycleScope({
        sessionKey: "agent:main:slack:group:team-room",
      }),
    ).toEqual({
      visibility: "group",
      sessionKey: "agent:main:slack:group:team-room",
      channelId: "slack",
      chatId: "team-room",
    });
  });

  it("lets explicit project id override session-derived visibility", () => {
    expect(
      resolveMemoryLifecycleScope({
        sessionKey: "agent:main:telegram:direct:user-1",
        projectId: "memory-rewrite",
      }),
    ).toEqual({
      visibility: "project",
      sessionKey: "agent:main:telegram:direct:user-1",
      channelId: "telegram",
      projectId: "memory-rewrite",
    });
  });
});
