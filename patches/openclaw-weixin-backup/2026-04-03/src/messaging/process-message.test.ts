import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const flushPendingRemindersForRecipientMock = vi.hoisted(() => vi.fn());
const handleSlashCommandMock = vi.hoisted(() => vi.fn());

vi.mock("./pending-reminders.js", () => ({
  flushPendingRemindersForRecipient: (...args: unknown[]) =>
    flushPendingRemindersForRecipientMock(...args),
}));

vi.mock("./slash-commands.js", () => ({
  handleSlashCommand: (...args: unknown[]) => handleSlashCommandMock(...args),
}));

import { MessageItemType, type WeixinMessage } from "../api/types.js";
import { _resetForTest, getContextToken } from "./inbound.js";
import { processOneMessage } from "./process-message.js";

describe("processOneMessage pending reminder refresh", () => {
  let stateDir = "";

  beforeEach(() => {
    stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "openclaw-weixin-process-message-"));
    process.env.OPENCLAW_STATE_DIR = stateDir;
    _resetForTest();
    flushPendingRemindersForRecipientMock.mockReset();
    handleSlashCommandMock.mockReset();
  });

  afterEach(() => {
    _resetForTest();
    delete process.env.OPENCLAW_STATE_DIR;
    fs.rmSync(stateDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it("persists the inbound context token and flushes pending reminders before a slash command returns early", async () => {
    handleSlashCommandMock.mockResolvedValue({ handled: true });
    flushPendingRemindersForRecipientMock.mockResolvedValue({
      flushed: 1,
      remaining: 0,
    });

    const message: WeixinMessage = {
      from_user_id: "wx-user-1",
      context_token: "ctx-fresh",
      create_time_ms: 1_775_570_400_000,
      item_list: [
        {
          type: MessageItemType.TEXT,
          text_item: {
            text: "/status",
          },
        },
      ],
    };

    await processOneMessage(message, {
      accountId: "acc-1",
      config: {},
      channelRuntime: {} as never,
      baseUrl: "https://example.test",
      cdnBaseUrl: "https://cdn.example.test",
      token: "bot-token",
      log: vi.fn(),
      errLog: vi.fn(),
    });

    expect(getContextToken("acc-1", "wx-user-1")).toBe("ctx-fresh");
    expect(flushPendingRemindersForRecipientMock).toHaveBeenCalledTimes(1);
    expect(flushPendingRemindersForRecipientMock).toHaveBeenCalledWith({
      accountId: "acc-1",
      to: "wx-user-1",
      opts: {
        baseUrl: "https://example.test",
        token: "bot-token",
        contextToken: "ctx-fresh",
      },
      cdnBaseUrl: "https://cdn.example.test",
    });
  });
});
