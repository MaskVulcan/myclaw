import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MsgContext } from "../templating.js";
import { registerGetReplyCommonMocks } from "./get-reply.test-mocks.js";

const mocks = vi.hoisted(() => ({
  bundledFastpass: vi.fn(async () => ({ handled: false as const })),
  resolveReplyDirectives: vi.fn(),
  initSessionState: vi.fn(),
}));

registerGetReplyCommonMocks();

vi.mock("./bundled-skill-fastpass.runtime.js", () => ({
  tryHandleBundledSkillFastpass: mocks.bundledFastpass,
}));
vi.mock("./commands-core.js", () => ({
  emitResetCommandHooks: vi.fn(async () => undefined),
}));
vi.mock("../../link-understanding/apply.runtime.js", () => ({
  applyLinkUnderstanding: vi.fn(async () => undefined),
}));
vi.mock("../../media-understanding/apply.runtime.js", () => ({
  applyMediaUnderstanding: vi.fn(async () => undefined),
}));
vi.mock("./get-reply-directives.js", () => ({
  resolveReplyDirectives: mocks.resolveReplyDirectives,
}));
vi.mock("./get-reply-inline-actions.js", () => ({
  handleInlineActions: vi.fn(async () => ({ kind: "reply", reply: { text: "ok" } })),
}));
vi.mock("./session.js", () => ({
  initSessionState: mocks.initSessionState,
}));

let getReplyFromConfig: typeof import("./get-reply.js").getReplyFromConfig;

async function loadFreshGetReplyModuleForTest() {
  vi.resetModules();
  ({ getReplyFromConfig } = await import("./get-reply.js"));
}

function buildCtx(overrides: Partial<MsgContext> = {}): MsgContext {
  return {
    Provider: "openclaw-weixin",
    Surface: "openclaw-weixin",
    OriginatingChannel: "openclaw-weixin",
    OriginatingTo: "wx-user-1",
    ChatType: "direct",
    Body: "",
    BodyForAgent: "",
    BodyForCommands: "",
    RawBody: "",
    CommandBody: "",
    SessionKey: "agent:main:openclaw-weixin:primary:direct:wx-user-1",
    From: "openclaw-weixin:wx-user-1",
    To: "openclaw-weixin:wx-user-1",
    Timestamp: 1710000000000,
    ...overrides,
  };
}

