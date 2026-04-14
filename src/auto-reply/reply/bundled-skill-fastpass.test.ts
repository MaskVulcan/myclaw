import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  extractWeixinScheduleParticipants,
  resolveWeixinCalendarHome,
  tryHandleBundledSkillFastpass,
} from "./bundled-skill-fastpass.js";
import { buildTestCtx } from "./test-ctx.js";

function jsonOutput(payload: unknown, prefix: string = ""): string {
  return `${prefix}${JSON.stringify(payload)}`;
}

const linkedCanonicalCfg = {
  session: {
    identityLinks: {
      lijunjie: ["wecom:lijunjie", "openclaw-weixin:wx-user-1"],
    },
  },
} as any;

describe("bundled skill fastpass", () => {
  it("derives an isolated calendar home from the Weixin direct session scope", () => {
    const ctx = buildTestCtx({
      Provider: "openclaw-weixin",
      Surface: "openclaw-weixin",
      OriginatingChannel: "openclaw-weixin",
      ChatType: "direct",
      SessionKey: "agent:main:openclaw-weixin:primary:direct:wx-user-1",
    });

    expect(
      resolveWeixinCalendarHome({
        ctx,
        stateDir: "/tmp/openclaw-state",
      }),
    ).toBe("/tmp/openclaw-state/skills-data/smart-calendar/weixin-dm/primary/wx-user-1");
  });

  it("fast-passes Weixin schedule add messages into the bundled calendar CLI", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-01T09:00:00+08:00"));
    try {
      const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "openclaw-fastpass-add-"));
      const cronStorePath = path.join(stateDir, "cron", "jobs.json");
      const execFile = vi.fn(async () => ({
        code: 0,
        stdout:
          "Looking in indexes: http://mirror.example/simple\nRequirement already satisfied\n\n✅ 日程已添加:\n   🤝 开会讨论Q1进度\n   📆 4月2日 周四 15:00\n   👥 张总\n",
        stderr: "",
      }));
      const ctx = buildTestCtx({
        Provider: "openclaw-weixin",
        Surface: "openclaw-weixin",
        OriginatingChannel: "openclaw-weixin",
        OriginatingTo: "wx-user-1",
        SenderId: "wx-user-1",
        SenderName: "张三",
        ChatType: "direct",
        SessionKey: "agent:main:openclaw-weixin:primary:direct:wx-user-1",
        BodyForCommands: "帮我加个日程，明天下午3点和张总在3楼会议室开会讨论Q1进度，备注：带上合同",
        MediaPath: "/tmp/contract.pdf",
        MediaType: "application/pdf",
      });

      const result = await tryHandleBundledSkillFastpass(
        { ctx },
        {
          execFile,
          stateDir,
          env: { OPENCLAW_STATE_DIR: stateDir },
          calendarScriptPath: "/tmp/fake-sc",
          cronStorePath,
        },
      );

      expect(result).toEqual({
        handled: true,
        payload: {
          text: "✅ 日程已添加:\n   🤝 开会讨论Q1进度\n   📆 4月2日 周四 15:00\n   👥 张总",
        },
        reason: "bundled_skill_fastpass_calendar_add",
      });

      const call = execFile.mock.calls[0];
      expect(call?.[0]).toBe("bash");
      expect(call?.[1]).toEqual([
        "/tmp/fake-sc",
        "add",
        "--date",
        "2026-04-02",
        "--time",
        "15:00",
        "--title",
        "开会讨论Q1进度",
        "--category",
        "会议",
        "--with",
        "张总",
        "--location",
        "3楼会议室",
        "--notes",
        "带上合同\n\n会议文件:\n- contract.pdf (application/pdf)",
        "明天下午3点和张总在3楼会议室开会讨论Q1进度，备注：带上合同",
      ]);
      expect(call?.[2]).toMatchObject({
        env: expect.objectContaining({
          SMART_CALENDAR_HOME: path.join(
            stateDir,
            "skills-data",
            "smart-calendar",
            "weixin-dm",
            "primary",
            "wx-user-1",
          ),
        }),
      });

      const metadata = JSON.parse(
        await fs.readFile(
          path.join(
            stateDir,
            "skills-data",
            "smart-calendar",
            "weixin-dm",
            "primary",
            "wx-user-1",
            ".openclaw-weixin-route.json",
          ),
          "utf8",
        ),
      ) as Record<string, unknown>;
      expect(metadata.channel).toBe("openclaw-weixin");
      expect(metadata.to).toBe("wx-user-1");
      expect(metadata.senderId).toBe("wx-user-1");

      const cronStore = JSON.parse(await fs.readFile(cronStorePath, "utf8")) as {
        jobs?: Array<{ name?: string; payload?: { text?: string } }>;
      };
      expect(cronStore.jobs?.map((job) => job.name)).toEqual([
        "openclaw:smart-calendar:weixin-digest:primary:wx-user-1:today-0700",
        "openclaw:smart-calendar:weixin-digest:primary:wx-user-1:tomorrow-2200",
      ]);
      expect(cronStore.jobs?.map((job) => job.payload?.text)).toEqual([
        "发我[[openclaw_calendar_digest_date:+0]]的日程，文字总结版和日历图片都要",
        "发我[[openclaw_calendar_digest_date:+1]]的日程，文字总结版和日历图片都要",
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("creates one-hour reminders for persisted future events", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-01T09:00:00+08:00"));
    try {
      const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "openclaw-fastpass-event-reminder-"));
      const cronStorePath = path.join(stateDir, "cron", "jobs.json");
      const calendarHome = path.join(
        stateDir,
        "skills-data",
        "smart-calendar",
        "weixin-dm",
        "primary",
        "wx-user-1",
      );
      const eventFilePath = path.join(calendarHome, "data", "events", "2026", "04", "02.md");
      const execFile = vi.fn(async () => {
        await fs.mkdir(path.dirname(eventFilePath), { recursive: true });
        await fs.writeFile(
          eventFilePath,
          [
            "---",
            "date: 2026-04-02",
            "events:",
            '  - id: "evt_20260402_q1meet"',
            '    date: "2026-04-02"',
            '    time: "15:00"',
            '    title: "开会讨论Q1进度"',
            '    category: "会议"',
            "    participants:",
            '      - "张总"',
            '    location: "3楼会议室"',
            '    notes: "带上合同"',
            '    priority: "normal"',
            "---",
            "",
          ].join("\n"),
          "utf8",
        );
        return {
          code: 0,
          stdout: "✅ 日程已添加",
          stderr: "",
        };
      });
      const ctx = buildTestCtx({
        Provider: "openclaw-weixin",
        Surface: "openclaw-weixin",
        OriginatingChannel: "openclaw-weixin",
        OriginatingTo: "wx-user-1",
        SenderId: "wx-user-1",
        ChatType: "direct",
        SessionKey: "agent:main:openclaw-weixin:primary:direct:wx-user-1",
        BodyForCommands: "帮我加个日程，明天下午3点和张总在3楼会议室开会讨论Q1进度",
      });

      await tryHandleBundledSkillFastpass(
        { ctx },
        {
          execFile,
          stateDir,
          env: { OPENCLAW_STATE_DIR: stateDir },
          calendarScriptPath: "/tmp/fake-sc",
          cronStorePath,
        },
      );

      const cronStore = JSON.parse(await fs.readFile(cronStorePath, "utf8")) as {
        jobs?: Array<{
          name?: string;
          deleteAfterRun?: boolean;
          payload?: { text?: string };
          schedule?: { kind?: string; at?: string };
        }>;
      };
      expect(cronStore.jobs?.map((job) => job.name)).toEqual([
        "openclaw:smart-calendar:weixin-digest:primary:wx-user-1:today-0700",
        "openclaw:smart-calendar:weixin-digest:primary:wx-user-1:tomorrow-2200",
        "openclaw:smart-calendar:weixin-event-reminder:primary:wx-user-1:evt_20260402_q1meet",
      ]);
      expect(cronStore.jobs?.[2]).toMatchObject({
        deleteAfterRun: true,
        schedule: {
          kind: "at",
          at: "2026-04-02T06:00:00.000Z",
        },
        payload: {
          text: "请直接提醒用户：1 小时后有《开会讨论Q1进度》。 地点：3楼会议室。 相关人：张总。 备注：带上合同。",
        },
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("routes linked Weixin reminder jobs through the canonical direct session", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-01T09:00:00+08:00"));
    try {
      const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "openclaw-fastpass-linked-"));
      const cronStorePath = path.join(stateDir, "cron", "jobs.json");
      const execFile = vi.fn(async () => ({
        code: 0,
        stdout: "✅ 日程已添加",
        stderr: "",
      }));
      const ctx = buildTestCtx({
        Provider: "openclaw-weixin",
        Surface: "openclaw-weixin",
        OriginatingChannel: "openclaw-weixin",
        OriginatingTo: "wx-user-1",
        SenderId: "wx-user-1",
        ChatType: "direct",
        SessionKey: "agent:main:openclaw-weixin:primary:direct:wx-user-1",
        BodyForCommands: "帮我加个日程，明天下午3点和张总开会",
      });

      await tryHandleBundledSkillFastpass(
        {
          ctx,
          cfg: linkedCanonicalCfg,
        },
        {
          execFile,
          stateDir,
          env: { OPENCLAW_STATE_DIR: stateDir },
          calendarScriptPath: "/tmp/fake-sc",
          cronStorePath,
        },
      );

      const cronStore = JSON.parse(await fs.readFile(cronStorePath, "utf8")) as {
        jobs?: Array<{ name?: string; sessionKey?: string }>;
      };
      expect(cronStore.jobs?.map((job) => job.name)).toEqual([
        "openclaw:smart-calendar:weixin-digest:primary:wx-user-1:today-0700",
        "openclaw:smart-calendar:weixin-digest:primary:wx-user-1:tomorrow-2200",
      ]);
      expect(cronStore.jobs?.map((job) => job.sessionKey)).toEqual([
        "agent:main:direct:lijunjie",
        "agent:main:direct:lijunjie",
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("extracts grounded meeting links, content, and files into notes", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-01T09:00:00+08:00"));
    try {
      const execFile = vi.fn(async () => ({
        code: 0,
        stdout: "✅ 日程已添加",
        stderr: "",
      }));
      const ctx = buildTestCtx({
        Provider: "openclaw-weixin",
        Surface: "openclaw-weixin",
        OriginatingChannel: "openclaw-weixin",
        OriginatingTo: "wx-user-1",
        SenderId: "wx-user-1",
        ChatType: "direct",
        SessionKey: "agent:main:openclaw-weixin:primary:direct:wx-user-1",
        BodyForCommands:
          "帮我加个日程，明天下午3点和张总在腾讯会议开会讨论Q1进度，会议链接：https://meeting.example/q1，会议内容：过一遍预算和方案，会议文件：Q1预算表.xlsx，备注：带上合同",
        MediaPath: "/tmp/meeting-deck.pdf",
        MediaType: "application/pdf",
      });

      await tryHandleBundledSkillFastpass(
        { ctx },
        {
          execFile,
          stateDir: "/tmp/openclaw-state",
          env: { OPENCLAW_STATE_DIR: "/tmp/openclaw-state" },
          calendarScriptPath: "/tmp/fake-sc",
          cronStorePath: "/tmp/openclaw-state/cron/jobs.json",
        },
      );

      expect(execFile.mock.calls[0]?.[1]).toEqual([
        "/tmp/fake-sc",
        "add",
        "--date",
        "2026-04-02",
        "--time",
        "15:00",
        "--title",
        "开会讨论Q1进度",
        "--category",
        "会议",
        "--with",
        "张总",
        "--location",
        "腾讯会议",
        "--notes",
        [
          "带上合同",
          "会议内容: 过一遍预算和方案",
          "会议链接:\n- https://meeting.example/q1",
          "会议文件:\n- meeting-deck.pdf (application/pdf)\n- Q1预算表.xlsx",
        ].join("\n\n"),
        "明天下午3点和张总在腾讯会议开会讨论Q1进度，会议链接：https://meeting.example/q1，会议内容：过一遍预算和方案，会议文件：Q1预算表.xlsx，备注：带上合同",
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("normalizes chinese time and travel location for the user's Weixin add message", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-02T15:30:00+08:00"));
    try {
      const execFile = vi.fn(async () => ({
        code: 0,
        stdout: "✅ 日程已添加",
        stderr: "",
      }));
      const ctx = buildTestCtx({
        Provider: "openclaw-weixin",
        Surface: "openclaw-weixin",
        OriginatingChannel: "openclaw-weixin",
        OriginatingTo: "o9cq80xlx0ztnjhprklxlezdbudi@im.wechat",
        SenderId: "o9cq80xlx0ztnjhprklxlezdbudi@im.wechat",
        ChatType: "direct",
        SessionKey:
          "agent:main:openclaw-weixin:15b6a1154038-im-bot:direct:o9cq80xlx0ztnjhprklxlezdbudi@im.wechat",
        BodyForCommands: "记一下，我明天晚上八点十五，虹桥火车站的高铁去香港",
      });

      await tryHandleBundledSkillFastpass(
        { ctx },
        {
          execFile,
          stateDir: "/tmp/openclaw-state",
          env: { OPENCLAW_STATE_DIR: "/tmp/openclaw-state" },
          calendarScriptPath: "/tmp/fake-sc",
        },
      );

      expect(execFile.mock.calls[0]?.[1]).toEqual([
        "/tmp/fake-sc",
        "add",
        "--date",
        "2026-04-03",
        "--time",
        "20:15",
        "--title",
        "高铁去香港",
        "--category",
        "出行",
        "--location",
        "虹桥火车站",
        "我明天晚上八点十五，虹桥火车站的高铁去香港",
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not treat luggage or travel documents as participants", () => {
    expect(extractWeixinScheduleParticipants("我明天下午一点带身份证，港澳通行证和行李箱")).toEqual(
      [],
    );
  });

  it("stores default locations and temporary city overrides for linked canonical users", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-10T08:00:00+08:00"));
    try {
      const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "openclaw-fastpass-location-"));
      const currentCtx = buildTestCtx({
        Provider: "wecom",
        Surface: "wecom",
        OriginatingChannel: "wecom",
        ChatType: "direct",
        SessionKey: "agent:main:direct:lijunjie",
        BodyForCommands: "我现在在北京",
      });
      const overrideCtx = buildTestCtx({
        Provider: "wecom",
        Surface: "wecom",
        OriginatingChannel: "wecom",
        ChatType: "direct",
        SessionKey: "agent:main:direct:lijunjie",
        BodyForCommands: "接下来3天在上海",
      });

      const currentResult = await tryHandleBundledSkillFastpass(
        {
          ctx: currentCtx,
          cfg: linkedCanonicalCfg,
        },
        {
          stateDir,
          env: { OPENCLAW_STATE_DIR: stateDir },
        },
      );
      const overrideResult = await tryHandleBundledSkillFastpass(
        {
          ctx: overrideCtx,
          cfg: linkedCanonicalCfg,
        },
        {
          stateDir,
          env: { OPENCLAW_STATE_DIR: stateDir },
        },
      );

      expect(currentResult).toEqual({
        handled: true,
        payload: {
          text: "已更新默认城市为北京，后续日程提醒会带当地天气。",
        },
        reason: "bundled_skill_fastpass_location_update",
      });
      expect(overrideResult).toEqual({
        handled: true,
        payload: {
          text: "已记录，2026-04-10 到 2026-04-12 按上海天气提醒，结束后恢复默认城市。",
        },
        reason: "bundled_skill_fastpass_location_update",
      });

      const profile = JSON.parse(
        await fs.readFile(
          path.join(
            stateDir,
            "skills-data",
            "smart-calendar",
            "location-profiles",
            "lijunjie.json",
          ),
          "utf8",
        ),
      ) as {
        defaultLocation?: string;
        overrides?: Array<{
          startDate?: string;
          endDate?: string;
          location?: string;
          source?: string;
          updatedAt?: number;
        }>;
      };
      expect(profile.defaultLocation).toBe("北京");
      expect(profile.overrides).toEqual([
        {
          startDate: "2026-04-10",
          endDate: "2026-04-12",
          location: "上海",
          source: "explicit",
          updatedAt: expect.any(Number),
        },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("strips internal calendar ids from add replies and keeps luggage lists out of --with", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-02T20:05:00+08:00"));
    try {
      const execFile = vi.fn(async () => ({
        code: 0,
        stdout:
          "✅ 日程已添加:\n   🤝 带身份证，港澳通行证和行李箱\n   📆 4月3日 周五 13:00\n   🔖 ID: evt_20260403_96bdf3\n",
        stderr: "",
      }));
      const ctx = buildTestCtx({
        Provider: "openclaw-weixin",
        Surface: "openclaw-weixin",
        OriginatingChannel: "openclaw-weixin",
        OriginatingTo: "o9cq80xlx0ztnjhprklxlezdbudi@im.wechat",
        SenderId: "o9cq80xlx0ztnjhprklxlezdbudi@im.wechat",
        ChatType: "direct",
        SessionKey:
          "agent:main:openclaw-weixin:15b6a1154038-im-bot:direct:o9cq80xlx0ztnjhprklxlezdbudi@im.wechat",
        BodyForCommands: "记一下，我明天下午一点带身份证，港澳通行证和行李箱",
      });

      const result = await tryHandleBundledSkillFastpass(
        { ctx },
        {
          execFile,
          stateDir: "/tmp/openclaw-state",
          env: { OPENCLAW_STATE_DIR: "/tmp/openclaw-state" },
          calendarScriptPath: "/tmp/fake-sc",
        },
      );

      expect(result).toEqual({
        handled: true,
        payload: {
          text: "✅ 日程已添加:\n   🤝 带身份证，港澳通行证和行李箱\n   📆 4月3日 周五 13:00",
        },
        reason: "bundled_skill_fastpass_calendar_add",
      });
      expect(execFile.mock.calls[0]?.[1]).toEqual([
        "/tmp/fake-sc",
        "add",
        "--date",
        "2026-04-03",
        "--time",
        "13:00",
        "--title",
        "带身份证，港澳通行证和行李箱",
        "我明天下午一点带身份证，港澳通行证和行李箱",
      ]);
      expect(execFile.mock.calls[0]?.[1]).not.toContain("--with");
    } finally {
      vi.useRealTimers();
    }
  });

  it("fast-passes direct schedule lookups into calendar show", async () => {
    const execFile = vi
      .fn()
      .mockResolvedValueOnce({
        code: 0,
        stdout: jsonOutput({
          ok: true,
          calendar_home:
            "/tmp/openclaw-state/skills-data/smart-calendar/weixin-dm/primary/wx-user-1",
          query: {
            start_date: "2026-04-06",
            end_date: "2026-04-12",
          },
          events: [
            {
              id: "evt_week_1",
              date: "2026-04-09",
              time: "09:00",
              title: "和张总开会",
              category: "会议",
              participants: ["张总"],
              location: "3楼会议室",
              notes: "",
              priority: "normal",
              icon: "🤝",
            },
          ],
          tips: [],
        }),
        stderr: "",
      })
      .mockResolvedValueOnce({
        code: 0,
        stdout: jsonOutput({
          ok: true,
          calendar_home:
            "/tmp/openclaw-state/skills-data/smart-calendar/weixin-dm/primary/wx-user-1",
          mode: "calendar",
          view: "week",
          output_path:
            "/tmp/openclaw-state/skills-data/smart-calendar/weixin-dm/primary/wx-user-1/output/calendar_week.png",
          start_date: "2026-04-06",
          end_date: "2026-04-12",
          events: [],
        }),
        stderr: "",
      });
    const ctx = buildTestCtx({
      Provider: "openclaw-weixin",
      Surface: "openclaw-weixin",
      OriginatingChannel: "openclaw-weixin",
      OriginatingTo: "wx-user-1",
      ChatType: "direct",
      SessionKey: "agent:main:openclaw-weixin:primary:direct:wx-user-1",
      BodyForCommands: "看看这周和张总的日程",
    });

    const result = await tryHandleBundledSkillFastpass(
      { ctx },
      {
        execFile,
        stateDir: "/tmp/openclaw-state",
        env: { OPENCLAW_STATE_DIR: "/tmp/openclaw-state" },
        calendarScriptPath: "/tmp/fake-sc",
      },
    );

    expect(result).toEqual({
      handled: true,
      payload: {
        text: [
          "📅 4月6日 周一 至 4月12日 周日日程",
          "",
          "4月9日 周四",
          "1. 09:00 🤝 和张总开会",
          "   参与人：张总",
          "   地点：3楼会议室",
        ].join("\n"),
        mediaUrl:
          "/tmp/openclaw-state/skills-data/smart-calendar/weixin-dm/primary/wx-user-1/output/calendar_week.png",
      },
      reason: "bundled_skill_fastpass_calendar_show_render",
    });
    expect(execFile.mock.calls[0]?.[1]).toEqual([
      "/tmp/fake-sc",
      "show",
      "--week",
      "--with",
      "张总",
      "--json",
    ]);
    expect(execFile.mock.calls[1]?.[1]).toEqual([
      "/tmp/fake-sc",
      "render",
      "--week",
      "--view",
      "week",
      "--with",
      "张总",
      "--json",
    ]);
  });

  it("fast-passes next-week wecom direct lookups through the linked Weixin calendar home", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-10T09:00:00+08:00"));
    try {
      const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "openclaw-fastpass-wecom-week-"));
      const linkedHome = path.join(
        stateDir,
        "skills-data",
        "smart-calendar",
        "weixin-dm",
        "primary",
        "wx-user-1",
      );
      await fs.mkdir(linkedHome, { recursive: true });

      const execFile = vi
        .fn()
        .mockResolvedValueOnce({
          code: 0,
          stdout: jsonOutput({
            ok: true,
            calendar_home: linkedHome,
            query: {
              start_date: "2026-04-13",
              end_date: "2026-04-19",
            },
            events: [
              {
                id: "evt_week_wecom_1",
                date: "2026-04-15",
                time: "09:30",
                title: "理疗",
                category: "其他",
                participants: [],
                location: "",
                notes: "",
                priority: "normal",
                icon: "📌",
              },
            ],
            tips: [],
          }),
          stderr: "",
        })
        .mockResolvedValueOnce({
          code: 0,
          stdout: jsonOutput({
            ok: true,
            calendar_home: linkedHome,
            mode: "calendar",
            view: "week",
            output_path: path.join(linkedHome, "output", "calendar_week.png"),
            start_date: "2026-04-13",
            end_date: "2026-04-19",
            events: [],
          }),
          stderr: "",
        });
      const ctx = buildTestCtx({
        Provider: "wecom",
        Surface: "wecom",
        OriginatingChannel: "wecom",
        OriginatingTo: "LiJunJie",
        SenderId: "LiJunJie",
        ChatType: "direct",
        SessionKey: "agent:main:direct:lijunjie",
        BodyForCommands: "我下一周的日程",
      });

      const result = await tryHandleBundledSkillFastpass(
        {
          ctx,
          cfg: linkedCanonicalCfg,
        },
        {
          execFile,
          stateDir,
          env: { OPENCLAW_STATE_DIR: stateDir },
          calendarScriptPath: "/tmp/fake-sc",
        },
      );

      expect(result).toEqual({
        handled: true,
        payload: {
          text: [
            "📅 4月13日 周一 至 4月19日 周日日程",
            "",
            "4月15日 周三",
            "1. 09:30 📌 理疗",
          ].join("\n"),
          mediaUrl: path.join(linkedHome, "output", "calendar_week.png"),
        },
        reason: "bundled_skill_fastpass_calendar_show_render",
      });
      expect(execFile).toHaveBeenCalledTimes(2);
      expect(execFile.mock.calls[0]?.[1]).toEqual([
        "/tmp/fake-sc",
        "show",
        "--range",
        "2026-04-13~2026-04-19",
        "--json",
      ]);
      expect(execFile.mock.calls[0]?.[2]).toMatchObject({
        env: expect.objectContaining({
          SMART_CALENDAR_HOME: linkedHome,
        }),
      });
      expect(execFile.mock.calls[1]?.[1]).toEqual([
        "/tmp/fake-sc",
        "render",
        "--range",
        "2026-04-13~2026-04-19",
        "--view",
        "week",
        "--json",
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("appends weather for the travel city inferred from the day's schedule", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-04-02T22:00:00+08:00"));
      const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "openclaw-fastpass-weather-"));
      const linkedHome = path.join(
        stateDir,
        "skills-data",
        "smart-calendar",
        "weixin-dm",
        "primary",
        "wx-user-1",
      );
      await fs.mkdir(linkedHome, { recursive: true });
      const execFile = vi.fn(async () => ({
        code: 0,
        stdout: jsonOutput({
          ok: true,
          calendar_home: linkedHome,
          query: {
            start_date: "2026-04-03",
            end_date: "2026-04-03",
          },
          events: [
            {
              id: "evt_trip_1",
              date: "2026-04-03",
              time: "20:15",
              title: "高铁去香港",
              category: "出行",
              participants: [],
              location: "虹桥火车站",
              notes: "",
              priority: "normal",
              icon: "✈️",
            },
          ],
          tips: [],
        }),
        stderr: "",
      }));
      const weatherLookup = vi.fn(async ({ location }: { location: string }) => {
        return `🌤️ ${location}天气：多云，21~27°C`;
      });
      const ctx = buildTestCtx({
        Provider: "wecom",
        Surface: "wecom",
        OriginatingChannel: "wecom",
        ChatType: "direct",
        SessionKey: "agent:main:direct:lijunjie",
        BodyForCommands: "看看明天的日程，文字总结版",
      });

      const result = await tryHandleBundledSkillFastpass(
        {
          ctx,
          cfg: linkedCanonicalCfg,
        },
        {
          execFile,
          stateDir,
          env: { OPENCLAW_STATE_DIR: stateDir },
          calendarScriptPath: "/tmp/fake-sc",
          weatherLookup,
        },
      );

      expect(weatherLookup).toHaveBeenCalledWith({
        location: "香港",
        targetDate: "2026-04-03",
        nowMs: expect.any(Number),
      });
      expect(result).toEqual({
        handled: true,
        payload: {
          text: [
            "📅 4月3日 周五日程",
            "1. 20:15 ✈️ 高铁去香港",
            "   地点：虹桥火车站",
            "",
            "🌤️ 香港天气：多云，21~27°C",
          ].join("\n"),
        },
        reason: "bundled_skill_fastpass_calendar_show",
      });
      expect(execFile.mock.calls[0]?.[2]).toMatchObject({
        env: expect.objectContaining({
          SMART_CALENDAR_HOME: linkedHome,
        }),
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps cron-event digest date and weather stable for canonical direct reminders", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-04-12T07:00:00+08:00"));
      const stateDir = await fs.mkdtemp(
        path.join(os.tmpdir(), "openclaw-fastpass-cron-weather-"),
      );
      const linkedHome = path.join(
        stateDir,
        "skills-data",
        "smart-calendar",
        "weixin-dm",
        "primary",
        "wx-user-1",
      );
      await fs.mkdir(linkedHome, { recursive: true });
      await fs.mkdir(
        path.join(stateDir, "skills-data", "smart-calendar", "location-profiles"),
        {
          recursive: true,
        },
      );
      await fs.writeFile(
        path.join(stateDir, "skills-data", "smart-calendar", "location-profiles", "lijunjie.json"),
        JSON.stringify({
          defaultLocation: "上海",
          overrides: [],
          updatedAt: Date.now(),
        }),
        "utf8",
      );
      const execFile = vi
        .fn()
        .mockResolvedValueOnce({
          code: 0,
          stdout: jsonOutput({
            ok: true,
            calendar_home: linkedHome,
            query: {
              start_date: "2026-04-12",
              end_date: "2026-04-12",
            },
            events: [],
            tips: [],
          }),
          stderr: "",
        })
        .mockResolvedValueOnce({
          code: 0,
          stdout: jsonOutput({
            ok: true,
            calendar_home: linkedHome,
            mode: "calendar",
            view: "day",
            output_path: path.join(linkedHome, "output", "calendar_day.png"),
            start_date: "2026-04-12",
            end_date: "2026-04-12",
            events: [],
          }),
          stderr: "",
        });
      const weatherLookup = vi.fn(async ({ location }: { location: string }) => {
        return `🌤️ ${location}天气：细雨，12~13°C，降雨概率100%`;
      });
      const ctx = buildTestCtx({
        Provider: "cron-event",
        Surface: "cron-event",
        OriginatingChannel: "cron-event",
        ChatType: "direct",
        SessionKey: "agent:main:direct:lijunjie",
        Body: [
          "A scheduled reminder has been triggered. The reminder content is:",
          "",
          "发我[[openclaw_calendar_digest_date:+0]]的日程，文字总结版和日历图片都要",
          "",
          "Please relay this reminder to the user in a helpful and friendly way.",
        ].join("\n"),
      });

      const result = await tryHandleBundledSkillFastpass(
        {
          ctx,
          cfg: linkedCanonicalCfg,
        },
        {
          execFile,
          stateDir,
          env: { OPENCLAW_STATE_DIR: stateDir },
          calendarScriptPath: "/tmp/fake-sc",
          weatherLookup,
        },
      );

      expect(result).toEqual({
        handled: true,
        payload: {
          text: [
            "📅 4月12日 周日日程",
            "暂无日程",
            "",
            "🌤️ 上海天气：细雨，12~13°C，降雨概率100%",
          ].join("\n"),
          mediaUrl: path.join(linkedHome, "output", "calendar_day.png"),
        },
        reason: "bundled_skill_fastpass_calendar_show_render",
      });
      expect(execFile.mock.calls[0]?.[1]).toEqual([
        "/tmp/fake-sc",
        "show",
        "--date",
        "4月12日 周日的日程，文字总结版和日历图片都要",
        "--json",
      ]);
      expect(execFile.mock.calls[0]?.[2]).toMatchObject({
        env: expect.objectContaining({
          SMART_CALENDAR_HOME: linkedHome,
        }),
      });
      expect(execFile.mock.calls[1]?.[1]).toEqual([
        "/tmp/fake-sc",
        "render",
        "--view",
        "day",
        "--date",
        "4月12日 周日的日程，文字总结版和日历图片都要",
        "--json",
      ]);
      expect(weatherLookup).toHaveBeenCalledWith({
        location: "上海",
        targetDate: "2026-04-12",
        nowMs: expect.any(Number),
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("splits multi-event adds into the linked calendar home for canonical direct sessions", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-10T12:29:00+08:00"));
    try {
      const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "openclaw-fastpass-linked-add-"));
      const linkedHome = path.join(
        stateDir,
        "skills-data",
        "smart-calendar",
        "weixin-dm",
        "primary",
        "wx-user-1",
      );
      await fs.mkdir(linkedHome, { recursive: true });

      const execFile = vi
        .fn()
        .mockResolvedValueOnce({
          code: 0,
          stdout: "✅ 日程已添加",
          stderr: "",
        })
        .mockResolvedValueOnce({
          code: 0,
          stdout: "✅ 日程已添加",
          stderr: "",
        });
      const ctx = buildTestCtx({
        Provider: "openclaw-weixin",
        Surface: "openclaw-weixin",
        OriginatingChannel: "openclaw-weixin",
        OriginatingTo: "wx-user-1",
        SenderId: "wx-user-1",
        ChatType: "direct",
        SessionKey: "agent:main:direct:lijunjie",
        BodyForCommands: "记一下，我明天早晨九点半去理疗，中午十二点去同学聚会",
      });

      const result = await tryHandleBundledSkillFastpass(
        {
          ctx,
          cfg: linkedCanonicalCfg,
        },
        {
          execFile,
          stateDir,
          env: { OPENCLAW_STATE_DIR: stateDir },
          calendarScriptPath: "/tmp/fake-sc",
        },
      );

      expect(result).toEqual({
        handled: true,
        payload: {
          text: "已记到4月11日 周六：\n- 09:30 理疗\n- 12:00 同学聚会",
        },
        reason: "bundled_skill_fastpass_calendar_add",
      });
      expect(execFile).toHaveBeenCalledTimes(2);
      expect(execFile.mock.calls[0]?.[1]).toEqual([
        "/tmp/fake-sc",
        "add",
        "--date",
        "2026-04-11",
        "--time",
        "09:30",
        "--title",
        "理疗",
        "我明天早晨九点半去理疗",
      ]);
      expect(execFile.mock.calls[1]?.[1]).toEqual([
        "/tmp/fake-sc",
        "add",
        "--date",
        "2026-04-11",
        "--time",
        "12:00",
        "--title",
        "同学聚会",
        "中午十二点去同学聚会",
      ]);
      expect(execFile.mock.calls[0]?.[2]).toMatchObject({
        env: expect.objectContaining({
          SMART_CALENDAR_HOME: linkedHome,
        }),
      });
      expect(execFile.mock.calls[1]?.[2]).toMatchObject({
        env: expect.objectContaining({
          SMART_CALENDAR_HOME: linkedHome,
        }),
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("returns a media payload when the user asks for a schedule image", async () => {
    const execFile = vi.fn(async () => ({
      code: 0,
      stdout: jsonOutput({
        ok: true,
        calendar_home: "/tmp/openclaw-state/skills-data/smart-calendar/weixin-dm/primary/wx-user-1",
        mode: "calendar",
        view: "week",
        output_path:
          "/tmp/openclaw-state/skills-data/smart-calendar/weixin-dm/primary/wx-user-1/output/calendar_week.png",
        start_date: "2026-04-06",
        end_date: "2026-04-12",
        events: [],
      }),
      stderr: "",
    }));
    const ctx = buildTestCtx({
      Provider: "openclaw-weixin",
      Surface: "openclaw-weixin",
      OriginatingChannel: "openclaw-weixin",
      OriginatingTo: "wx-user-1",
      ChatType: "direct",
      SessionKey: "agent:main:openclaw-weixin:primary:direct:wx-user-1",
      BodyForCommands: "把本周日历图发给我",
    });

    const result = await tryHandleBundledSkillFastpass(
      { ctx },
      {
        execFile,
        stateDir: "/tmp/openclaw-state",
        env: { OPENCLAW_STATE_DIR: "/tmp/openclaw-state" },
        calendarScriptPath: "/tmp/fake-sc",
      },
    );

    expect(result).toEqual({
      handled: true,
      payload: {
        text: "✅ 日历图已生成",
        mediaUrl:
          "/tmp/openclaw-state/skills-data/smart-calendar/weixin-dm/primary/wx-user-1/output/calendar_week.png",
      },
      reason: "bundled_skill_fastpass_calendar_render",
    });
    expect(execFile.mock.calls[0]?.[1]).toEqual([
      "/tmp/fake-sc",
      "render",
      "--week",
      "--view",
      "week",
      "--json",
    ]);
  });

  it("uses a concrete future-seven-days range for text-only schedule summaries", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-01T09:00:00+08:00"));
    try {
      const execFile = vi.fn(async () => ({
        code: 0,
        stdout: jsonOutput({
          ok: true,
          calendar_home: "/tmp/cal",
          query: {
            start_date: "2026-04-01",
            end_date: "2026-04-07",
          },
          events: [],
          tips: [],
        }),
        stderr: "",
      }));
      const ctx = buildTestCtx({
        Provider: "openclaw-weixin",
        Surface: "openclaw-weixin",
        OriginatingChannel: "openclaw-weixin",
        OriginatingTo: "wx-user-1",
        ChatType: "direct",
        SessionKey: "agent:main:openclaw-weixin:primary:direct:wx-user-1",
        BodyForCommands: "给我未来七天的日程文字总结版",
      });

      const result = await tryHandleBundledSkillFastpass(
        { ctx },
        {
          execFile,
          stateDir: "/tmp/openclaw-state",
          env: { OPENCLAW_STATE_DIR: "/tmp/openclaw-state" },
          calendarScriptPath: "/tmp/fake-sc",
        },
      );

      expect(result).toEqual({
        handled: true,
        payload: {
          text: "📅 4月1日 周三 至 4月7日 周二日程\n这段时间暂无日程",
        },
        reason: "bundled_skill_fastpass_calendar_show",
      });
      expect(execFile).toHaveBeenCalledTimes(1);
      expect(execFile.mock.calls[0]?.[1]).toEqual([
        "/tmp/fake-sc",
        "show",
        "--range",
        "2026-04-01~2026-04-07",
        "--json",
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("uses a concrete future-seven-days range for 接下来一周 text lookups", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-10T09:00:00+08:00"));
    try {
      const execFile = vi.fn(async () => ({
        code: 0,
        stdout: jsonOutput({
          ok: true,
          calendar_home: "/tmp/cal",
          query: {
            start_date: "2026-04-10",
            end_date: "2026-04-16",
          },
          events: [],
          tips: [],
        }),
        stderr: "",
      }));
      const ctx = buildTestCtx({
        Provider: "openclaw-weixin",
        Surface: "openclaw-weixin",
        OriginatingChannel: "openclaw-weixin",
        OriginatingTo: "wx-user-1",
        ChatType: "direct",
        SessionKey: "agent:main:openclaw-weixin:primary:direct:wx-user-1",
        BodyForCommands: "给我接下来一周的日程文字总结版",
      });

      const result = await tryHandleBundledSkillFastpass(
        { ctx },
        {
          execFile,
          stateDir: "/tmp/openclaw-state",
          env: { OPENCLAW_STATE_DIR: "/tmp/openclaw-state" },
          calendarScriptPath: "/tmp/fake-sc",
        },
      );

      expect(result).toEqual({
        handled: true,
        payload: {
          text: "📅 4月10日 周五 至 4月16日 周四日程\n这段时间暂无日程",
        },
        reason: "bundled_skill_fastpass_calendar_show",
      });
      expect(execFile).toHaveBeenCalledTimes(1);
      expect(execFile.mock.calls[0]?.[1]).toEqual([
        "/tmp/fake-sc",
        "show",
        "--range",
        "2026-04-10~2026-04-16",
        "--json",
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("returns text and image by default for future-ten-days lookups", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-01T09:00:00+08:00"));
    try {
      const execFile = vi
        .fn()
        .mockResolvedValueOnce({
          code: 0,
          stdout: jsonOutput({
            ok: true,
            calendar_home: "/tmp/cal",
            query: {
              start_date: "2026-04-01",
              end_date: "2026-04-10",
            },
            events: [
              {
                id: "evt_range_1",
                date: "2026-04-03",
                time: "19:30",
                title: "高铁去杭州",
                category: "出行",
                participants: [],
                location: "上海虹桥站",
                notes: "",
                priority: "normal",
                icon: "✈️",
              },
            ],
            tips: [],
          }),
          stderr: "",
        })
        .mockResolvedValueOnce({
          code: 0,
          stdout: jsonOutput({
            ok: true,
            calendar_home: "/tmp/cal",
            mode: "calendar",
            view: "week",
            output_path:
              "/tmp/openclaw-state/skills-data/smart-calendar/weixin-dm/primary/wx-user-1/output/calendar_week.png",
            start_date: "2026-04-01",
            end_date: "2026-04-10",
            events: [],
          }),
          stderr: "",
        });
      const ctx = buildTestCtx({
        Provider: "openclaw-weixin",
        Surface: "openclaw-weixin",
        OriginatingChannel: "openclaw-weixin",
        OriginatingTo: "wx-user-1",
        ChatType: "direct",
        SessionKey: "agent:main:openclaw-weixin:primary:direct:wx-user-1",
        BodyForCommands: "发我未来10天的日程",
      });

      const result = await tryHandleBundledSkillFastpass(
        { ctx },
        {
          execFile,
          stateDir: "/tmp/openclaw-state",
          env: { OPENCLAW_STATE_DIR: "/tmp/openclaw-state" },
          calendarScriptPath: "/tmp/fake-sc",
        },
      );

      expect(result).toEqual({
        handled: true,
        payload: {
          text: [
            "📅 4月1日 周三 至 4月10日 周五日程",
            "",
            "4月3日 周五",
            "1. 19:30 ✈️ 高铁去杭州",
            "   地点：上海虹桥站",
          ].join("\n"),
          mediaUrl:
            "/tmp/openclaw-state/skills-data/smart-calendar/weixin-dm/primary/wx-user-1/output/calendar_week.png",
        },
        reason: "bundled_skill_fastpass_calendar_show_render",
      });
      expect(execFile.mock.calls[0]?.[1]).toEqual([
        "/tmp/fake-sc",
        "show",
        "--range",
        "2026-04-01~2026-04-10",
        "--json",
      ]);
      expect(execFile.mock.calls[1]?.[1]).toEqual([
        "/tmp/fake-sc",
        "render",
        "--range",
        "2026-04-01~2026-04-10",
        "--view",
        "week",
        "--json",
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("resolves canonical cron reminders through the linked Weixin calendar home", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-04-02T09:00:00+08:00"));
      const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "openclaw-fastpass-canonical-"));
      const linkedHome = path.join(
        stateDir,
        "skills-data",
        "smart-calendar",
        "weixin-dm",
        "primary",
        "wx-user-1",
      );
      await fs.mkdir(linkedHome, { recursive: true });
      const execFile = vi.fn(async () => ({
        code: 0,
        stdout: jsonOutput({
          ok: true,
          calendar_home: linkedHome,
          query: {
            start_date: "2026-04-02",
            end_date: "2026-04-02",
          },
          events: [],
          tips: [],
        }),
        stderr: "",
      }));
      const ctx = buildTestCtx({
        Provider: "cron-event",
        Surface: "cron-event",
        OriginatingChannel: "cron-event",
        ChatType: "direct",
        SessionKey: "agent:main:direct:lijunjie",
        Body: [
          "A scheduled reminder has been triggered. The reminder content is:",
          "",
          "发我[[openclaw_calendar_digest_date:+0]]的日程，文字总结版",
          "",
          "Please relay this reminder to the user in a helpful and friendly way.",
        ].join("\n"),
      });

      const result = await tryHandleBundledSkillFastpass(
        {
          ctx,
          cfg: linkedCanonicalCfg,
        },
        {
          execFile,
          stateDir,
          env: { OPENCLAW_STATE_DIR: stateDir },
          calendarScriptPath: "/tmp/fake-sc",
        },
      );

      expect(result).toEqual({
        handled: true,
        payload: {
          text: "📅 4月2日 周四日程\n暂无日程",
        },
        reason: "bundled_skill_fastpass_calendar_show",
      });
      expect(execFile.mock.calls[0]?.[1]).toEqual([
        "/tmp/fake-sc",
        "show",
        "--date",
        "4月2日 周四的日程，文字总结版",
        "--json",
      ]);
      expect(execFile.mock.calls[0]?.[2]).toMatchObject({
        env: expect.objectContaining({
          SMART_CALENDAR_HOME: linkedHome,
        }),
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("unwraps cron reminder prompts and resolves them through the same schedule fast-pass", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-04-02T09:00:00+08:00"));
      const execFile = vi
        .fn()
        .mockResolvedValueOnce({
          code: 0,
          stdout: jsonOutput({
            ok: true,
            calendar_home: "/tmp/cal",
            query: {
              start_date: "2026-04-02",
              end_date: "2026-04-02",
            },
            events: [
              {
                id: "evt_day_1",
                date: "2026-04-02",
                time: "09:00",
                title: "晨会",
                category: "会议",
                participants: ["张总"],
                location: "腾讯会议",
                notes: "过一遍今日安排",
                priority: "normal",
                icon: "🤝",
              },
            ],
            tips: [],
          }),
          stderr: "",
        })
        .mockResolvedValueOnce({
          code: 0,
          stdout: jsonOutput({
            ok: true,
            calendar_home: "/tmp/cal",
            mode: "calendar",
            view: "day",
            output_path:
              "/tmp/openclaw-state/skills-data/smart-calendar/weixin-dm/primary/wx-user-1/output/calendar_day.png",
            start_date: "2026-04-02",
            end_date: "2026-04-02",
            events: [],
          }),
          stderr: "",
        });
      const ctx = buildTestCtx({
        Provider: "cron-event",
        OriginatingChannel: "openclaw-weixin",
        OriginatingTo: "wx-user-1",
        ChatType: "direct",
        SessionKey: "agent:main:openclaw-weixin:primary:direct:wx-user-1",
        Body: "A scheduled reminder has been triggered. The reminder content is:\n\n发我今天的日程，文字总结版和日历图片都要\n\nPlease relay this reminder to the user in a helpful and friendly way.",
      });

      const result = await tryHandleBundledSkillFastpass(
        { ctx },
        {
          execFile,
          stateDir: "/tmp/openclaw-state",
          env: { OPENCLAW_STATE_DIR: "/tmp/openclaw-state" },
          calendarScriptPath: "/tmp/fake-sc",
        },
      );

      expect(result).toEqual({
        handled: true,
        payload: {
          text: [
            "📅 4月2日 周四日程",
            "1. 09:00 🤝 晨会",
            "   参与人：张总",
            "   地点：腾讯会议",
            "   备注：过一遍今日安排",
          ].join("\n"),
          mediaUrl:
            "/tmp/openclaw-state/skills-data/smart-calendar/weixin-dm/primary/wx-user-1/output/calendar_day.png",
        },
        reason: "bundled_skill_fastpass_calendar_show_render",
      });
      expect(execFile.mock.calls[0]?.[1]).toEqual([
        "/tmp/fake-sc",
        "show",
        "--date",
        "4月2日 周四的日程，文字总结版和日历图片都要",
        "--json",
      ]);
      expect(execFile.mock.calls[1]?.[1]).toEqual([
        "/tmp/fake-sc",
        "render",
        "--view",
        "day",
        "--date",
        "4月2日 周四的日程，文字总结版和日历图片都要",
        "--json",
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("falls back to llm instead of leaking internal render tracebacks into cron reminder replies", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-04-09T22:00:00+08:00"));
      const execFile = vi
        .fn()
        .mockResolvedValueOnce({
          code: 0,
          stdout: jsonOutput({
            ok: true,
            calendar_home: "/tmp/cal",
            query: {
              start_date: "2026-04-10",
              end_date: "2026-04-10",
            },
            events: [],
            tips: [],
          }),
          stderr: "",
        })
        .mockResolvedValueOnce({
          code: 1,
          stdout: "",
          stderr: [
            "Traceback (most recent call last):",
            '  File "/tmp/render.py", line 42, in <module>',
            '    page.set_content(html, wait_until="load")',
            "playwright._impl._errors.TimeoutError: Page.set_content: Timeout 30000ms exceeded.",
            "Call log:",
            '  - setting frame content, waiting until "load"',
          ].join("\n"),
        });
      const ctx = buildTestCtx({
        Provider: "cron-event",
        OriginatingChannel: "openclaw-weixin",
        OriginatingTo: "wx-user-1",
        ChatType: "direct",
        SessionKey: "agent:main:openclaw-weixin:primary:direct:wx-user-1",
        Body: [
          "A scheduled reminder has been triggered. The reminder content is:",
          "",
          "发我[[openclaw_calendar_digest_date:+1]]的日程，文字总结版和日历图片都要",
          "",
          "Please relay this reminder to the user in a helpful and friendly way.",
        ].join("\n"),
      });

      const result = await tryHandleBundledSkillFastpass(
        { ctx },
        {
          execFile,
          stateDir: "/tmp/openclaw-state",
          env: { OPENCLAW_STATE_DIR: "/tmp/openclaw-state" },
          calendarScriptPath: "/tmp/fake-sc",
        },
      );

      expect(result).toEqual({
        handled: false,
      });
      expect(execFile.mock.calls[0]?.[1]).toEqual([
        "/tmp/fake-sc",
        "show",
        "--date",
        "4月10日 周五的日程，文字总结版和日历图片都要",
        "--json",
      ]);
      expect(execFile.mock.calls[1]?.[1]).toEqual([
        "/tmp/fake-sc",
        "render",
        "--view",
        "day",
        "--date",
        "4月10日 周五的日程，文字总结版和日历图片都要",
        "--json",
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("expands reminder date tokens for cron-event prompts without overwriting route metadata", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-04-02T09:00:00+08:00"));
      const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "openclaw-fastpass-cron-"));
      const calendarHome = path.join(
        stateDir,
        "skills-data",
        "smart-calendar",
        "weixin-dm",
        "15b6a1154038-im-bot",
        "o9cq80xlx0ztnjhprklxlezdbudi%40im.wechat",
      );
      const metadataPath = path.join(calendarHome, ".openclaw-weixin-route.json");
      const existingMetadata = {
        channel: "openclaw-weixin",
        accountId: "15b6a1154038-im-bot",
        to: "o9cq80xlx0ztnjhprklxlezdbudi@im.wechat",
        senderId: "o9cq80xlx0ztnjhprklxlezdbudi@im.wechat",
        sessionKey:
          "agent:main:openclaw-weixin:15b6a1154038-im-bot:direct:o9cq80xlx0ztnjhprklxlezdbudi@im.wechat",
        updatedAt: 123,
      };
      await fs.mkdir(calendarHome, { recursive: true });
      await fs.writeFile(metadataPath, JSON.stringify(existingMetadata, null, 2), "utf8");
      const execFile = vi.fn(async () => ({
        code: 0,
        stdout: jsonOutput({
          ok: true,
          calendar_home: "/tmp/cal",
          query: {
            start_date: "2026-04-02",
            end_date: "2026-04-02",
          },
          events: [],
          tips: [],
        }),
        stderr: "",
      }));
      const ctx = buildTestCtx({
        Provider: "cron-event",
        OriginatingChannel: "openclaw-weixin",
        OriginatingTo: "heartbeat",
        ChatType: "direct",
        SessionKey:
          "agent:main:openclaw-weixin:15b6a1154038-im-bot:direct:o9cq80xlx0ztnjhprklxlezdbudi@im.wechat",
        Body: [
          "A scheduled reminder has been triggered. The reminder content is:",
          "",
          "发我[[openclaw_calendar_digest_date:+0]]的日程，文字总结版",
          "",
          "Please relay this reminder to the user in a helpful and friendly way.",
        ].join("\n"),
      });

      const result = await tryHandleBundledSkillFastpass(
        { ctx },
        {
          execFile,
          stateDir,
          env: { OPENCLAW_STATE_DIR: stateDir },
          calendarScriptPath: "/tmp/fake-sc",
        },
      );

      expect(result).toEqual({
        handled: true,
        payload: {
          text: "📅 4月2日 周四日程\n暂无日程",
        },
        reason: "bundled_skill_fastpass_calendar_show",
      });
      expect(execFile.mock.calls[0]?.[1]).toEqual([
        "/tmp/fake-sc",
        "show",
        "--date",
        "4月2日 周四的日程，文字总结版",
        "--json",
      ]);
      const metadata = JSON.parse(await fs.readFile(metadataPath, "utf8")) as Record<
        string,
        unknown
      >;
      expect(metadata).toEqual(existingMetadata);
    } finally {
      vi.useRealTimers();
    }
  });

  it("prefers the current cron-event body when stale command fields still point at an older reminder", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-04-02T09:00:00+08:00"));
      const execFile = vi.fn(async () => ({
        code: 0,
        stdout: jsonOutput({
          ok: true,
          calendar_home: "/tmp/cal",
          query: {
            start_date: "2026-04-09",
            end_date: "2026-04-09",
          },
          events: [],
          tips: [],
        }),
        stderr: "",
      }));
      const staleReminder = "发我2026年4月3日周五的日程，文字总结版和日历图片都要";
      const ctx = buildTestCtx({
        Provider: "cron-event",
        OriginatingChannel: "openclaw-weixin",
        OriginatingTo: "wx-user-1",
        ChatType: "direct",
        SessionKey: "agent:main:openclaw-weixin:primary:direct:wx-user-1",
        BodyForCommands: staleReminder,
        CommandBody: staleReminder,
        RawBody: staleReminder,
        Body: [
          "A scheduled reminder has been triggered. The reminder content is:",
          "",
          "发我2026年4月9日周四的日程，文字总结版",
          "",
          "Please relay this reminder to the user in a helpful and friendly way.",
        ].join("\n"),
      });

      const result = await tryHandleBundledSkillFastpass(
        { ctx },
        {
          execFile,
          stateDir: "/tmp/openclaw-state",
          env: { OPENCLAW_STATE_DIR: "/tmp/openclaw-state" },
          calendarScriptPath: "/tmp/fake-sc",
        },
      );

      expect(result).toEqual({
        handled: true,
        payload: {
          text: "📅 4月9日 周四日程\n暂无日程",
        },
        reason: "bundled_skill_fastpass_calendar_show",
      });
      expect(execFile).toHaveBeenCalledTimes(1);
      expect(execFile.mock.calls[0]?.[1]).toEqual([
        "/tmp/fake-sc",
        "show",
        "--date",
        "2026年4月9日周四的日程，文字总结版",
        "--json",
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("upgrades legacy reminder jobs to tokenized prompts on the next Weixin calendar write", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-01T09:00:00+08:00"));
    try {
      const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "openclaw-fastpass-upgrade-"));
      const cronStorePath = path.join(stateDir, "cron", "jobs.json");
      await fs.mkdir(path.dirname(cronStorePath), { recursive: true });
      await fs.writeFile(
        cronStorePath,
        JSON.stringify(
          {
            version: 1,
            jobs: [
              {
                id: "job-today",
                name: "openclaw:smart-calendar:weixin-digest:primary:wx-user-1:today-0700",
                description: "Auto-generated Weixin smart-calendar daily digest",
                enabled: true,
                sessionTarget: "main",
                wakeMode: "now",
                sessionKey: "agent:main:openclaw-weixin:primary:direct:wx-user-1",
                payload: { kind: "systemEvent", text: "发我今天的日程，文字总结版和日历图片都要" },
                schedule: { kind: "cron", expr: "0 7 * * *", tz: "Asia/Shanghai", staggerMs: 0 },
                createdAtMs: 1,
                state: {},
              },
              {
                id: "job-tomorrow",
                name: "openclaw:smart-calendar:weixin-digest:primary:wx-user-1:tomorrow-2200",
                description: "Auto-generated Weixin smart-calendar daily digest",
                enabled: true,
                sessionTarget: "main",
                wakeMode: "now",
                sessionKey: "agent:main:openclaw-weixin:primary:direct:wx-user-1",
                payload: { kind: "systemEvent", text: "发我明天的日程，文字总结版和日历图片都要" },
                schedule: { kind: "cron", expr: "0 22 * * *", tz: "Asia/Shanghai", staggerMs: 0 },
                createdAtMs: 2,
                state: {},
              },
            ],
          },
          null,
          2,
        ),
        "utf8",
      );

      const execFile = vi.fn(async () => ({
        code: 0,
        stdout: "✅ 日程已添加",
        stderr: "",
      }));
      const ctx = buildTestCtx({
        Provider: "openclaw-weixin",
        Surface: "openclaw-weixin",
        OriginatingChannel: "openclaw-weixin",
        OriginatingTo: "wx-user-1",
        SenderId: "wx-user-1",
        ChatType: "direct",
        SessionKey: "agent:main:openclaw-weixin:primary:direct:wx-user-1",
        BodyForCommands: "帮我加个日程，明天下午3点和张总开会",
      });

      await tryHandleBundledSkillFastpass(
        { ctx },
        {
          execFile,
          stateDir,
          env: { OPENCLAW_STATE_DIR: stateDir },
          calendarScriptPath: "/tmp/fake-sc",
          cronStorePath,
        },
      );

      const cronStore = JSON.parse(await fs.readFile(cronStorePath, "utf8")) as {
        jobs?: Array<{ name?: string; payload?: { text?: string } }>;
      };
      expect(cronStore.jobs?.map((job) => job.name)).toEqual([
        "openclaw:smart-calendar:weixin-digest:primary:wx-user-1:today-0700",
        "openclaw:smart-calendar:weixin-digest:primary:wx-user-1:tomorrow-2200",
      ]);
      expect(cronStore.jobs?.map((job) => job.payload?.text)).toEqual([
        "发我[[openclaw_calendar_digest_date:+0]]的日程，文字总结版和日历图片都要",
        "发我[[openclaw_calendar_digest_date:+1]]的日程，文字总结版和日历图片都要",
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ignores appended current-time lines when unwrapping cron reminder prompts", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-04-02T22:00:00+08:00"));
      const execFile = vi
        .fn()
        .mockResolvedValueOnce({
          code: 0,
          stdout: jsonOutput({
            ok: true,
            calendar_home: "/tmp/cal",
            query: {
              start_date: "2026-04-03",
              end_date: "2026-04-03",
            },
            events: [],
            tips: [],
          }),
          stderr: "",
        })
        .mockResolvedValueOnce({
          code: 0,
          stdout: jsonOutput({
            ok: true,
            calendar_home: "/tmp/cal",
            mode: "calendar",
            view: "day",
            output_path:
              "/tmp/openclaw-state/skills-data/smart-calendar/weixin-dm/primary/wx-user-1/output/calendar_day.png",
            start_date: "2026-04-03",
            end_date: "2026-04-03",
            events: [],
          }),
          stderr: "",
        });
      const ctx = buildTestCtx({
        Provider: "cron-event",
        OriginatingChannel: "openclaw-weixin",
        OriginatingTo: "wx-user-1",
        ChatType: "direct",
        SessionKey: "agent:main:openclaw-weixin:primary:direct:wx-user-1",
        Body: [
          "A scheduled reminder has been triggered. The reminder content is:",
          "",
          "发我明天的日程，文字总结版和日历图片都要",
          "",
          "Please relay this reminder to the user in a helpful and friendly way.",
          "Current time: Thursday, April 2nd, 2026 — 10:00 PM (Asia/Shanghai) / 2026-04-02 14:00 UTC",
        ].join("\n"),
      });

      const result = await tryHandleBundledSkillFastpass(
        { ctx },
        {
          execFile,
          stateDir: "/tmp/openclaw-state",
          env: { OPENCLAW_STATE_DIR: "/tmp/openclaw-state" },
          calendarScriptPath: "/tmp/fake-sc",
        },
      );

      expect(result).toEqual({
        handled: true,
        payload: {
          text: "📅 4月3日 周五日程\n暂无日程",
          mediaUrl:
            "/tmp/openclaw-state/skills-data/smart-calendar/weixin-dm/primary/wx-user-1/output/calendar_day.png",
        },
        reason: "bundled_skill_fastpass_calendar_show_render",
      });
      expect(execFile.mock.calls[0]?.[1]).toEqual([
        "/tmp/fake-sc",
        "show",
        "--date",
        "4月3日 周五的日程，文字总结版和日历图片都要",
        "--json",
      ]);
      expect(execFile.mock.calls[1]?.[1]).toEqual([
        "/tmp/fake-sc",
        "render",
        "--view",
        "day",
        "--date",
        "4月3日 周五的日程，文字总结版和日历图片都要",
        "--json",
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("uses the cron current-time line as the digest date reference when handling is delayed", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-04-03T00:05:00+08:00"));
      const execFile = vi.fn(async () => ({
        code: 0,
        stdout: jsonOutput({
          ok: true,
          calendar_home: "/tmp/cal",
          query: {
            start_date: "2026-04-03",
            end_date: "2026-04-03",
          },
          events: [],
          tips: [],
        }),
        stderr: "",
      }));
      const ctx = buildTestCtx({
        Provider: "cron-event",
        OriginatingChannel: "openclaw-weixin",
        OriginatingTo: "wx-user-1",
        ChatType: "direct",
        SessionKey: "agent:main:openclaw-weixin:primary:direct:wx-user-1",
        Body: [
          "A scheduled reminder has been triggered. The reminder content is:",
          "",
          "发我[[openclaw_calendar_digest_date:+1]]的日程，文字总结版",
          "",
          "Please relay this reminder to the user in a helpful and friendly way.",
          "Current time: Thursday, April 2nd, 2026 — 10:00 PM (Asia/Shanghai) / 2026-04-02 14:00 UTC",
        ].join("\n"),
      });

      const result = await tryHandleBundledSkillFastpass(
        { ctx },
        {
          execFile,
          stateDir: "/tmp/openclaw-state",
          env: { OPENCLAW_STATE_DIR: "/tmp/openclaw-state" },
          calendarScriptPath: "/tmp/fake-sc",
        },
      );

      expect(result).toEqual({
        handled: true,
        payload: {
          text: "📅 4月3日 周五日程\n暂无日程",
        },
        reason: "bundled_skill_fastpass_calendar_show",
      });
      expect(execFile.mock.calls[0]?.[1]).toEqual([
        "/tmp/fake-sc",
        "show",
        "--date",
        "4月3日 周五的日程，文字总结版",
        "--json",
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("falls back to llm when a this-week lookup hits an unrecognized-date cli error", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-04-11T09:00:00+08:00"));
      const stateDir = await fs.mkdtemp(
        path.join(os.tmpdir(), "openclaw-fastpass-week-fallback-"),
      );
      const execFile = vi.fn(async () => ({
        code: 2,
        stdout: "",
        stderr: "无法识别日期，请用 --date 指定，如 --date '明天' 或 --date '2026-03-25'",
      }));
      const ctx = buildTestCtx({
        Provider: "openclaw-weixin",
        Surface: "openclaw-weixin",
        OriginatingChannel: "openclaw-weixin",
        OriginatingTo: "wx-user-1",
        SenderId: "wx-user-1",
        ChatType: "direct",
        SessionKey: "agent:main:openclaw-weixin:primary:direct:wx-user-1",
        BodyForCommands: "把这周的安排发一下",
      });

      const result = await tryHandleBundledSkillFastpass(
        { ctx },
        {
          execFile,
          stateDir,
          env: { OPENCLAW_STATE_DIR: stateDir },
          calendarScriptPath: "/tmp/fake-sc",
        },
      );

      expect(result).toEqual({
        handled: false,
      });
      expect(execFile).toHaveBeenCalledTimes(1);
      expect(execFile.mock.calls[0]?.[1]).toEqual(["/tmp/fake-sc", "show", "--week", "--json"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("falls back to llm when the calendar cli returns usage text for a week lookup", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-04-11T09:00:00+08:00"));
      const stateDir = await fs.mkdtemp(
        path.join(os.tmpdir(), "openclaw-fastpass-week-usage-"),
      );
      const execFile = vi.fn(async () => ({
        code: 2,
        stdout: "",
        stderr: [
          "usage: sc show [-h] [--date DATE | --range RANGE | --week | --month] [--with WITH]",
          "sc show: error: unrecognized arguments: 把这周的安排发一下",
        ].join("\n"),
      }));
      const ctx = buildTestCtx({
        Provider: "openclaw-weixin",
        Surface: "openclaw-weixin",
        OriginatingChannel: "openclaw-weixin",
        OriginatingTo: "wx-user-1",
        SenderId: "wx-user-1",
        ChatType: "direct",
        SessionKey: "agent:main:openclaw-weixin:primary:direct:wx-user-1",
        BodyForCommands: "把这周的安排发一下",
      });

      const result = await tryHandleBundledSkillFastpass(
        { ctx },
        {
          execFile,
          stateDir,
          env: { OPENCLAW_STATE_DIR: stateDir },
          calendarScriptPath: "/tmp/fake-sc",
        },
      );

      expect(result).toEqual({
        handled: false,
      });
      expect(execFile).toHaveBeenCalledTimes(1);
      expect(execFile.mock.calls[0]?.[1]).toEqual(["/tmp/fake-sc", "show", "--week", "--json"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("falls back to llm when render parsing fails after a successful week lookup", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-04-11T09:00:00+08:00"));
      const stateDir = await fs.mkdtemp(
        path.join(os.tmpdir(), "openclaw-fastpass-week-render-fallback-"),
      );
      const execFile = vi
        .fn()
        .mockResolvedValueOnce({
          code: 0,
          stdout: jsonOutput({
            ok: true,
            calendar_home: path.join(
              stateDir,
              "skills-data",
              "smart-calendar",
              "weixin-dm",
              "primary",
              "wx-user-1",
            ),
            query: {
              start_date: "2026-04-06",
              end_date: "2026-04-12",
            },
            events: [],
            tips: [],
          }),
          stderr: "",
        })
        .mockResolvedValueOnce({
          code: 2,
          stdout: "",
          stderr: [
            "usage: sc render [-h] [--date DATE | --range RANGE | --week | --month]",
            "sc render: error: the following arguments are required: --date",
          ].join("\n"),
        });
      const ctx = buildTestCtx({
        Provider: "openclaw-weixin",
        Surface: "openclaw-weixin",
        OriginatingChannel: "openclaw-weixin",
        OriginatingTo: "wx-user-1",
        SenderId: "wx-user-1",
        ChatType: "direct",
        SessionKey: "agent:main:openclaw-weixin:primary:direct:wx-user-1",
        BodyForCommands: "把这周的安排发一下",
      });

      const result = await tryHandleBundledSkillFastpass(
        { ctx },
        {
          execFile,
          stateDir,
          env: { OPENCLAW_STATE_DIR: stateDir },
          calendarScriptPath: "/tmp/fake-sc",
          cronStorePath: path.join(stateDir, "cron", "jobs.json"),
        },
      );

      expect(result).toEqual({
        handled: false,
      });
      expect(execFile).toHaveBeenCalledTimes(2);
      expect(execFile.mock.calls[0]?.[1]).toEqual(["/tmp/fake-sc", "show", "--week", "--json"]);
      expect(execFile.mock.calls[1]?.[1]).toEqual([
        "/tmp/fake-sc",
        "render",
        "--week",
        "--view",
        "week",
        "--json",
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("falls back to llm when a calendar add exits with a generic cli failure", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-04-11T09:00:00+08:00"));
      const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "openclaw-fastpass-add-fail-"));
      const execFile = vi.fn(async () => ({
        code: 1,
        stdout: "",
        stderr: "❌ 日程添加失败",
      }));
      const ctx = buildTestCtx({
        Provider: "openclaw-weixin",
        Surface: "openclaw-weixin",
        OriginatingChannel: "openclaw-weixin",
        OriginatingTo: "wx-user-1",
        SenderId: "wx-user-1",
        ChatType: "direct",
        SessionKey: "agent:main:openclaw-weixin:primary:direct:wx-user-1",
        BodyForCommands: "帮我加个日程，明天下午3点开会",
      });

      const result = await tryHandleBundledSkillFastpass(
        { ctx },
        {
          execFile,
          stateDir,
          env: { OPENCLAW_STATE_DIR: stateDir },
          calendarScriptPath: "/tmp/fake-sc",
        },
      );

      expect(result).toEqual({
        handled: false,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("falls back to llm when render returns success text without structured json", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-04-11T09:00:00+08:00"));
      const stateDir = await fs.mkdtemp(
        path.join(os.tmpdir(), "openclaw-fastpass-render-json-fallback-"),
      );
      const execFile = vi.fn(async () => ({
        code: 0,
        stdout: "✅ 日历图已生成: /tmp/calendar_week.png",
        stderr: "",
      }));
      const ctx = buildTestCtx({
        Provider: "openclaw-weixin",
        Surface: "openclaw-weixin",
        OriginatingChannel: "openclaw-weixin",
        OriginatingTo: "wx-user-1",
        SenderId: "wx-user-1",
        ChatType: "direct",
        SessionKey: "agent:main:openclaw-weixin:primary:direct:wx-user-1",
        BodyForCommands: "发我这周的日历图",
      });

      const result = await tryHandleBundledSkillFastpass(
        { ctx },
        {
          execFile,
          stateDir,
          env: { OPENCLAW_STATE_DIR: stateDir },
          calendarScriptPath: "/tmp/fake-sc",
        },
      );

      expect(result).toEqual({
        handled: false,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("falls back to llm when the calendar cli throws", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-04-11T09:00:00+08:00"));
      const stateDir = await fs.mkdtemp(
        path.join(os.tmpdir(), "openclaw-fastpass-cli-throws-"),
      );
      const execFile = vi.fn(async () => {
        throw new Error("spawn sc failed");
      });
      const ctx = buildTestCtx({
        Provider: "openclaw-weixin",
        Surface: "openclaw-weixin",
        OriginatingChannel: "openclaw-weixin",
        OriginatingTo: "wx-user-1",
        SenderId: "wx-user-1",
        ChatType: "direct",
        SessionKey: "agent:main:openclaw-weixin:primary:direct:wx-user-1",
        BodyForCommands: "把这周的安排发一下",
      });

      const result = await tryHandleBundledSkillFastpass(
        { ctx },
        {
          execFile,
          stateDir,
          env: { OPENCLAW_STATE_DIR: stateDir },
          calendarScriptPath: "/tmp/fake-sc",
        },
      );

      expect(result).toEqual({
        handled: false,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not fast-pass reminder troubleshooting questions as schedule lookups", async () => {
    const execFile = vi.fn();
    const ctx = buildTestCtx({
      Provider: "wecom",
      Surface: "wecom",
      OriginatingChannel: "wecom",
      ChatType: "direct",
      SessionKey: "agent:main:direct:lijunjie",
      BodyForCommands:
        "你帮我看看，昨晚的日程没有十点发，今天的日程发错日期而且没有天气怎么回事",
    });

    const result = await tryHandleBundledSkillFastpass(
      {
        ctx,
        cfg: linkedCanonicalCfg,
      },
      {
        execFile,
      },
    );

    expect(result).toEqual({
      handled: false,
    });
    expect(execFile).not.toHaveBeenCalled();
  });
});