describe("getReplyFromConfig bundled skill fastpass", () => {
  beforeEach(async () => {
    await loadFreshGetReplyModuleForTest();
    delete process.env.OPENCLAW_TEST_FAST;
    mocks.bundledFastpass.mockReset().mockResolvedValue({ handled: false });
    mocks.resolveReplyDirectives
      .mockReset()
      .mockResolvedValue({ kind: "reply", reply: { text: "ok" } });
    mocks.initSessionState.mockReset().mockResolvedValue({
      sessionCtx: {},
      sessionEntry: {},
      previousSessionEntry: {},
      sessionStore: {},
      sessionKey: "agent:main:openclaw-weixin:primary:direct:wx-user-1",
      sessionId: "session-1",
      isNewSession: false,
      resetTriggered: false,
      systemSent: false,
      abortedLastRun: false,
      storePath: "/tmp/sessions.json",
      sessionScope: "per-chat",
      groupResolution: undefined,
      isGroup: false,
      triggerBodyNormalized: "",
      bodyStripped: "",
    });
  });

  it("short-circuits before directive/model flow for cron-event turns handled by bundled fastpass", async () => {
    mocks.bundledFastpass.mockResolvedValueOnce({
      handled: true,
      payload: { text: "✅ 日程已添加" },
      reason: "bundled_skill_fastpass_calendar_add",
    });

    const res = await getReplyFromConfig(
      buildCtx({
        Provider: "cron-event",
        Surface: "cron-event",
        OriginatingChannel: "cron-event",
        Body: "帮我加个日程，明天下午三点开会",
        BodyForCommands: "帮我加个日程，明天下午三点开会",
        RawBody: "帮我加个日程，明天下午三点开会",
        CommandBody: "帮我加个日程，明天下午三点开会",
      }),
      undefined,
      {},
    );

    expect(res).toEqual({ text: "✅ 日程已添加" });
    expect(mocks.resolveReplyDirectives).not.toHaveBeenCalled();
    expect(mocks.initSessionState).not.toHaveBeenCalled();
  });

  it("short-circuits before directive/model flow for weixin direct turns handled by bundled fastpass", async () => {
    mocks.bundledFastpass.mockResolvedValueOnce({
      handled: true,
      payload: { text: "✅ 日程已添加" },
      reason: "bundled_skill_fastpass_calendar_add",
    });

    const res = await getReplyFromConfig(
      buildCtx({
        Body: "帮我加个日程，明天下午三点开会",
        BodyForCommands: "帮我加个日程，明天下午三点开会",
        RawBody: "帮我加个日程，明天下午三点开会",
        CommandBody: "帮我加个日程，明天下午三点开会",
      }),
      undefined,
      {},
    );

    expect(res).toEqual({ text: "✅ 日程已添加" });
    expect(mocks.resolveReplyDirectives).not.toHaveBeenCalled();
    expect(mocks.initSessionState).not.toHaveBeenCalled();
  });

  it("injects schedule and file skills into downstream directive resolution", async () => {
    await getReplyFromConfig(
      buildCtx({
        Body: "把这个 pdf 总结一下，再发我未来七天的日程",
        BodyForCommands: "把这个 pdf 总结一下，再发我未来七天的日程",
        RawBody: "把这个 pdf 总结一下，再发我未来七天的日程",
        CommandBody: "把这个 pdf 总结一下，再发我未来七天的日程",
        MediaPath: "/tmp/report.pdf",
        MediaType: "application/pdf",
      }),
      undefined,
      {},
    );

    expect(mocks.bundledFastpass).toHaveBeenCalled();
    expect(mocks.resolveReplyDirectives).toHaveBeenCalledWith(
      expect.objectContaining({
        skillFilter: expect.arrayContaining(["document-processing-pipeline", "smart-calendar"]),
      }),
    );
  });

  it("keeps terse schedule lookups on the llm path while still injecting schedule skills", async () => {
    await getReplyFromConfig(
      buildCtx({
        Body: "我今天的行程",
        BodyForCommands: "我今天的行程",
        RawBody: "我今天的行程",
        CommandBody: "我今天的行程",
      }),
      undefined,
      {},
    );

    expect(mocks.bundledFastpass).not.toHaveBeenCalled();
    expect(mocks.resolveReplyDirectives).toHaveBeenCalledWith(
      expect.objectContaining({
        skillFilter: expect.arrayContaining(["document-processing-pipeline", "smart-calendar"]),
      }),
    );
  });

  it("continues to llm resolution when bundled fastpass throws", async () => {
    mocks.bundledFastpass.mockRejectedValueOnce(new Error("fastpass exploded"));

    const res = await getReplyFromConfig(
      buildCtx({
        Body: "把这周的安排发一下",
        BodyForCommands: "把这周的安排发一下",
        RawBody: "把这周的安排发一下",
        CommandBody: "把这周的安排发一下",
      }),
      undefined,
      {},
    );

    expect(res).toEqual({ text: "ok" });
    expect(mocks.resolveReplyDirectives).toHaveBeenCalled();
  });

  it("skips bundled fastpass for wecom troubleshooting questions and leaves them to llm", async () => {
    const res = await getReplyFromConfig(
      buildCtx({
        Provider: "wecom",
        Surface: "wecom",
        OriginatingChannel: "wecom",
        SessionKey: "agent:main:direct:lijunjie",
        Body:
          "你帮我看看，昨晚的日程没有十点发，今天的日程发错日期而且没有天气怎么回事",
        BodyForCommands:
          "你帮我看看，昨晚的日程没有十点发，今天的日程发错日期而且没有天气怎么回事",
        RawBody:
          "你帮我看看，昨晚的日程没有十点发，今天的日程发错日期而且没有天气怎么回事",
        CommandBody:
          "你帮我看看，昨晚的日程没有十点发，今天的日程发错日期而且没有天气怎么回事",
      }),
      undefined,
      {},
    );

    expect(res).toEqual({ text: "ok" });
    expect(mocks.bundledFastpass).not.toHaveBeenCalled();
    expect(mocks.resolveReplyDirectives).toHaveBeenCalled();
  });
});
