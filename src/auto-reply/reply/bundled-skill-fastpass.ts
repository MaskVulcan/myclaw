import fs from "node:fs/promises";
import path from "node:path";
import { parseWeixinDirectSessionScope } from "../../agents/weixin-dm-scoped-memory.js";
import { normalizeChatType } from "../../channels/chat-type.js";
import { resolveCalendarScriptPath } from "../../cli/calendar-cli.js";
import { loadConfig, type OpenClawConfig } from "../../config/config.js";
import { resolveStateDir } from "../../config/paths.js";
import { createJob } from "../../cron/service/jobs.js";
import { createCronServiceState } from "../../cron/service/state.js";
import { loadCronStore, resolveCronStorePath, saveCronStore } from "../../cron/store.js";
import type { CronJob, CronJobCreate } from "../../cron/types.js";
import { execFileUtf8 } from "../../daemon/exec-file.js";
import { logVerbose } from "../../globals.js";
import { parseFrontmatterBlock } from "../../markdown/frontmatter.js";
import { DEFAULT_AGENT_ID, parseAgentSessionKey } from "../../routing/session-key.js";
import type { FinalizedMsgContext } from "../templating.js";
import type { ReplyPayload } from "../types.js";

const WEIXIN_PROVIDER_ID = "openclaw-weixin";
const CALENDAR_OWNER_METADATA_BASENAME = ".openclaw-weixin-route.json";
const ANSI_ESCAPE_PREFIX = String.fromCharCode(0x1b);
const ANSI_ESCAPE_RE = new RegExp(`${ANSI_ESCAPE_PREFIX}\\[[0-9;]*[A-Za-z]`, "g");
const WHITESPACE_RE = /\s+/g;
const INTERNAL_CLI_ERROR_RE =
  /Traceback \(most recent call last\):|playwright\._impl\._errors\.|(?:^|\n)\s*File "[^"\n]+", line \d+, in |(?:^|\n)\s*at .+\(.+:\d+:\d+\)|(?:^|\n)node:internal\//im;
const RECOVERABLE_CALENDAR_CLI_FAILURE_PATTERNS = [
  /无法识别日期/i,
  /无法识别范围/i,
  /请用 --date 指定/i,
  /(?:^|\n)usage:\s*sc (?:add|show|render)\b/im,
  /the following arguments are required:/i,
  /unrecognized arguments:/i,
] as const;
const CALENDAR_CLI_FAILURE_LINE_PATTERNS = [
  /(?:^|\n)\s*❌/im,
  /(?:^|\n)\s*error:/im,
  /(?:^|\n)\s*错误[:：]?/im,
  /(?:^|\n)\s*失败[:：]?/im,
  /(?:^|\n)\s*(?:无法(?:识别|处理|解析|生成|查询|添加)|未找到|找不到)/im,
] as const;

const TIME_HINT_RE =
  /(?:今天|明天|后天|大后天|今晚|今早|今上午|今下午|下周|下星期|下一周|下一星期|上周|上星期|上一周|上一星期|这周|本周|本星期|这星期|一周|本月|这个月|下个月|周[一二三四五六日天]|星期[一二三四五六日天]|(?:未来|接下来|之后|后面|后续)[零一二两三四五六七八九十百〇\d]+\s*(?:天|日)|\d{4}[-/年]\d{1,2}(?:[-/月]\d{1,2}[日号]?)?|\d{1,2}月\d{1,2}[号日]?|\d{1,2}:\d{2}|\d{1,2}点半?|\d{1,2}时)/i;
const EVENT_VERB_RE =
  /(?:开会|会议|见面|约会|提醒|review|meeting|call|拜访|汇报|讨论|沟通|对齐|面试|吃饭|聚餐|出差|体检|复诊|出发|提交|付款|交付)/i;
const SCHEDULE_NOUN_RE = /(?:日程|日历|安排|行程|会议|提醒|calendar|schedule|agenda|event|todo)/i;
const ADD_ACTION_RE =
  /(?:添加|新增|加个|加一下|安排一下|安排下|安排个|创建|记下|记个|记一下|帮我记|提醒我|设个提醒|设提醒|排个|排一下|放到日程)/i;
const SHOW_ACTION_RE =
  /(?:查看|看下|看看|查下|查询|列出|显示|发我|告诉我|给我|看一眼|过一下|show|list|view)/i;
const CALENDAR_TROUBLESHOOTING_RE =
  /(?:怎么回事|发错|没发|没有发|没准时|不准时|没收到|没有天气|日期不对|查日志|排查|误识别)/i;
const IMAGE_REQUEST_RE =
  /(?:发图|发图片|发个图|发张图|生成图|生成图片|日历图|日程图|安排图|render|image|png|截图|海报)/i;
const IMAGE_ONLY_RE =
  /(?:只(?:要|发)?(?:图|图片)|仅(?:图|图片)|不要(?:文字|文本)|别发(?:文字|文本)|无需(?:文字|文本))/i;
const TEXT_ONLY_RE =
  /(?:只(?:要|发)?(?:文字|文本)|仅(?:文字|文本)|纯(?:文字|文本)|不要(?:图|图片)|别发(?:图|图片)|无需(?:图|图片))/i;
const TEXT_PREFERENCE_RE =
  /(?:文字版|文本版|文字总结(?:版)?|文本总结(?:版)?|总结版|汇总版|纯文字|纯文本|文字回复|文本回复|发文字|发文本|按文字|按文本|总结一下|汇总一下)/i;
const QUESTION_RE = /[?？]|\b(?:吗|么)\b/;
const RANGE_RE =
  /(\d{1,2}(?:[./月]\d{1,2}[号日]?)?)\s*(?:-|~|～|到|至)\s*(\d{1,2}(?:[./月]\d{1,2}[号日]?)?)/i;
const FUTURE_DAYS_RE =
  /(?:未来|接下来|之后|后面|后续)([零一二两三四五六七八九十百〇\d]+)\s*(?:天|日)/i;
const EXPLICIT_NOTE_RE = /(?:备注|说明|补充|注意)[:：]\s*(.+)$/i;
const ATTACHMENT_CLAUSE_RE = /(?:附件|文件|材料)[:：]?\s*[^，。；;\n]+$/i;
const MEETING_CONTENT_LABEL_RE =
  /(?:会议内容|会议主题|会议议题|议题|主题|topic|agenda)[:：]\s*([^，。；;\n]{1,160})/i;
const MEETING_FILE_LABEL_RE =
  /(?:会议文件|会议资料|资料|附件|文件|材料)[:：]\s*([^，。；;\n]{1,160})/i;
const MEETING_LINK_LABEL_RE = /(?:会议链接|入会链接|加入链接|meeting link)[:：]?\s*/gi;
const LOCATION_LABEL_RE = /(?:地点|位置)[:：]\s*([^，。；;\n]{1,48})/i;
const LOCATION_AT_RE =
  /(?:在|于)\s*([^，。；;\n]{1,48}?)(?=(?:的|和|跟|与|同|开会|见面|约|沟通|讨论|review|meeting|call|提醒|安排|行程|附件|文件|备注|$))/i;
const LOCATION_INLINE_RE =
  /(?:线上|腾讯会议|飞书会议|Zoom|Teams|会议室[^，。；;\n]*|办公室[^，。；;\n]*|医院[^，。；;\n]*|机场[^，。；;\n]*|高铁站[^，。；;\n]*)/i;
const LOCATION_TRAILING_RE =
  /([^，。；;\n]{1,32}?(?:腾讯会议|飞书会议|Zoom|Teams|会议室|办公室|医院|机场|火车站|高铁站|车站|地铁站|码头|酒店|咖啡馆|餐厅))(?:的|(?=[，。；;\s]|$))/i;
const PARTICIPANT_MENTION_RE = /@([^\s@，。；;:]{1,24})/g;
const PARTICIPANT_WITH_RE =
  /(?:和|跟|与|约|叫上|叫|邀|请)\s*([^，。；;\n]{1,32}?)(?=(?:一起|开会|见面|约|沟通|讨论|review|meeting|call|吃饭|聚餐|拜访|汇报|对齐|聊|碰|面试|提醒|安排|日程|行程|在|于|$))/gi;
const PERSON_SPLIT_RE = /[、,，/]|和|及|与|跟/;
const ADD_PREFIX_RE =
  /^(?:请|帮我|麻烦|辛苦|给我|替我|直接)?\s*(?:添加|新增|加个|加一下|安排|创建|记下|记个|记一下|帮我记|提醒我|设个提醒|设提醒|排个|排一下|放到日程)(?:一个|个|条)?(?:日程|提醒|行程|安排|会议|会|事件)?(?:吧|下)?[:：,，\s]*/i;
const SHOW_PREFIX_RE =
  /^(?:请|帮我|麻烦|给我|替我|直接)?\s*(?:查看|看下|看看|查下|查询|列出|显示|发我|告诉我|给我|看一眼|过一下)(?:一下)?(?:日程|日历|安排|行程|会议|提醒)?(?:吧|下)?[:：,，\s]*/i;
const RENDER_PREFIX_RE =
  /^(?:请|帮我|麻烦|给我|替我|直接)?\s*(?:发图|发图片|发个图|发张图|生成图|生成图片|日历图|日程图|安排图|render|image)(?:给我)?(?:吧|下)?[:：,，\s]*/i;
const GENERIC_PERSON_RE =
  /^(?:我|我们|自己|一下|一个|大家|同学们|朋友们|同事们|客户们|老师们|家里|公司)$/i;
const NON_PERSON_PARTICIPANT_RE =
  /(?:日历|图片|图|文字|文本|总结|汇总|总结版|汇总版|安排|日程|行程|会议|提醒|未来|今天|明天|后天|行李(?:箱)?|箱子|背包|书包|电脑包|公文包|文件|资料|材料|附件|合同|简历|方案|清单|证件|身份证|护照|港澳通行证|通行证|车票|机票|门票|钥匙|药|充电器|电源|衣服|外套|雨伞|钱包|银行卡)/i;
const CALENDAR_EVENT_ID_LINE_RE = /^\s*(?:🔖\s*)?ID[:：]\s*evt_[A-Za-z0-9_-]+\s*(?:\n|$)/gim;
const URL_RE = /\bhttps?:\/\/[^\s，。；;]+/gi;
const FILE_NAME_RE =
  /[A-Za-z0-9_\u4e00-\u9fa5\-./]+?\.(?:pdf|docx?|xlsx|pptx|csv|txt|md|jpg|jpeg|png|zip|rar)/gi;
const CRON_REMINDER_WRAPPER_RE =
  /^A scheduled reminder has been triggered\. The reminder content is:\s*([\s\S]*?)\s*(?:Please relay this reminder to the user in a helpful and friendly way\.|Handle this reminder internally\. Do not relay it to the user unless explicitly requested\.)\s*$/i;
const CRON_REMINDER_PREFIX_RE =
  /A scheduled reminder has been triggered\. The reminder content is:\s*/i;
const CRON_REMINDER_SUFFIXES = [
  "Please relay this reminder to the user in a helpful and friendly way.",
  "Handle this reminder internally. Do not relay it to the user unless explicitly requested.",
] as const;
const CURRENT_TIME_LINE_RE = /\n?Current time:[^\n]*(?:\n|$)/gi;
const CURRENT_TIME_UTC_CAPTURE_RE =
  /Current time:[^\n]*\/\s*(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}) UTC/i;
const REMINDER_JOB_NAME_PREFIX = "openclaw:smart-calendar:weixin-digest";
const REMINDER_DESCRIPTION = "Auto-generated Weixin smart-calendar daily digest";
const EVENT_REMINDER_JOB_NAME_PREFIX = "openclaw:smart-calendar:weixin-event-reminder";
const EVENT_REMINDER_DESCRIPTION = "Auto-generated Weixin smart-calendar event reminder";
const REMINDER_TIMEZONE = "Asia/Shanghai";
const EVENT_REMINDER_LEAD_MS = 60 * 60_000;
const REMINDER_DATE_TOKEN_RE = /\[\[openclaw_calendar_digest_date:([+-]?\d+)]]/g;
const LOCATION_PROFILE_DIRNAME = "location-profiles";
const EXPLICIT_LOCATION_RANGE_RE =
  /(?:未来|接下来|之后|后面|后续)([零一二两三四五六七八九十百〇\d]+)\s*(?:天|日)[^，。；;\n]{0,20}?(?:在|去|到|前往|飞往|住在|待在|换到|换去)\s*([^\s，。；;！!？?\n]{2,24})/i;
const EXPLICIT_LOCATION_CURRENT_RE =
  /(?:我(?:现在|目前)(?:人在|在)|我人(?:在)?|我已经到(?:了)?|我到(?:了)?|位置(?:改成|更新为|换到)|当前城市(?:改成|更新为|是)|换城市了(?:现在)?(?:在|到)?)\s*([^\s，。；;！!？?\n]{2,24})/i;
const CITY_SUFFIX_RE = /([A-Za-z\u4e00-\u9fa5·\s-]{2,24}?(?:市|州|县|区|旗))/;
const ENGLISH_LOCATION_RE = /^[A-Za-z][A-Za-z\s-]{2,40}$/;
const SIMPLE_CHINESE_LOCATION_RE = /^[\u4e00-\u9fa5]{2,12}$/;
const NON_CITY_LOCATION_TERM_RE =
  /(?:会议|会议室|办公室|机场|火车站|高铁站|车站|地铁站|酒店|宾馆|医院|咖啡馆|餐厅|公司|家里|腾讯会议|飞书会议|zoom|teams|线上|线下|虹桥|浦东|国贸|腾讯|飞书)/i;
const TRAVEL_CITY_HINT_RE =
  /(?:去|到|前往|飞往|落地|抵达|住在|待在|回到|返回|入住)\s*([A-Za-z\u4e00-\u9fa5·\s-]{2,24})/i;
const TRAVEL_EVENT_RE =
  /(?:出差|旅行|旅游|航班|高铁|火车|飞机|飞往|前往|返程|回程|落地|抵达|启程|出发|酒店|入住)/i;
const WEATHER_LOOKUP_TIMEOUT_MS = 7000;
const DATE_YEAR_RE = /(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})[日号]?/;
const DATE_MONTH_DAY_RE = /(\d{1,2})[./月](\d{1,2})[日号]?/;
const DATE_WEEKDAY_RE = /(?:(这|本|下|上)?(?:周|星期))([一二三四五六日天])(?![历程])/i;
const TIME_RANGE_VALUE_RE = /(\d{1,2}:\d{2})\s*[-–~到]\s*(\d{1,2}:\d{2})/i;
const TIME_COLON_RE =
  /(?:(凌晨|早上|上午|中午|下午|傍晚|晚上|今晚|明晚|今早|明早|今上午|明上午|今下午|明下午)\s*)?(\d{1,2})[:：](\d{2})/i;
const TIME_TEXT_RE =
  /(?:(凌晨|早上|上午|中午|下午|傍晚|晚上|今晚|明晚|今早|明早|今上午|明上午|今下午|明下午)\s*)?([零〇一二两三四五六七八九十百\d]{1,4})\s*(?:点|时)(半|一刻|三刻|[零〇一二两三四五六七八九十百\d]{1,4}(?:分)?)?/i;
const CURRENT_WEEK_REQUEST_RE = /(?:本周|这周|本星期|这星期|周历)/i;
const NEXT_WEEK_REQUEST_RE =
  /(?:下周(?![一二三四五六日天])|下星期(?![一二三四五六日天])|下一周|下一星期)/i;
const PREVIOUS_WEEK_REQUEST_RE =
  /(?:上周(?![一二三四五六日天])|上星期(?![一二三四五六日天])|上一周|上一星期)/i;
const FUTURE_ONE_WEEK_RE = /(?:未来|接下来|之后|后面|后续)(?:的)?一(?:周|星期)/i;
const TITLE_STRIP_PATTERNS = [
  /\d{4}[-/年]\d{1,2}(?:[-/月]\d{1,2}[日号]?)?/g,
  /\d{1,2}月\d{1,2}[号日]?/g,
  /(?:今天|明天|后天|大后天|今晚|今早|今上午|今下午|下周|下星期|下一周|下一星期|上周|上星期|上一周|上一星期|这周|本周|一周|本月|这个月|下个月|周[一二三四五六日天]|星期[一二三四五六日天])/g,
  /(?:上午|下午|晚上|中午|早上|早晨|凌晨|傍晚)/g,
  /\d{1,2}:\d{2}(?:\s*[-–~到]\s*\d{1,2}:\d{2})?/g,
  /\d{1,2}点半?/g,
  /\d{1,2}时/g,
  /(?:凌晨|早上|上午|中午|下午|傍晚|晚上|今晚|明晚|今早|明早|今上午|明上午|今下午|明下午)?[零〇一二两三四五六七八九十百\d]+点(?:半|一刻|三刻|[零〇一二两三四五六七八九十百\d]+分?)?/g,
];
const WEEKDAY_ZH = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"] as const;
const SPECIAL_CITY_NAMES = [
  "北京",
  "上海",
  "天津",
  "重庆",
  "香港",
  "澳门",
  "深圳",
  "广州",
  "杭州",
  "南京",
  "苏州",
  "成都",
  "武汉",
  "西安",
  "长沙",
  "青岛",
  "厦门",
  "三亚",
  "昆明",
  "拉萨",
  "乌鲁木齐",
  "呼和浩特",
  "贵阳",
  "南宁",
  "福州",
  "郑州",
  "合肥",
  "宁波",
  "无锡",
  "常州",
  "济南",
  "大连",
  "沈阳",
  "哈尔滨",
  "长春",
  "海口",
  "珠海",
  "东莞",
  "佛山",
  "嘉兴",
  "绍兴",
  "温州",
  "金华",
  "南昌",
  "石家庄",
  "太原",
  "兰州",
  "银川",
  "西宁",
  "泉州",
  "烟台",
  "洛阳",
  "惠州",
  "中山",
  "台北",
  "高雄",
] as const;
const SPECIAL_CITY_NAME_RE = new RegExp(
  SPECIAL_CITY_NAMES.toSorted((left, right) => right.length - left.length).join("|"),
  "i",
);

type CalendarFastpassIntent = "add" | "show" | "render";
type LookupResponseMode = "text" | "image" | "both";
type CalendarLookupWindow =
  | { kind: "range"; range: string; days?: number }
  | { kind: "month" }
  | { kind: "week" }
  | { kind: "date"; dateText: string }
  | { kind: "default" };

type CalendarCliDeps = {
  execFile?: typeof execFileUtf8;
  env?: NodeJS.ProcessEnv;
  stateDir?: string;
  calendarScriptPath?: string;
  cronStorePath?: string;
  nowMs?: () => number;
  dispatchGateway?: <T>(method: string, params: Record<string, unknown>) => Promise<T>;
  weatherLookup?: (params: {
    location: string;
    targetDate: string;
    nowMs: number;
  }) => Promise<string | undefined>;
};

export type BundledSkillFastpassResult = {
  handled: boolean;
  payload?: ReplyPayload;
  reason?: string;
};

type SmartCalendarEventPayload = {
  id?: string;
  date: string;
  time: string;
  title: string;
  category?: string;
  participants: string[];
  location: string;
  notes: string;
  priority?: string;
  icon?: string;
};

type SmartCalendarShowPayload = {
  query: {
    startDate: string;
    endDate: string;
  };
  events: SmartCalendarEventPayload[];
};

type SmartCalendarRenderPayload = {
  outputPath?: string;
  view?: "month" | "week" | "day";
  startDate: string;
  endDate: string;
  events: SmartCalendarEventPayload[];
};

type LocationProfileOverride = {
  startDate: string;
  endDate: string;
  location: string;
  source: "explicit";
  updatedAt: number;
};

type LocationProfile = {
  defaultLocation?: string;
  overrides: LocationProfileOverride[];
  updatedAt?: number;
};

type CalendarAddCommandSpec = {
  args: string[];
  preview: {
    date?: string;
    time?: string;
    title?: string;
  };
};

type ParsedLocationUpdate =
  | {
      kind: "default";
      location: string;
    }
  | {
      kind: "range";
      location: string;
      startDate: string;
      endDate: string;
    };

type ResolvedCalendarRouting = {
  calendarHome: string;
  reminderScopeKey: string;
  reminderSessionKey: string;
  profileKey: string;
};

type ManagedReminderSyncPlan = {
  jobs: CronJobCreate[];
  managedNamePrefixes: string[];
};

type SmartCalendarReminderEvent = SmartCalendarEventPayload & {
  id: string;
};

let gatewayInternalDispatchRuntimePromise: Promise<
  typeof import("../../gateway/server-plugins.js")
> | null = null;

function loadGatewayInternalDispatchRuntime() {
  gatewayInternalDispatchRuntimePromise ??= import("../../gateway/server-plugins.js");
  return gatewayInternalDispatchRuntimePromise;
}

function collapseWhitespace(value: string | undefined): string {
  return (value ?? "").replace(/\r\n/g, "\n").replace(WHITESPACE_RE, " ").trim();
}

function sanitizeCliText(value: string | undefined): string {
  return (value ?? "").replace(/\r\n/g, "\n").replace(ANSI_ESCAPE_RE, "").trim();
}

function stripCalendarEventIdLines(value: string): string {
  return value
    .replace(CALENDAR_EVENT_ID_LINE_RE, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function extractUserVisibleCliText(value: string | undefined): string {
  const text = sanitizeCliText(value);
  if (!text) {
    return "";
  }
  const match = text.match(/(?:^|\n)(?:🎨|✅|📅|⚠️|❌)/m);
  if (!match || typeof match.index !== "number") {
    return text;
  }
  const startsWithNewline = match[0].startsWith("\n");
  const startIndex = match.index + (startsWithNewline ? 1 : 0);
  return stripCalendarEventIdLines(text.slice(startIndex).trim());
}

function looksLikeInternalCliError(value: string | undefined): boolean {
  const text = sanitizeCliText(value);
  return Boolean(text) && INTERNAL_CLI_ERROR_RE.test(text);
}

function extractSafeFailureCliText(value: string | undefined): string {
  const text = extractUserVisibleCliText(value);
  if (!text) {
    return "";
  }
  if (looksLikeInternalCliError(text) || looksLikeInternalCliError(value)) {
    return "";
  }
  return text;
}

function looksLikeRecoverableCalendarCliFailure(
  stdout: string | undefined,
  stderr: string | undefined,
): boolean {
  const candidates = [
    sanitizeCliText(stdout),
    sanitizeCliText(stderr),
    extractUserVisibleCliText(stdout),
    extractUserVisibleCliText(stderr),
  ].filter((value): value is string => Boolean(value));

  return candidates.some((value) => {
    if (looksLikeInternalCliError(value)) {
      return false;
    }
    return RECOVERABLE_CALENDAR_CLI_FAILURE_PATTERNS.some((pattern) => pattern.test(value));
  });
}

function looksLikeCalendarCliFailureSignal(
  stdout: string | undefined,
  stderr: string | undefined,
): boolean {
  const candidates = [
    sanitizeCliText(stdout),
    sanitizeCliText(stderr),
    extractUserVisibleCliText(stdout),
    extractUserVisibleCliText(stderr),
  ].filter((value): value is string => Boolean(value));

  return candidates.some((value) => {
    if (looksLikeInternalCliError(value)) {
      return true;
    }
    return (
      RECOVERABLE_CALENDAR_CLI_FAILURE_PATTERNS.some((pattern) => pattern.test(value)) ||
      CALENDAR_CLI_FAILURE_LINE_PATTERNS.some((pattern) => pattern.test(value))
    );
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function parseJsonFromCommandOutput(output: string): unknown | null {
  const trimmed = sanitizeCliText(output);
  if (!trimmed) {
    return null;
  }
  for (let index = trimmed.length - 1; index >= 0; index -= 1) {
    const char = trimmed[index];
    if (char !== "{" && char !== "[") {
      continue;
    }
    try {
      return JSON.parse(trimmed.slice(index)) as unknown;
    } catch {
      // keep scanning for the trailing JSON payload
    }
  }
  return null;
}

function normalizeSmartCalendarEvent(value: unknown): SmartCalendarEventPayload | null {
  if (!isRecord(value)) {
    return null;
  }
  const id = typeof value.id === "string" ? value.id.trim() : "";
  const date = typeof value.date === "string" ? value.date.trim() : "";
  const time = typeof value.time === "string" ? value.time.trim() : "";
  const title = typeof value.title === "string" ? value.title.trim() : "";
  if (!date || !title) {
    return null;
  }
  return {
    id: id || undefined,
    date,
    time,
    title,
    category: typeof value.category === "string" ? value.category.trim() : undefined,
    participants: Array.isArray(value.participants)
      ? value.participants
          .filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
          .map((entry) => entry.trim())
      : [],
    location: typeof value.location === "string" ? value.location.trim() : "",
    notes: typeof value.notes === "string" ? value.notes.trim() : "",
    priority: typeof value.priority === "string" ? value.priority.trim() : undefined,
    icon: typeof value.icon === "string" ? value.icon.trim() : undefined,
  };
}

function parseSmartCalendarShowPayload(output: string): SmartCalendarShowPayload | null {
  const parsed = parseJsonFromCommandOutput(output);
  if (!isRecord(parsed) || parsed.ok !== true || !isRecord(parsed.query)) {
    return null;
  }
  const startDate =
    typeof parsed.query.start_date === "string" ? parsed.query.start_date.trim() : "";
  const endDate = typeof parsed.query.end_date === "string" ? parsed.query.end_date.trim() : "";
  if (!startDate || !endDate) {
    return null;
  }
  const events = Array.isArray(parsed.events)
    ? parsed.events
        .map((event) => normalizeSmartCalendarEvent(event))
        .filter((event): event is SmartCalendarEventPayload => Boolean(event))
    : [];
  return {
    query: {
      startDate,
      endDate,
    },
    events,
  };
}

function parseSmartCalendarRenderPayload(output: string): SmartCalendarRenderPayload | null {
  const parsed = parseJsonFromCommandOutput(output);
  if (!isRecord(parsed) || parsed.ok !== true) {
    return null;
  }
  const startDate = typeof parsed.start_date === "string" ? parsed.start_date.trim() : "";
  const endDate = typeof parsed.end_date === "string" ? parsed.end_date.trim() : "";
  if (!startDate || !endDate) {
    return null;
  }
  const outputPath =
    typeof parsed.output_path === "string" && parsed.output_path.trim()
      ? parsed.output_path.trim()
      : undefined;
  const view =
    parsed.view === "month" || parsed.view === "week" || parsed.view === "day"
      ? parsed.view
      : undefined;
  const events = Array.isArray(parsed.events)
    ? parsed.events
        .map((event) => normalizeSmartCalendarEvent(event))
        .filter((event): event is SmartCalendarEventPayload => Boolean(event))
    : [];
  return {
    outputPath,
    view,
    startDate,
    endDate,
    events,
  };
}

function parseIsoDate(value: string): Date | null {
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) {
    return null;
  }
  const year = Number.parseInt(match[1] ?? "", 10);
  const month = Number.parseInt(match[2] ?? "", 10);
  const day = Number.parseInt(match[3] ?? "", 10);
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
    return null;
  }
  const candidate = new Date(year, month - 1, day, 12, 0, 0, 0);
  if (
    candidate.getFullYear() !== year ||
    candidate.getMonth() !== month - 1 ||
    candidate.getDate() !== day
  ) {
    return null;
  }
  return candidate;
}

function formatCalendarDateLabel(value: string): string {
  const parsed = parseIsoDate(value);
  if (!parsed) {
    return value;
  }
  return `${parsed.getMonth() + 1}月${parsed.getDate()}日 ${WEEKDAY_ZH[parsed.getDay() === 0 ? 6 : parsed.getDay() - 1]}`;
}

function resolveEventSortMinute(time: string): number {
  const normalized = time.trim();
  if (!normalized) {
    return Number.MAX_SAFE_INTEGER;
  }
  if (/^(?:全天|all[- ]day)$/i.test(normalized)) {
    return -1;
  }
  const match = normalized.match(/(\d{1,2}):(\d{2})/);
  if (!match) {
    return Number.MAX_SAFE_INTEGER;
  }
  const hour = Number.parseInt(match[1] ?? "", 10);
  const minute = Number.parseInt(match[2] ?? "", 10);
  if (
    !Number.isInteger(hour) ||
    !Number.isInteger(minute) ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59
  ) {
    return Number.MAX_SAFE_INTEGER;
  }
  return hour * 60 + minute;
}

function formatCalendarNotes(value: string): string {
  const cleaned = sanitizeCliText(value)
    .replace(/\n\s*[-•]\s*/g, "；")
    .replace(/\n+/g, "；")
    .replace(/\s+/g, " ")
    .replace(/；{2,}/g, "；")
    .replace(/^；|；$/g, "")
    .trim();
  if (cleaned.length <= 120) {
    return cleaned;
  }
  return `${cleaned.slice(0, 117)}...`;
}

function buildCalendarSummaryHeader(startDate: string, endDate: string): string {
  if (startDate === endDate) {
    return `📅 ${formatCalendarDateLabel(startDate)}日程`;
  }
  return `📅 ${formatCalendarDateLabel(startDate)} 至 ${formatCalendarDateLabel(endDate)}日程`;
}

function buildCalendarTextSummary(params: {
  events: SmartCalendarEventPayload[];
  startDate: string;
  endDate: string;
}): string {
  const header = buildCalendarSummaryHeader(params.startDate, params.endDate);
  if (params.events.length === 0) {
    return `${header}\n${params.startDate === params.endDate ? "暂无日程" : "这段时间暂无日程"}`;
  }

  const events = [...params.events].toSorted((left, right) => {
    if (left.date !== right.date) {
      return left.date.localeCompare(right.date);
    }
    const timeDiff = resolveEventSortMinute(left.time) - resolveEventSortMinute(right.time);
    if (timeDiff !== 0) {
      return timeDiff;
    }
    return left.title.localeCompare(right.title, "zh-CN");
  });

  const lines = [header];
  const multiDate = params.startDate !== params.endDate;
  let currentDate = "";
  let indexForDate = 0;

  for (const event of events) {
    if (event.date !== currentDate) {
      currentDate = event.date;
      indexForDate = 0;
      if (multiDate) {
        lines.push("", formatCalendarDateLabel(event.date));
      }
    }
    indexForDate += 1;
    const timeText = event.time.trim() || "全天";
    const iconPrefix = event.icon?.trim() ? `${event.icon.trim()} ` : "";
    lines.push(`${indexForDate}. ${timeText} ${iconPrefix}${event.title}`.trim());
    if (event.participants.length > 0) {
      lines.push(`   参与人：${event.participants.join("、")}`);
    }
    if (event.location) {
      lines.push(`   地点：${event.location}`);
    }
    const notes = formatCalendarNotes(event.notes);
    if (notes) {
      lines.push(`   备注：${notes}`);
    }
  }

  return lines.join("\n");
}

function resolveContextProviderId(
  ctx: Pick<FinalizedMsgContext, "OriginatingChannel" | "Surface" | "Provider">,
): string | undefined {
  const candidates = [ctx.OriginatingChannel, ctx.Surface, ctx.Provider] as const;
  for (const candidate of candidates) {
    const normalized = candidate?.trim().toLowerCase();
    if (normalized) {
      return normalized;
    }
  }
  return undefined;
}

function resolveWeixinProviderId(
  ctx: Pick<FinalizedMsgContext, "OriginatingChannel" | "Surface" | "Provider">,
): string | undefined {
  const providerId = resolveContextProviderId(ctx);
  return providerId === WEIXIN_PROVIDER_ID ? providerId : undefined;
}

function isWeixinDirectContext(
  ctx: Pick<FinalizedMsgContext, "ChatType" | "OriginatingChannel" | "Surface" | "Provider">,
): boolean {
  if (resolveWeixinProviderId(ctx) !== WEIXIN_PROVIDER_ID) {
    return false;
  }
  const chatType = normalizeChatType(ctx.ChatType);
  return !chatType || chatType === "direct";
}

function encodePathSegment(value: string | undefined): string {
  const trimmed = value?.trim();
  return encodeURIComponent(trimmed || "unknown");
}

function buildWeixinCalendarHome(
  stateDir: string,
  scope: { accountId: string; peerId: string },
): string {
  return path.join(
    stateDir,
    "skills-data",
    "smart-calendar",
    "weixin-dm",
    encodePathSegment(scope.accountId),
    encodePathSegment(scope.peerId.toLowerCase()),
  );
}

function buildReminderScopeKey(scope: { accountId: string; peerId: string }): string {
  return `${encodePathSegment(scope.accountId)}:${encodePathSegment(scope.peerId.toLowerCase())}`;
}

function resolveWeixinCalendarScope(params: {
  ctx: Pick<
    FinalizedMsgContext,
    | "SessionKey"
    | "AccountId"
    | "OriginatingTo"
    | "SenderId"
    | "From"
    | "ChatType"
    | "OriginatingChannel"
    | "Surface"
    | "Provider"
  >;
}): { accountId: string; peerId: string } | undefined {
  const scoped = parseWeixinDirectSessionScope(params.ctx.SessionKey);
  if (scoped?.peerId) {
    return {
      accountId: scoped.accountId ?? params.ctx.AccountId?.trim() ?? "default",
      peerId: scoped.peerId,
    };
  }

  if (!isWeixinDirectContext(params.ctx)) {
    return undefined;
  }

  const accountId = params.ctx.AccountId?.trim() ?? "default";
  const peerId =
    params.ctx.OriginatingTo?.trim() ?? params.ctx.SenderId?.trim() ?? params.ctx.From?.trim();
  if (!peerId) {
    return undefined;
  }

  return { accountId, peerId };
}

export function resolveWeixinCalendarHome(params: {
  ctx: Pick<
    FinalizedMsgContext,
    | "SessionKey"
    | "AccountId"
    | "OriginatingTo"
    | "SenderId"
    | "From"
    | "ChatType"
    | "OriginatingChannel"
    | "Surface"
    | "Provider"
  >;
  env?: NodeJS.ProcessEnv;
  stateDir?: string;
}): string | undefined {
  const scope = resolveWeixinCalendarScope({ ctx: params.ctx });
  if (!scope) {
    return undefined;
  }

  const stateDir = params.stateDir ?? resolveStateDir(params.env ?? process.env);
  return buildWeixinCalendarHome(stateDir, scope);
}

function normalizeIdentityToken(value: string | undefined): string {
  return (value ?? "").trim().toLowerCase();
}

function findCanonicalIdentityForPeer(params: {
  identityLinks?: Record<string, string[]>;
  channel?: string;
  peerId?: string;
}): string | undefined {
  const identityLinks = params.identityLinks;
  const peerId = params.peerId?.trim();
  if (!identityLinks || !peerId) {
    return undefined;
  }

  const candidates = new Set<string>();
  const rawPeerId = normalizeIdentityToken(peerId);
  if (rawPeerId) {
    candidates.add(rawPeerId);
  }
  const channel = normalizeIdentityToken(params.channel);
  if (channel && rawPeerId) {
    candidates.add(`${channel}:${rawPeerId}`);
  }

  for (const [canonical, ids] of Object.entries(identityLinks)) {
    const canonicalName = canonical.trim();
    if (!canonicalName) {
      continue;
    }
    if (candidates.has(normalizeIdentityToken(canonicalName))) {
      return canonicalName;
    }
    if (!Array.isArray(ids)) {
      continue;
    }
    for (const id of ids) {
      if (candidates.has(normalizeIdentityToken(id))) {
        return canonicalName;
      }
    }
  }

  return undefined;
}

function resolveDirectSessionPeerId(sessionKey: string | undefined): string | undefined {
  const rest = parseAgentSessionKey(sessionKey)?.rest?.trim();
  if (!rest?.startsWith("direct:")) {
    return undefined;
  }
  const peerId = rest.slice("direct:".length).trim();
  return peerId || undefined;
}

function buildCanonicalDirectSessionKey(agentId: string, canonicalId: string): string {
  const normalizedAgentId = agentId.trim() || DEFAULT_AGENT_ID;
  const normalizedCanonicalId = canonicalId.trim().toLowerCase();
  return `agent:${normalizedAgentId}:direct:${normalizedCanonicalId}`;
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await fs.stat(targetPath);
    return true;
  } catch {
    return false;
  }
}

function parseLinkedWeixinPeerId(linkedId: string): string | undefined {
  const trimmed = linkedId.trim();
  if (!trimmed) {
    return undefined;
  }
  const lower = trimmed.toLowerCase();
  if (!lower.startsWith(`${WEIXIN_PROVIDER_ID}:`)) {
    return undefined;
  }
  const peerId = trimmed.slice(trimmed.indexOf(":") + 1).trim();
  return peerId || undefined;
}

async function resolveLinkedWeixinCalendarScope(params: {
  canonicalId: string;
  cfg: OpenClawConfig;
  stateDir: string;
}): Promise<{ accountId: string; peerId: string; calendarHome: string } | undefined> {
  const linkedIds = params.cfg.session?.identityLinks?.[params.canonicalId];
  if (!Array.isArray(linkedIds) || linkedIds.length === 0) {
    return undefined;
  }

  const linkedPeerIds = [
    ...new Set(
      linkedIds
        .map((entry) => parseLinkedWeixinPeerId(entry))
        .filter((entry): entry is string => Boolean(entry)),
    ),
  ];
  if (linkedPeerIds.length === 0) {
    return undefined;
  }

  const baseDir = path.join(params.stateDir, "skills-data", "smart-calendar", "weixin-dm");
  const accountEntries = await fs.readdir(baseDir, { withFileTypes: true }).catch(() => []);
  for (const peerId of linkedPeerIds) {
    for (const entry of accountEntries) {
      if (!entry.isDirectory()) {
        continue;
      }
      const accountId = entry.name.trim();
      if (!accountId) {
        continue;
      }
      const calendarHome = buildWeixinCalendarHome(params.stateDir, { accountId, peerId });
      if (!(await pathExists(calendarHome))) {
        continue;
      }
      return {
        accountId,
        peerId,
        calendarHome,
      };
    }
  }

  return undefined;
}

function resolveCanonicalIdentity(params: {
  ctx: Pick<
    FinalizedMsgContext,
    | "SessionKey"
    | "AccountId"
    | "OriginatingTo"
    | "SenderId"
    | "From"
    | "ChatType"
    | "OriginatingChannel"
    | "Surface"
    | "Provider"
  >;
  cfg: OpenClawConfig;
}): string | undefined {
  const identityLinks = params.cfg.session?.identityLinks;
  const directPeerId = resolveDirectSessionPeerId(params.ctx.SessionKey);
  if (directPeerId) {
    const directCanonicalExact = Object.keys(identityLinks ?? {}).find(
      (canonical) => normalizeIdentityToken(canonical) === normalizeIdentityToken(directPeerId),
    );
    if (directCanonicalExact) {
      return directCanonicalExact;
    }

    const directCanonical = findCanonicalIdentityForPeer({
      identityLinks,
      channel: resolveContextProviderId(params.ctx),
      peerId: directPeerId,
    });
    if (directCanonical) {
      return directCanonical;
    }
  }

  const weixinScope = resolveWeixinCalendarScope({ ctx: params.ctx });
  if (!weixinScope) {
    return undefined;
  }
  return findCanonicalIdentityForPeer({
    identityLinks,
    channel: WEIXIN_PROVIDER_ID,
    peerId: weixinScope.peerId,
  });
}

function resolveLocationProfileKey(params: {
  ctx: Pick<
    FinalizedMsgContext,
    | "SessionKey"
    | "AccountId"
    | "OriginatingTo"
    | "SenderId"
    | "From"
    | "ChatType"
    | "OriginatingChannel"
    | "Surface"
    | "Provider"
  >;
  cfg: OpenClawConfig;
}): string | undefined {
  const canonicalId = resolveCanonicalIdentity(params);
  if (canonicalId) {
    return canonicalId;
  }

  const weixinScope = resolveWeixinCalendarScope({ ctx: params.ctx });
  if (weixinScope) {
    return buildReminderScopeKey(weixinScope);
  }

  return resolveDirectSessionPeerId(params.ctx.SessionKey)?.toLowerCase();
}

async function resolveCalendarRouting(params: {
  ctx: Pick<
    FinalizedMsgContext,
    | "SessionKey"
    | "AccountId"
    | "OriginatingTo"
    | "SenderId"
    | "From"
    | "ChatType"
    | "OriginatingChannel"
    | "Surface"
    | "Provider"
  >;
  cfg: OpenClawConfig;
  env?: NodeJS.ProcessEnv;
  stateDir?: string;
}): Promise<ResolvedCalendarRouting | undefined> {
  const stateDir = params.stateDir ?? resolveStateDir(params.env ?? process.env);
  const parsedSession = parseAgentSessionKey(params.ctx.SessionKey);
  const agentId = parsedSession?.agentId ?? DEFAULT_AGENT_ID;
  const canonicalId = resolveCanonicalIdentity({ ctx: params.ctx, cfg: params.cfg });
  const directPeerId = resolveDirectSessionPeerId(params.ctx.SessionKey);
  const weixinScope = resolveWeixinCalendarScope({ ctx: params.ctx });
  const isCanonicalDirectSession =
    Boolean(canonicalId) &&
    normalizeIdentityToken(directPeerId) === normalizeIdentityToken(canonicalId);

  if (weixinScope && !isCanonicalDirectSession) {
    return {
      calendarHome: buildWeixinCalendarHome(stateDir, weixinScope),
      reminderScopeKey: buildReminderScopeKey(weixinScope),
      reminderSessionKey:
        canonicalId && canonicalId !== weixinScope.peerId
          ? buildCanonicalDirectSessionKey(agentId, canonicalId)
          : params.ctx.SessionKey?.trim(),
      profileKey: canonicalId ?? buildReminderScopeKey(weixinScope),
    };
  }

  if (!canonicalId) {
    if (weixinScope) {
      return {
        calendarHome: buildWeixinCalendarHome(stateDir, weixinScope),
        reminderScopeKey: buildReminderScopeKey(weixinScope),
        reminderSessionKey: params.ctx.SessionKey?.trim(),
        profileKey: buildReminderScopeKey(weixinScope),
      };
    }
    return undefined;
  }

  const linkedWeixinScope = await resolveLinkedWeixinCalendarScope({
    canonicalId,
    cfg: params.cfg,
    stateDir,
  });
  if (!linkedWeixinScope) {
    if (weixinScope) {
      return {
        calendarHome: buildWeixinCalendarHome(stateDir, weixinScope),
        reminderScopeKey: buildReminderScopeKey(weixinScope),
        reminderSessionKey:
          canonicalId && canonicalId !== weixinScope.peerId
            ? buildCanonicalDirectSessionKey(agentId, canonicalId)
            : params.ctx.SessionKey?.trim(),
        profileKey: canonicalId ?? buildReminderScopeKey(weixinScope),
      };
    }
    return undefined;
  }

  return {
    calendarHome: linkedWeixinScope.calendarHome,
    reminderScopeKey: buildReminderScopeKey(linkedWeixinScope),
    reminderSessionKey: buildCanonicalDirectSessionKey(agentId, canonicalId),
    profileKey: canonicalId,
  };
}

function resolveSourceText(
  ctx: Pick<
    FinalizedMsgContext,
    "Provider" | "BodyForCommands" | "CommandBody" | "RawBody" | "Body"
  >,
): string {
  const candidates =
    ctx.Provider === "cron-event"
      ? [ctx.Body, ctx.RawBody, ctx.BodyForCommands, ctx.CommandBody]
      : [ctx.BodyForCommands, ctx.CommandBody, ctx.RawBody, ctx.Body];

  if (ctx.Provider === "cron-event") {
    const wrapped = candidates.find(
      (value) =>
        typeof value === "string" &&
        value.trim().length > 0 &&
        Boolean(unwrapCronReminderText(value)),
    );
    if (typeof wrapped === "string" && wrapped.trim().length > 0) {
      return collapseWhitespace(unwrapCronReminderText(wrapped) ?? wrapped);
    }
  }

  const raw =
    candidates.find((value) => typeof value === "string" && value.trim().length > 0) ?? "";
  const unwrapped = unwrapCronReminderText(raw);
  return collapseWhitespace(unwrapped || raw);
}

function unwrapCronReminderText(raw: string): string | undefined {
  const directMatch = raw.match(CRON_REMINDER_WRAPPER_RE)?.[1]?.trim();
  if (directMatch) {
    return directMatch;
  }

  const prefixMatch = CRON_REMINDER_PREFIX_RE.exec(raw);
  if (!prefixMatch || typeof prefixMatch.index !== "number") {
    return undefined;
  }

  let remainder = raw.slice(prefixMatch.index + prefixMatch[0].length);
  const suffixIndexes = CRON_REMINDER_SUFFIXES.map((suffix) => remainder.indexOf(suffix)).filter(
    (index) => index >= 0,
  );
  if (suffixIndexes.length > 0) {
    remainder = remainder.slice(0, Math.min(...suffixIndexes));
  }

  remainder = remainder.replace(CURRENT_TIME_LINE_RE, "").trim();
  return remainder || undefined;
}

function extractCronReminderReferenceNowMs(raw: string): number | undefined {
  const utcMatch = raw.match(CURRENT_TIME_UTC_CAPTURE_RE);
  if (!utcMatch) {
    return undefined;
  }
  const datePart = utcMatch[1]?.trim();
  const timePart = utcMatch[2]?.trim();
  if (!datePart || !timePart) {
    return undefined;
  }
  const parsed = Date.parse(`${datePart}T${timePart}:00.000Z`);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function resolveCronReminderReferenceNowMs(
  ctx: Pick<FinalizedMsgContext, "Provider" | "BodyForCommands" | "CommandBody" | "RawBody" | "Body">,
): number | undefined {
  if (ctx.Provider !== "cron-event") {
    return undefined;
  }
  const candidates = [ctx.Body, ctx.RawBody, ctx.BodyForCommands, ctx.CommandBody];
  for (const candidate of candidates) {
    if (typeof candidate !== "string" || !candidate.trim()) {
      continue;
    }
    const parsed = extractCronReminderReferenceNowMs(candidate);
    if (parsed !== undefined) {
      return parsed;
    }
  }
  return undefined;
}

function resolveCalendarIntent(text: string): CalendarFastpassIntent | null {
  const normalized = collapseWhitespace(text);
  if (!normalized || normalized.startsWith("/")) {
    return null;
  }
  if (ADD_ACTION_RE.test(normalized)) {
    return "add";
  }
  if (
    TIME_HINT_RE.test(normalized) &&
    EVENT_VERB_RE.test(normalized) &&
    !QUESTION_RE.test(normalized)
  ) {
    return "add";
  }
  const hasScheduleContext = SCHEDULE_NOUN_RE.test(normalized) || TIME_HINT_RE.test(normalized);
  if (
    hasScheduleContext &&
    IMAGE_REQUEST_RE.test(normalized) &&
    resolveLookupResponseMode(normalized) === "image"
  ) {
    return "render";
  }
  if (hasScheduleContext && CALENDAR_TROUBLESHOOTING_RE.test(normalized)) {
    return null;
  }
  if (
    (SHOW_ACTION_RE.test(normalized) && hasScheduleContext) ||
    (SCHEDULE_NOUN_RE.test(normalized) &&
      (TIME_HINT_RE.test(normalized) ||
        QUESTION_RE.test(normalized) ||
        IMAGE_REQUEST_RE.test(normalized)))
  ) {
    return "show";
  }
  return null;
}

function stripIntentPrefix(text: string, intent: CalendarFastpassIntent): string {
  if (intent === "add") {
    return text.replace(ADD_PREFIX_RE, "").trim();
  }
  if (intent === "render") {
    return text.replace(RENDER_PREFIX_RE, "").trim();
  }
  return text.replace(SHOW_PREFIX_RE, "").trim();
}

function cleanupParticipantCandidate(value: string): string {
  return value
    .replace(/^(?:我和|我们和|我跟|我们跟)/, "")
    .replace(/的$/, "")
    .replace(
      /(?:一起|开会|见面|约|沟通|讨论|review|meeting|call|吃饭|聚餐|拜访|汇报|对齐|聊|碰|面试|提醒|安排|日程|行程).*$/i,
      "",
    )
    .replace(/^[：:，,。.、\s]+|[：:，,。.、\s]+$/g, "")
    .trim();
}

function isLikelyNonPersonParticipant(candidate: string): boolean {
  return (
    !candidate ||
    GENERIC_PERSON_RE.test(candidate) ||
    NON_PERSON_PARTICIPANT_RE.test(candidate) ||
    TIME_HINT_RE.test(candidate)
  );
}

export function extractWeixinScheduleParticipants(text: string): string[] {
  const participants = new Set<string>();

  for (const match of text.matchAll(PARTICIPANT_MENTION_RE)) {
    const candidate = cleanupParticipantCandidate(match[1] ?? "");
    if (isLikelyNonPersonParticipant(candidate)) {
      continue;
    }
    participants.add(candidate);
  }

  for (const match of text.matchAll(PARTICIPANT_WITH_RE)) {
    const rawCandidate = cleanupParticipantCandidate(match[1] ?? "");
    if (!rawCandidate) {
      continue;
    }
    for (const piece of rawCandidate.split(PERSON_SPLIT_RE)) {
      const candidate = cleanupParticipantCandidate(piece);
      if (isLikelyNonPersonParticipant(candidate)) {
        continue;
      }
      participants.add(candidate);
    }
  }

  return [...participants];
}

function cleanupLocationCandidate(value: string): string {
  return value
    .replace(
      /(?:和|跟|与|同|开会|见面|约|沟通|讨论|review|meeting|call|提醒|安排|日程|行程|附件|文件|备注).*$/i,
      "",
    )
    .replace(/^[：:，,。.、\s]+|[：:，,。.、\s]+$/g, "")
    .trim();
}

function extractLocation(text: string): string | undefined {
  const labeled = text.match(LOCATION_LABEL_RE)?.[1];
  if (labeled) {
    const cleaned = cleanupLocationCandidate(labeled);
    if (cleaned) {
      return cleaned;
    }
  }

  const atLocation = text.match(LOCATION_AT_RE)?.[1];
  if (atLocation) {
    const cleaned = cleanupLocationCandidate(atLocation);
    if (cleaned) {
      return cleaned;
    }
  }

  const inline = text.match(LOCATION_INLINE_RE)?.[0];
  if (inline) {
    const cleaned = cleanupLocationCandidate(inline);
    if (cleaned) {
      return cleaned;
    }
  }

  const trailing = text.match(LOCATION_TRAILING_RE)?.[1];
  if (trailing) {
    const cleaned = cleanupLocationCandidate(trailing);
    if (cleaned) {
      return cleaned;
    }
  }

  return undefined;
}

function resolveCategory(text: string): string | undefined {
  if (/(?:开会|会议|review|meeting|call|沟通|讨论|汇报|对齐|面试)/i.test(text)) {
    return "会议";
  }
  if (/(?:代码|开发|上线|排查|debug|技术|部署|发布|联调|测试|需求评审)/i.test(text)) {
    return "技术";
  }
  if (/(?:学习|课程|读书|复盘|培训|考试|刷题)/i.test(text)) {
    return "学习";
  }
  if (/(?:出差|航班|高铁|火车|机场|车站|旅行|酒店|出发|返程)/i.test(text)) {
    return "出行";
  }
  if (/(?:医院|体检|看病|复诊|跑步|健身|瑜伽|牙医|康复)/i.test(text)) {
    return "健康";
  }
  if (/(?:家人|父母|孩子|家庭|回家|家里人)/i.test(text)) {
    return "家庭";
  }
  if (/(?:吃饭|聚餐|朋友|喝咖啡|社交|约会|客户拜访)/i.test(text)) {
    return "社交";
  }
  return undefined;
}

function resolvePriority(text: string): "high" | "normal" | "low" | undefined {
  if (/(?:紧急|重要|优先|务必|马上|尽快|asap|urgent|high priority)/i.test(text)) {
    return "high";
  }
  if (/(?:不急|低优先|有空再|low priority)/i.test(text)) {
    return "low";
  }
  return undefined;
}

function extractExplicitNote(text: string): string | undefined {
  const match = text.match(EXPLICIT_NOTE_RE)?.[1]?.trim();
  return match || undefined;
}

function resolveAttachmentEntries(
  ctx: Pick<
    FinalizedMsgContext,
    "MediaPath" | "MediaPaths" | "MediaUrl" | "MediaUrls" | "MediaType" | "MediaTypes"
  >,
): Array<{ label: string; type?: string; url?: string }> {
  const paths =
    Array.isArray(ctx.MediaPaths) && ctx.MediaPaths.length > 0
      ? ctx.MediaPaths
      : ctx.MediaPath?.trim()
        ? [ctx.MediaPath.trim()]
        : [];
  const urls =
    Array.isArray(ctx.MediaUrls) && ctx.MediaUrls.length > 0
      ? ctx.MediaUrls
      : ctx.MediaUrl?.trim()
        ? [ctx.MediaUrl.trim()]
        : [];
  const types =
    Array.isArray(ctx.MediaTypes) && ctx.MediaTypes.length > 0
      ? ctx.MediaTypes
      : ctx.MediaType?.trim()
        ? [ctx.MediaType.trim()]
        : [];
  const count = Math.max(paths.length, urls.length, types.length);
  const entries: Array<{ label: string; type?: string; url?: string }> = [];
  for (let index = 0; index < count; index += 1) {
    const filePath = paths[index]?.trim();
    const url = urls[index]?.trim();
    const type = types[index]?.trim();
    const label =
      (filePath ? path.basename(filePath) : undefined) ??
      (url ? path.basename(url.split("?")[0] ?? url) : undefined) ??
      `attachment-${index + 1}`;
    entries.push({ label, type: type || undefined, url: url || undefined });
  }
  return entries;
}

function formatAttachmentEntry(entry: { label: string; type?: string; url?: string }): string {
  const suffix = [entry.type ? `(${entry.type})` : undefined, entry.url]
    .filter(Boolean)
    .join(" | ");
  return `${entry.label}${suffix ? ` ${suffix}` : ""}`;
}

function normalizeGroundingValue(value: string | undefined): string {
  return collapseWhitespace(value).toLowerCase();
}

function isGroundedInSource(
  candidate: string | undefined,
  sourceText: string,
  attachmentEntries: Array<{ label: string; type?: string; url?: string }>,
): boolean {
  const normalizedCandidate = normalizeGroundingValue(candidate);
  if (!normalizedCandidate) {
    return false;
  }
  if (normalizeGroundingValue(sourceText).includes(normalizedCandidate)) {
    return true;
  }
  return attachmentEntries.some((entry) => {
    return [entry.label, entry.url, formatAttachmentEntry(entry)].some((value) =>
      normalizeGroundingValue(value).includes(normalizedCandidate),
    );
  });
}

function pushGroundedUnique(
  values: string[],
  seen: Set<string>,
  candidate: string | undefined,
  sourceText: string,
  attachmentEntries: Array<{ label: string; type?: string; url?: string }>,
) {
  const cleaned = collapseWhitespace(candidate);
  const key = normalizeGroundingValue(cleaned);
  if (!cleaned || !key || seen.has(key)) {
    return;
  }
  if (!isGroundedInSource(cleaned, sourceText, attachmentEntries)) {
    return;
  }
  seen.add(key);
  values.push(cleaned);
}

function extractMeetingContent(
  text: string,
  attachmentEntries: Array<{ label: string; type?: string; url?: string }>,
): string | undefined {
  const candidate = text.match(MEETING_CONTENT_LABEL_RE)?.[1]?.trim();
  if (!candidate || !isGroundedInSource(candidate, text, attachmentEntries)) {
    return undefined;
  }
  return candidate;
}

function extractMeetingLinks(
  text: string,
  attachmentEntries: Array<{ label: string; type?: string; url?: string }>,
): string[] {
  const values: string[] = [];
  const seen = new Set<string>();
  URL_RE.lastIndex = 0;
  for (const match of text.matchAll(URL_RE)) {
    pushGroundedUnique(values, seen, match[0], text, attachmentEntries);
  }
  return values;
}

function extractMeetingFiles(
  text: string,
  attachmentEntries: Array<{ label: string; type?: string; url?: string }>,
): string[] {
  const values: string[] = [];
  const seen = new Set<string>();

  for (const entry of attachmentEntries) {
    pushGroundedUnique(values, seen, formatAttachmentEntry(entry), text, attachmentEntries);
  }

  FILE_NAME_RE.lastIndex = 0;
  for (const match of text.matchAll(FILE_NAME_RE)) {
    pushGroundedUnique(values, seen, match[0], text, attachmentEntries);
  }

  const labeledFiles = text.match(MEETING_FILE_LABEL_RE)?.[1];
  if (labeledFiles) {
    pushGroundedUnique(values, seen, labeledFiles, text, attachmentEntries);
  }

  return values;
}

function buildGroundedNoteSections(
  text: string,
  ctx: Pick<
    FinalizedMsgContext,
    "MediaPath" | "MediaPaths" | "MediaUrl" | "MediaUrls" | "MediaType" | "MediaTypes"
  >,
): string | undefined {
  const attachmentEntries = resolveAttachmentEntries(ctx);
  const explicitNote = extractExplicitNote(text);
  const meetingContent = extractMeetingContent(text, attachmentEntries);
  const meetingLinks = extractMeetingLinks(text, attachmentEntries);
  const meetingFiles = extractMeetingFiles(text, attachmentEntries);
  const sections: string[] = [];

  if (explicitNote) {
    sections.push(explicitNote);
  }
  if (meetingContent) {
    sections.push(`会议内容: ${meetingContent}`);
  }
  if (meetingLinks.length > 0) {
    sections.push(["会议链接:", ...meetingLinks.map((value) => `- ${value}`)].join("\n"));
  }
  if (meetingFiles.length > 0) {
    sections.push(["会议文件:", ...meetingFiles.map((value) => `- ${value}`)].join("\n"));
  }

  return sections.join("\n\n") || undefined;
}

function extractTitle(params: {
  text: string;
  participants: string[];
  location?: string;
}): string | undefined {
  let working = params.text
    .replace(EXPLICIT_NOTE_RE, "")
    .replace(ATTACHMENT_CLAUSE_RE, "")
    .replace(MEETING_CONTENT_LABEL_RE, "")
    .replace(MEETING_FILE_LABEL_RE, "")
    .replace(MEETING_LINK_LABEL_RE, "")
    .replace(URL_RE, " ")
    .trim();
  for (const pattern of TITLE_STRIP_PATTERNS) {
    working = working.replace(pattern, " ");
  }
  if (params.location) {
    const escapedLocation = params.location.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    working = working.replace(new RegExp(`(?:在|于)?\\s*${escapedLocation}(?:的)?`, "gi"), " ");
  }
  for (const participant of params.participants) {
    const escapedParticipant = participant.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    working = working.replace(
      new RegExp(`(?:和|跟|与|同|约)?\\s*${escapedParticipant}`, "gi"),
      " ",
    );
  }
  working = working
    .replace(ADD_PREFIX_RE, "")
    .replace(/^(?:日程|安排|提醒|行程)[:：]?\s*/i, "")
    .replace(/^(?:(?:我(?:们)?|自己)(?:要|得|想)?|麻烦|请|帮我|替我|一下|下|的)\s*/gi, "")
    .replace(/^\s*(?:早上|早晨|上午|中午|下午|傍晚|晚上|凌晨)\s*/i, "")
    .replace(/^\s*(?:去(?:参加|做)?|参加|赴)\s*/i, "")
    .replace(/^[和与跟约请]\s*/g, "")
    .replace(/^[：:，,。.、\s]+|[：:，,。.、\s]+$/g, "")
    .trim();
  return working || undefined;
}

function isWeekRequest(text: string): boolean {
  return CURRENT_WEEK_REQUEST_RE.test(text);
}

function isMonthRequest(text: string): boolean {
  return /(本月|这个月|下个月|上个月|月历|月度)/i.test(text);
}

function extractRange(text: string): string | undefined {
  return text.match(RANGE_RE)?.[0]?.trim();
}

function parseNaturalNumber(value: string): number | undefined {
  const normalized = value.trim();
  if (!normalized) {
    return undefined;
  }
  if (/^\d+$/.test(normalized)) {
    return Number.parseInt(normalized, 10);
  }
  const digitMap: Record<string, number> = {
    零: 0,
    〇: 0,
    一: 1,
    二: 2,
    两: 2,
    三: 3,
    四: 4,
    五: 5,
    六: 6,
    七: 7,
    八: 8,
    九: 9,
  };
  const unitMap: Record<string, number> = {
    十: 10,
    百: 100,
  };
  let total = 0;
  let current = 0;
  let seen = false;
  for (const char of normalized) {
    if (char in digitMap) {
      current = digitMap[char] ?? 0;
      seen = true;
      continue;
    }
    if (char in unitMap) {
      total += (current || 1) * (unitMap[char] ?? 1);
      current = 0;
      seen = true;
      continue;
    }
    return undefined;
  }
  if (!seen) {
    return undefined;
  }
  return total + current;
}

function normalizeIsoDate(year: number, month: number, day: number): string | undefined {
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    return undefined;
  }
  const candidate = new Date(year, month - 1, day, 12, 0, 0, 0);
  if (
    candidate.getFullYear() !== year ||
    candidate.getMonth() !== month - 1 ||
    candidate.getDate() !== day
  ) {
    return undefined;
  }
  return formatIsoDate(candidate);
}

function resolveDateFromWeekday(
  prefix: string | undefined,
  weekday: string,
  now = new Date(),
): string | undefined {
  const weekdayMap: Record<string, number> = {
    一: 0,
    二: 1,
    三: 2,
    四: 3,
    五: 4,
    六: 5,
    日: 6,
    天: 6,
  };
  const target = weekdayMap[weekday];
  if (target === undefined) {
    return undefined;
  }
  const current = (now.getDay() + 6) % 7;
  let diff = target - current;
  if (prefix === "下") {
    diff += 7;
  } else if (prefix === "上") {
    diff -= 7;
  } else if (!prefix && diff < 0) {
    diff += 7;
  }
  const candidate = new Date(now);
  candidate.setHours(12, 0, 0, 0);
  candidate.setDate(candidate.getDate() + diff);
  return formatIsoDate(candidate);
}

function extractExplicitDate(text: string, now = new Date()): string | undefined {
  const yearMatch = text.match(DATE_YEAR_RE);
  if (yearMatch) {
    return normalizeIsoDate(
      Number.parseInt(yearMatch[1] ?? "", 10),
      Number.parseInt(yearMatch[2] ?? "", 10),
      Number.parseInt(yearMatch[3] ?? "", 10),
    );
  }

  const monthDayMatch = text.match(DATE_MONTH_DAY_RE);
  if (monthDayMatch) {
    return normalizeIsoDate(
      now.getFullYear(),
      Number.parseInt(monthDayMatch[1] ?? "", 10),
      Number.parseInt(monthDayMatch[2] ?? "", 10),
    );
  }

  const relativeDays = [
    { pattern: /大后天/, offset: 3 },
    { pattern: /后天/, offset: 2 },
    { pattern: /(?:明天|明日|明早|明上午|明下午|明中午|明晚)/, offset: 1 },
    { pattern: /(?:今天|今日|今早|今上午|今下午|今中午|今晚)/, offset: 0 },
  ];
  for (const entry of relativeDays) {
    if (!entry.pattern.test(text)) {
      continue;
    }
    const candidate = new Date(now);
    candidate.setHours(12, 0, 0, 0);
    candidate.setDate(candidate.getDate() + entry.offset);
    return formatIsoDate(candidate);
  }

  const weekdayMatch = text.match(DATE_WEEKDAY_RE);
  if (weekdayMatch) {
    return resolveDateFromWeekday(weekdayMatch[1], weekdayMatch[2] ?? "", now);
  }

  return undefined;
}

function normalizeHour(hour: number, meridiem: string | undefined): number {
  if (!meridiem) {
    return hour;
  }
  if (/^(?:下午|傍晚|晚上|今晚|明晚|今下午|明下午)$/i.test(meridiem)) {
    return hour < 12 ? hour + 12 : hour;
  }
  if (/^(?:中午)$/i.test(meridiem)) {
    return hour < 11 ? hour + 12 : hour;
  }
  if (/^(?:凌晨|早上|上午|今早|明早|今上午|明上午)$/i.test(meridiem)) {
    return hour === 12 ? 0 : hour;
  }
  return hour;
}

function formatNormalizedTime(hour: number, minute: number): string | undefined {
  if (
    !Number.isInteger(hour) ||
    !Number.isInteger(minute) ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59
  ) {
    return undefined;
  }
  return `${`${hour}`.padStart(2, "0")}:${`${minute}`.padStart(2, "0")}`;
}

function extractExplicitTime(text: string): string | undefined {
  const rangeMatch = text.match(TIME_RANGE_VALUE_RE);
  if (rangeMatch) {
    return `${rangeMatch[1]}-${rangeMatch[2]}`;
  }

  const colonMatch = text.match(TIME_COLON_RE);
  if (colonMatch) {
    const hour = normalizeHour(Number.parseInt(colonMatch[2] ?? "", 10), colonMatch[1]);
    const minute = Number.parseInt(colonMatch[3] ?? "", 10);
    return formatNormalizedTime(hour, minute);
  }

  const textMatch = text.match(TIME_TEXT_RE);
  if (!textMatch) {
    return undefined;
  }
  const hour = parseNaturalNumber(textMatch[2] ?? "");
  if (hour === undefined) {
    return undefined;
  }
  let minute = 0;
  const minuteToken = (textMatch[3] ?? "").replace(/分$/i, "");
  if (minuteToken === "半") {
    minute = 30;
  } else if (minuteToken === "一刻") {
    minute = 15;
  } else if (minuteToken === "三刻") {
    minute = 45;
  } else if (minuteToken) {
    const parsedMinute = parseNaturalNumber(minuteToken);
    if (parsedMinute === undefined) {
      return undefined;
    }
    minute = parsedMinute;
  }
  return formatNormalizedTime(normalizeHour(hour, textMatch[1]), minute);
}

function resolveFutureDays(text: string): number | undefined {
  const rawValue = text.match(FUTURE_DAYS_RE)?.[1];
  if (!rawValue) {
    return undefined;
  }
  const days = parseNaturalNumber(rawValue);
  if (!days || !Number.isFinite(days) || days <= 0 || days > 366) {
    return undefined;
  }
  return days;
}

function formatIsoDate(value: Date): string {
  const year = value.getFullYear();
  const month = `${value.getMonth() + 1}`.padStart(2, "0");
  const day = `${value.getDate()}`.padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function shiftIsoDate(value: string, dayOffset: number): string | undefined {
  const parsed = parseIsoDate(value);
  if (!parsed) {
    return undefined;
  }
  parsed.setDate(parsed.getDate() + dayOffset);
  return formatIsoDate(parsed);
}

function isDateWithinInclusiveRange(
  targetDate: string,
  startDate: string,
  endDate: string,
): boolean {
  return targetDate >= startDate && targetDate <= endDate;
}

function cleanupWeatherLocationCandidate(value: string): string {
  return sanitizeCliText(value)
    .replace(
      /^(?:我(?:现在|目前)?(?:人在|在)|我人(?:在)?|我已经到(?:了)?|我到(?:了)?|位置(?:改成|更新为|换到)?|当前城市(?:改成|更新为|是)?|去|到|前往|飞往|住在|待在|回到|返回|入住|在)\s*/i,
      "",
    )
    .replace(/[，。；;！!？?\n].*$/u, "")
    .replace(/(?:出差|旅行|旅游|开会|办公|提醒|天气|日程|行程).*$/i, "")
    .replace(/^[：:,\s]+|[：:,\s]+$/g, "")
    .trim();
}

function extractWeatherLocationFromText(
  value: string,
  options?: { allowRawFallback?: boolean },
): string | undefined {
  const raw = sanitizeCliText(value).replace(/\s+/g, " ").trim();
  if (!raw) {
    return undefined;
  }

  const specialMatch = raw.match(SPECIAL_CITY_NAME_RE)?.[0]?.trim();
  if (specialMatch) {
    return specialMatch;
  }

  const travelMatch = raw.match(TRAVEL_CITY_HINT_RE)?.[1]?.trim();
  if (travelMatch && travelMatch !== raw) {
    const nested = extractWeatherLocationFromText(travelMatch, options);
    if (nested) {
      return nested;
    }
  }

  const cleaned = cleanupWeatherLocationCandidate(raw);
  if (!cleaned) {
    return undefined;
  }

  const suffixed = cleaned.match(CITY_SUFFIX_RE)?.[1]?.trim();
  if (suffixed && !NON_CITY_LOCATION_TERM_RE.test(suffixed)) {
    return suffixed;
  }

  if (ENGLISH_LOCATION_RE.test(cleaned)) {
    return cleaned;
  }

  if (
    (options?.allowRawFallback ?? true) &&
    SIMPLE_CHINESE_LOCATION_RE.test(cleaned) &&
    !NON_CITY_LOCATION_TERM_RE.test(cleaned)
  ) {
    return cleaned;
  }

  return undefined;
}

function normalizeLocationProfile(value: unknown): LocationProfile {
  if (!isRecord(value)) {
    return { overrides: [] };
  }

  const overrides = Array.isArray(value.overrides)
    ? value.overrides
        .map((entry) => {
          if (!isRecord(entry)) {
            return null;
          }
          const startDate = typeof entry.startDate === "string" ? entry.startDate.trim() : "";
          const endDate = typeof entry.endDate === "string" ? entry.endDate.trim() : "";
          const location =
            typeof entry.location === "string"
              ? extractWeatherLocationFromText(entry.location, { allowRawFallback: true })
              : undefined;
          const updatedAt =
            typeof entry.updatedAt === "number" && Number.isFinite(entry.updatedAt)
              ? entry.updatedAt
              : 0;
          if (!startDate || !endDate || !location) {
            return null;
          }
          return {
            startDate,
            endDate,
            location,
            source: "explicit" as const,
            updatedAt,
          };
        })
        .filter((entry): entry is LocationProfileOverride => Boolean(entry))
    : [];

  const defaultLocation =
    typeof value.defaultLocation === "string"
      ? extractWeatherLocationFromText(value.defaultLocation, { allowRawFallback: true })
      : undefined;
  const updatedAt =
    typeof value.updatedAt === "number" && Number.isFinite(value.updatedAt)
      ? value.updatedAt
      : undefined;

  return {
    defaultLocation,
    overrides: overrides.toSorted((left, right) => left.updatedAt - right.updatedAt),
    updatedAt,
  };
}

function buildLocationProfilePath(stateDir: string, profileKey: string): string {
  return path.join(
    stateDir,
    "skills-data",
    "smart-calendar",
    LOCATION_PROFILE_DIRNAME,
    `${encodePathSegment(profileKey)}.json`,
  );
}

async function loadLocationProfile(params: {
  stateDir: string;
  profileKey: string;
}): Promise<LocationProfile> {
  const profilePath = buildLocationProfilePath(params.stateDir, params.profileKey);
  try {
    const raw = await fs.readFile(profilePath, "utf8");
    return normalizeLocationProfile(JSON.parse(raw));
  } catch {
    return { overrides: [] };
  }
}

async function saveLocationProfile(params: {
  stateDir: string;
  profileKey: string;
  profile: LocationProfile;
}): Promise<void> {
  const profilePath = buildLocationProfilePath(params.stateDir, params.profileKey);
  await fs.mkdir(path.dirname(profilePath), { recursive: true });
  await fs.writeFile(profilePath, JSON.stringify(params.profile, null, 2), "utf8");
}

function parseExplicitLocationUpdate(text: string, nowMs: number): ParsedLocationUpdate | null {
  const normalized = collapseWhitespace(text);
  if (!normalized) {
    return null;
  }

  const rangeMatch = normalized.match(EXPLICIT_LOCATION_RANGE_RE);
  if (rangeMatch?.[1] && rangeMatch[2]) {
    const days = parseNaturalNumber(rangeMatch[1]);
    const location = extractWeatherLocationFromText(rangeMatch[2], { allowRawFallback: true });
    const startDate = formatIsoDate(new Date(nowMs));
    const endDate = days ? shiftIsoDate(startDate, days - 1) : undefined;
    if (days && days > 0 && location && endDate) {
      return {
        kind: "range",
        location,
        startDate,
        endDate,
      };
    }
  }

  const currentMatch = normalized.match(EXPLICIT_LOCATION_CURRENT_RE);
  if (!currentMatch?.[1]) {
    return null;
  }

  const location = extractWeatherLocationFromText(currentMatch[1], { allowRawFallback: true });
  if (!location) {
    return null;
  }

  return {
    kind: "default",
    location,
  };
}

function resolveActiveLocationOverride(
  profile: LocationProfile,
  targetDate: string,
): LocationProfileOverride | undefined {
  return [...profile.overrides]
    .toReversed()
    .find((entry) => isDateWithinInclusiveRange(targetDate, entry.startDate, entry.endDate));
}

function looksLikeTravelEvent(event: SmartCalendarEventPayload): boolean {
  if (event.category?.trim() === "出行") {
    return true;
  }
  return TRAVEL_EVENT_RE.test([event.title, event.location, event.notes].join(" "));
}

function inferTravelLocationForDate(
  events: SmartCalendarEventPayload[],
  targetDate: string,
  defaultLocation?: string,
): string | undefined {
  const normalizedDefault = normalizeIdentityToken(defaultLocation);
  const sameDayEvents = events.filter((event) => event.date === targetDate);

  for (const event of sameDayEvents) {
    if (!looksLikeTravelEvent(event)) {
      continue;
    }
    const candidate =
      extractWeatherLocationFromText(event.title, { allowRawFallback: false }) ??
      extractWeatherLocationFromText(event.notes, { allowRawFallback: false }) ??
      extractWeatherLocationFromText(event.location, { allowRawFallback: false });
    if (candidate && normalizeIdentityToken(candidate) !== normalizedDefault) {
      return candidate;
    }
  }

  for (const event of sameDayEvents) {
    const candidate =
      extractWeatherLocationFromText(event.location, { allowRawFallback: false }) ??
      extractWeatherLocationFromText(event.title, { allowRawFallback: false });
    if (candidate && normalizeIdentityToken(candidate) !== normalizedDefault) {
      return candidate;
    }
  }

  return undefined;
}

function resolveWeatherTextValue(value: unknown): string | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const zhEntry = Array.isArray(value.lang_zh)
    ? value.lang_zh.find((entry) => isRecord(entry) && typeof entry.value === "string")
    : undefined;
  const zhValue =
    isRecord(zhEntry) && typeof zhEntry.value === "string" ? zhEntry.value.trim() : "";
  if (zhValue) {
    return zhValue;
  }
  const descEntry = Array.isArray(value.weatherDesc)
    ? value.weatherDesc.find((entry) => isRecord(entry) && typeof entry.value === "string")
    : undefined;
  const descValue =
    isRecord(descEntry) && typeof descEntry.value === "string" ? descEntry.value.trim() : "";
  return descValue || undefined;
}

function resolveForecastSummaryText(forecast: Record<string, unknown>): string | undefined {
  const hourly = Array.isArray(forecast.hourly) ? forecast.hourly : [];
  const midday =
    hourly.find(
      (entry) =>
        isRecord(entry) &&
        typeof entry.time === "string" &&
        Number.parseInt(entry.time, 10) >= 900 &&
        Number.parseInt(entry.time, 10) <= 1500,
    ) ??
    hourly[Math.floor(hourly.length / 2)] ??
    hourly[0];
  return resolveWeatherTextValue(midday) ?? resolveWeatherTextValue(forecast);
}

function parseWeatherInteger(value: unknown): number | undefined {
  const parsed = Number.parseInt(typeof value === "string" ? value : "", 10);
  return Number.isFinite(parsed) ? parsed : undefined;
}

async function lookupWeatherSummary(params: {
  location: string;
  targetDate: string;
  deps: CalendarCliDeps;
}): Promise<string | undefined> {
  const nowMs = params.deps.nowMs?.() ?? Date.now();
  if (params.deps.weatherLookup) {
    return params.deps.weatherLookup({
      location: params.location,
      targetDate: params.targetDate,
      nowMs,
    });
  }

  if (typeof fetch !== "function") {
    return undefined;
  }

  const signal =
    typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
      ? AbortSignal.timeout(WEATHER_LOOKUP_TIMEOUT_MS)
      : undefined;

  try {
    const response = await fetch(
      `https://wttr.in/${encodeURIComponent(params.location)}?format=j1&lang=zh`,
      {
        headers: {
          "User-Agent": "openclaw-smart-calendar/1.0",
        },
        signal,
      },
    );
    if (!response.ok) {
      return undefined;
    }

    const payload = (await response.json()) as unknown;
    if (!isRecord(payload) || !Array.isArray(payload.weather)) {
      return undefined;
    }

    const forecast =
      payload.weather.find(
        (entry) =>
          isRecord(entry) && typeof entry.date === "string" && entry.date === params.targetDate,
      ) ?? payload.weather[0];
    if (!isRecord(forecast)) {
      return undefined;
    }

    const summaryText = resolveForecastSummaryText(forecast);
    const minTemp = parseWeatherInteger(forecast.mintempC);
    const maxTemp = parseWeatherInteger(forecast.maxtempC);
    const rainChance = Array.isArray(forecast.hourly)
      ? forecast.hourly.reduce<number | undefined>((highest, entry) => {
          const candidate = isRecord(entry) ? parseWeatherInteger(entry.chanceofrain) : undefined;
          if (candidate === undefined) {
            return highest;
          }
          return highest === undefined ? candidate : Math.max(highest, candidate);
        }, undefined)
      : undefined;

    const segments = [
      summaryText,
      minTemp !== undefined && maxTemp !== undefined ? `${minTemp}~${maxTemp}°C` : undefined,
      rainChance !== undefined && rainChance > 0 ? `降雨概率${rainChance}%` : undefined,
    ].filter((entry): entry is string => Boolean(entry));
    if (segments.length === 0) {
      return undefined;
    }

    return `🌤️ ${params.location}天气：${segments.join("，")}`;
  } catch (error) {
    logVerbose(
      `bundled-skill-fastpass: weather lookup failed for ${params.location}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return undefined;
  }
}

async function maybeAppendWeatherSummary(params: {
  baseText: string;
  showPayload: SmartCalendarShowPayload;
  profileKey: string;
  stateDir: string;
  deps: CalendarCliDeps;
}): Promise<string> {
  if (params.showPayload.query.startDate !== params.showPayload.query.endDate) {
    return params.baseText;
  }

  const targetDate = params.showPayload.query.startDate;
  const profile = await loadLocationProfile({
    stateDir: params.stateDir,
    profileKey: params.profileKey,
  });
  const resolvedLocation =
    resolveActiveLocationOverride(profile, targetDate)?.location ??
    inferTravelLocationForDate(params.showPayload.events, targetDate, profile.defaultLocation) ??
    profile.defaultLocation;
  if (!resolvedLocation) {
    return params.baseText;
  }

  const weatherSummary = await lookupWeatherSummary({
    location: resolvedLocation,
    targetDate,
    deps: params.deps,
  });
  if (!weatherSummary) {
    return params.baseText;
  }

  return `${params.baseText}\n\n${weatherSummary}`;
}

function resolveReminderDateParts(value: Date): { year: number; month: number; day: number } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: REMINDER_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(value);
  const year = Number(parts.find((part) => part.type === "year")?.value ?? "0");
  const month = Number(parts.find((part) => part.type === "month")?.value ?? "0");
  const day = Number(parts.find((part) => part.type === "day")?.value ?? "0");
  return { year, month, day };
}

function formatReminderDigestDate(nowMs: number, dayOffset: number): string {
  const baseParts = resolveReminderDateParts(new Date(nowMs));
  const target = new Date(
    Date.UTC(baseParts.year, baseParts.month - 1, baseParts.day + dayOffset, 12),
  );
  const parts = resolveReminderDateParts(target);
  const weekdayKey = new Intl.DateTimeFormat("en-US", {
    timeZone: REMINDER_TIMEZONE,
    weekday: "short",
  }).format(target);
  const weekdayMap: Record<string, string> = {
    Sun: "周日",
    Mon: "周一",
    Tue: "周二",
    Wed: "周三",
    Thu: "周四",
    Fri: "周五",
    Sat: "周六",
  };
  return `${parts.month}月${parts.day}日 ${weekdayMap[weekdayKey] ?? weekdayKey}`;
}

function buildReminderDigestPrompt(dayOffset: number): string {
  return `发我[[openclaw_calendar_digest_date:${dayOffset >= 0 ? `+${dayOffset}` : dayOffset}]]的日程，文字总结版和日历图片都要`;
}

function expandCronReminderAbsoluteDate(text: string, nowMs: number): string {
  return text
    .replace(REMINDER_DATE_TOKEN_RE, (_, rawOffset: string) => {
      const parsedOffset = Number.parseInt(rawOffset, 10);
      return formatReminderDigestDate(nowMs, Number.isFinite(parsedOffset) ? parsedOffset : 0);
    })
    .replace(/今天的日程/g, `${formatReminderDigestDate(nowMs, 0)}的日程`)
    .replace(/明天的日程/g, `${formatReminderDigestDate(nowMs, 1)}的日程`);
}

function buildFutureRange(days: number, now = new Date()): string {
  const start = new Date(now);
  start.setHours(12, 0, 0, 0);
  const end = new Date(start);
  end.setDate(end.getDate() + days - 1);
  return `${formatIsoDate(start)}~${formatIsoDate(end)}`;
}

function buildCalendarWeekRange(weekOffset: number, now = new Date()): string {
  const start = new Date(now);
  start.setHours(12, 0, 0, 0);
  const weekdayIndex = (start.getDay() + 6) % 7;
  start.setDate(start.getDate() - weekdayIndex + weekOffset * 7);
  const end = new Date(start);
  end.setDate(end.getDate() + 6);
  return `${formatIsoDate(start)}~${formatIsoDate(end)}`;
}

function resolveRelativeWeekLookupWindow(
  text: string,
  now = new Date(),
): CalendarLookupWindow | undefined {
  if (FUTURE_ONE_WEEK_RE.test(text)) {
    return {
      kind: "range",
      range: buildFutureRange(7, now),
      days: 7,
    };
  }
  if (NEXT_WEEK_REQUEST_RE.test(text)) {
    return {
      kind: "range",
      range: buildCalendarWeekRange(1, now),
      days: 7,
    };
  }
  if (PREVIOUS_WEEK_REQUEST_RE.test(text)) {
    return {
      kind: "range",
      range: buildCalendarWeekRange(-1, now),
      days: 7,
    };
  }
  if (isWeekRequest(text)) {
    return { kind: "week" };
  }
  return undefined;
}

function resolveLookupResponseMode(text: string): LookupResponseMode {
  const wantsImage = IMAGE_REQUEST_RE.test(text);
  const wantsText = TEXT_ONLY_RE.test(text) || TEXT_PREFERENCE_RE.test(text);
  if (IMAGE_ONLY_RE.test(text)) {
    return "image";
  }
  if (TEXT_ONLY_RE.test(text)) {
    return wantsImage ? "both" : "text";
  }
  if (wantsImage && wantsText) {
    return "both";
  }
  if (wantsImage) {
    return "image";
  }
  if (wantsText) {
    return "text";
  }
  return "both";
}

function resolveLookupWindow(text: string): CalendarLookupWindow {
  const futureDays = resolveFutureDays(text);
  if (futureDays) {
    return {
      kind: "range",
      range: buildFutureRange(futureDays),
      days: futureDays,
    };
  }
  const range = extractRange(text);
  if (range) {
    return {
      kind: "range",
      range,
    };
  }
  if (extractExplicitDate(text)) {
    return {
      kind: "date",
      dateText: text,
    };
  }
  const relativeWeekWindow = resolveRelativeWeekLookupWindow(text);
  if (relativeWeekWindow) {
    return relativeWeekWindow;
  }
  if (isMonthRequest(text)) {
    return { kind: "month" };
  }
  if (TIME_HINT_RE.test(text)) {
    return {
      kind: "date",
      dateText: text,
    };
  }
  return { kind: "default" };
}

function buildShowArgs(text: string, participants: string[]): string[] {
  const args = ["show"];
  const window = resolveLookupWindow(text);
  if (window.kind === "range") {
    args.push("--range", window.range);
  } else if (window.kind === "month") {
    args.push("--month");
  } else if (window.kind === "week") {
    args.push("--week");
  } else if (window.kind === "date") {
    args.push("--date", window.dateText);
  }
  if (participants[0]) {
    args.push("--with", participants[0]);
  }
  return args;
}

function buildRenderArgs(
  text: string,
  participants: string[],
): { args: string[]; view: "week" | "month" | "day" } {
  const args = ["render"];
  const window = resolveLookupWindow(text);
  let view: "week" | "month" | "day" = "week";

  if (window.kind === "month") {
    args.push("--month", "--view", "month");
    view = "month";
  } else if (window.kind === "range") {
    view = window.days === 1 ? "day" : "week";
    args.push("--range", window.range, "--view", view);
  } else if (window.kind === "date") {
    args.push("--view", "day", "--date", window.dateText);
    view = "day";
  } else {
    args.push("--week", "--view", "week");
  }

  if (participants[0]) {
    args.push("--with", participants[0]);
  }

  return {
    args,
    view,
  };
}

function splitMultiAddSegments(text: string): string[] {
  const pieces = text
    .split(/[，,；;]/)
    .map((entry) => collapseWhitespace(entry))
    .filter(Boolean);
  if (pieces.length < 2) {
    return [];
  }

  const segments: string[] = [];
  let current = "";
  let timedSegments = 0;
  for (const piece of pieces) {
    const pieceHasTime = Boolean(extractExplicitTime(piece));
    if (pieceHasTime) {
      timedSegments += 1;
    }
    const currentHasTime = Boolean(current) && Boolean(extractExplicitTime(current));
    if (pieceHasTime && currentHasTime) {
      segments.push(current);
      current = piece;
      continue;
    }
    current = current ? `${current}，${piece}` : piece;
  }
  if (current) {
    segments.push(current);
  }

  if (timedSegments < 2 || segments.length < 2) {
    return [];
  }
  if (segments.some((segment) => !extractExplicitTime(segment))) {
    return [];
  }
  return segments;
}

function buildAddCommandSpec(
  text: string,
  ctx: Pick<
    FinalizedMsgContext,
    "MediaPath" | "MediaPaths" | "MediaUrl" | "MediaUrls" | "MediaType" | "MediaTypes"
  >,
  options?: {
    date?: string;
  },
): CalendarAddCommandSpec {
  const args = ["add"];
  const participants = extractWeixinScheduleParticipants(text);
  const location = extractLocation(text);
  const category = resolveCategory(text);
  const priority = resolvePriority(text);
  const notes = buildGroundedNoteSections(text, ctx);
  const date = options?.date ?? extractExplicitDate(text);
  const time = extractExplicitTime(text);
  const title = extractTitle({
    text,
    participants,
    location,
  });

  if (date) {
    args.push("--date", date);
  }
  if (time) {
    args.push("--time", time);
  }
  if (title) {
    args.push("--title", title);
  }
  if (category && category !== "其他") {
    args.push("--category", category);
  }
  if (participants.length > 0) {
    args.push("--with", participants.join(","));
  }
  if (location) {
    args.push("--location", location);
  }
  if (notes) {
    args.push("--notes", notes);
  }
  if (priority && priority !== "normal") {
    args.push("--priority", priority);
  }
  args.push(text);
  return {
    args,
    preview: {
      date,
      time,
      title,
    },
  };
}

function buildAddCommandSpecs(
  text: string,
  ctx: Pick<
    FinalizedMsgContext,
    "MediaPath" | "MediaPaths" | "MediaUrl" | "MediaUrls" | "MediaType" | "MediaTypes"
  >,
): CalendarAddCommandSpec[] {
  const segments = splitMultiAddSegments(text);
  if (segments.length < 2) {
    return [buildAddCommandSpec(text, ctx)];
  }

  const specs: CalendarAddCommandSpec[] = [];
  let inheritedDate = extractExplicitDate(text);
  for (const segment of segments) {
    const segmentDate = extractExplicitDate(segment) ?? inheritedDate;
    if (segmentDate) {
      inheritedDate = segmentDate;
    }
    specs.push(buildAddCommandSpec(segment, ctx, { date: segmentDate }));
  }
  return specs.length > 0 ? specs : [buildAddCommandSpec(text, ctx)];
}

function buildAddSuccessText(specs: CalendarAddCommandSpec[], stdout: string | undefined): string {
  if (specs.length <= 1) {
    return extractUserVisibleCliText(stdout) || "✅ 日程已添加";
  }

  const previews = specs.map((spec) => spec.preview);
  const uniqueDates = [...new Set(previews.map((preview) => preview.date).filter(Boolean))];
  const header =
    uniqueDates.length === 1
      ? `已记到${formatCalendarDateLabel(uniqueDates[0] ?? "")}：`
      : "已记到日程里：";
  const lines = previews.map((preview) => {
    const datePrefix =
      uniqueDates.length === 1 || !preview.date ? "" : `${formatCalendarDateLabel(preview.date)} `;
    const timeText = preview.time?.trim() || "全天";
    const titleText = preview.title?.trim() || "日程";
    return `- ${datePrefix}${timeText} ${titleText}`.trim();
  });
  return [header, ...lines].join("\n");
}

function buildCalendarCliArgs(
  intent: CalendarFastpassIntent,
  text: string,
  ctx: Pick<
    FinalizedMsgContext,
    "MediaPath" | "MediaPaths" | "MediaUrl" | "MediaUrls" | "MediaType" | "MediaTypes"
  >,
): {
  args?: string[];
  addSpecs?: CalendarAddCommandSpec[];
  view?: "week" | "month" | "day";
  responseMode?: LookupResponseMode;
} {
  const stripped = stripIntentPrefix(text, intent);
  const normalized = collapseWhitespace(stripped || text);
  const participants = extractWeixinScheduleParticipants(normalized);
  if (intent === "render") {
    return {
      ...buildRenderArgs(normalized, participants),
      responseMode: "image",
    };
  }
  if (intent === "show") {
    return {
      args: buildShowArgs(normalized, participants),
      responseMode: resolveLookupResponseMode(normalized),
    };
  }
  return {
    addSpecs: buildAddCommandSpecs(normalized, ctx),
  };
}

async function writeCalendarOwnerMetadata(
  calendarHome: string,
  ctx: Pick<
    FinalizedMsgContext,
    "AccountId" | "OriginatingChannel" | "OriginatingTo" | "SenderId" | "SenderName" | "SessionKey"
  >,
): Promise<void> {
  const scoped = parseWeixinDirectSessionScope(ctx.SessionKey);
  const payload = {
    channel: resolveWeixinProviderId({
      OriginatingChannel: ctx.OriginatingChannel,
      Surface: undefined,
      Provider: undefined,
    }),
    accountId: scoped?.accountId ?? ctx.AccountId?.trim() ?? "default",
    to: scoped?.peerId ?? ctx.OriginatingTo?.trim() ?? ctx.SenderId?.trim(),
    senderId: ctx.SenderId?.trim() ?? scoped?.peerId,
    senderName: ctx.SenderName?.trim(),
    sessionKey: ctx.SessionKey?.trim(),
    updatedAt: Date.now(),
  };
  await fs.mkdir(calendarHome, { recursive: true });
  await fs.writeFile(
    path.join(calendarHome, CALENDAR_OWNER_METADATA_BASENAME),
    JSON.stringify(payload, null, 2),
    "utf8",
  );
}

function resolveRenderMediaPath(
  calendarHome: string,
  view: "week" | "month" | "day",
  stdout: string,
): string {
  const matchedPath = stdout.match(/已生成[:：]\s*(.+\.png)/i)?.[1]?.trim();
  if (matchedPath) {
    return path.isAbsolute(matchedPath) ? matchedPath : path.resolve(calendarHome, matchedPath);
  }
  return path.join(calendarHome, "output", `calendar_${view}.png`);
}

function sanitizeRenderReplyText(
  stdout: string,
  options?: { includeScheduleText?: boolean },
): string {
  if (parseSmartCalendarRenderPayload(stdout)) {
    return "✅ 日历图已生成";
  }
  const text = extractUserVisibleCliText(stdout);
  if (!text) {
    return "✅ 日历图已生成";
  }
  const cleaned = text.replace(/(✅\s*[^:\n]+)[:：]\s*(.+\.png)/i, "$1").trim();
  const filteredLines = cleaned
    .split("\n")
    .map((line) => line.trimEnd())
    .filter((line) => {
      const normalized = line.trim();
      if (!normalized) {
        return false;
      }
      return !/^🎨\s*/.test(normalized) && !/正在生成/i.test(normalized);
    });
  const filtered = filteredLines.join("\n").trim();
  if (options?.includeScheduleText) {
    return filtered || "✅ 日历图已生成";
  }
  const successLine = filteredLines.find((line) => /^✅\s*/.test(line.trim()));
  return successLine || "✅ 日历图已生成";
}

function isUserOriginatedWeixinDirectContext(
  ctx: Pick<FinalizedMsgContext, "ChatType" | "OriginatingChannel" | "Surface" | "Provider">,
): boolean {
  if (!isWeixinDirectContext(ctx)) {
    return false;
  }
  const provider = ctx.Provider?.trim().toLowerCase();
  const surface = ctx.Surface?.trim().toLowerCase();
  return provider === WEIXIN_PROVIDER_ID || surface === WEIXIN_PROVIDER_ID;
}

async function buildDailyReminderJobs(params: {
  ctx: Pick<
    FinalizedMsgContext,
    | "SessionKey"
    | "AccountId"
    | "OriginatingTo"
    | "SenderId"
    | "From"
    | "ChatType"
    | "OriginatingChannel"
    | "Surface"
    | "Provider"
  >;
  cfg: OpenClawConfig;
  env?: NodeJS.ProcessEnv;
  stateDir?: string;
  routing?: ResolvedCalendarRouting;
}): Promise<CronJobCreate[]> {
  const routing =
    params.routing ??
    (await resolveCalendarRouting({
      ctx: params.ctx,
      cfg: params.cfg,
      env: params.env,
      stateDir: params.stateDir,
    }));
  if (!routing?.reminderSessionKey) {
    return [];
  }
  const base = {
    description: REMINDER_DESCRIPTION,
    enabled: true,
    sessionTarget: "main" as const,
    wakeMode: "now" as const,
    sessionKey: routing.reminderSessionKey,
  };
  return [
    {
      ...base,
      name: `${REMINDER_JOB_NAME_PREFIX}:${routing.reminderScopeKey}:today-0700`,
      deleteAfterRun: false,
      schedule: { kind: "cron", expr: "0 7 * * *", tz: REMINDER_TIMEZONE, staggerMs: 0 },
      payload: { kind: "systemEvent", text: buildReminderDigestPrompt(0) },
    },
    {
      ...base,
      name: `${REMINDER_JOB_NAME_PREFIX}:${routing.reminderScopeKey}:tomorrow-2200`,
      deleteAfterRun: false,
      schedule: { kind: "cron", expr: "0 22 * * *", tz: REMINDER_TIMEZONE, staggerMs: 0 },
      payload: { kind: "systemEvent", text: buildReminderDigestPrompt(1) },
    },
  ];
}

function buildManagedReminderNamePrefixes(scopeKey: string): string[] {
  return [
    `${REMINDER_JOB_NAME_PREFIX}:${scopeKey}:`,
    `${EVENT_REMINDER_JOB_NAME_PREFIX}:${scopeKey}:`,
  ];
}

function resolveSmartCalendarEventsDir(calendarHome: string): string {
  return path.join(calendarHome, "data", "events");
}

async function listSmartCalendarEventFiles(dir: string): Promise<string[]> {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }

  const files: string[] = [];
  const sortedEntries = [...entries].toSorted((left, right) => left.name.localeCompare(right.name));
  for (const entry of sortedEntries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listSmartCalendarEventFiles(fullPath)));
      continue;
    }
    if (entry.isFile() && entry.name.endsWith(".md")) {
      files.push(fullPath);
    }
  }
  return files;
}

function buildFallbackReminderEventId(event: SmartCalendarEventPayload): string {
  return `evt_fallback_${Buffer.from(`${event.date}|${event.time}|${event.title}`, "utf8")
    .toString("base64url")
    .slice(0, 24)}`;
}

function normalizeSmartCalendarReminderEvent(value: unknown): SmartCalendarReminderEvent | null {
  const normalized = normalizeSmartCalendarEvent(value);
  if (!normalized) {
    return null;
  }
  return {
    ...normalized,
    id: normalized.id ?? buildFallbackReminderEventId(normalized),
  };
}

async function loadSmartCalendarReminderEvents(
  calendarHome: string,
): Promise<SmartCalendarReminderEvent[]> {
  const files = await listSmartCalendarEventFiles(resolveSmartCalendarEventsDir(calendarHome));
  const events: SmartCalendarReminderEvent[] = [];
  for (const filePath of files) {
    let raw = "";
    try {
      raw = await fs.readFile(filePath, "utf8");
    } catch {
      continue;
    }
    const frontmatter = parseFrontmatterBlock(raw);
    if (!frontmatter.events) {
      continue;
    }

    let parsedEvents: unknown;
    try {
      parsedEvents = JSON.parse(frontmatter.events);
    } catch {
      continue;
    }
    if (!Array.isArray(parsedEvents)) {
      continue;
    }

    for (const event of parsedEvents) {
      const normalized = normalizeSmartCalendarReminderEvent(event);
      if (normalized) {
        events.push(normalized);
      }
    }
  }

  return events.toSorted((left, right) => {
    const dateCompare = left.date.localeCompare(right.date);
    if (dateCompare !== 0) {
      return dateCompare;
    }
    const timeCompare = left.time.localeCompare(right.time);
    if (timeCompare !== 0) {
      return timeCompare;
    }
    const titleCompare = left.title.localeCompare(right.title);
    if (titleCompare !== 0) {
      return titleCompare;
    }
    return left.id.localeCompare(right.id);
  });
}

function buildEventReminderPrompt(event: SmartCalendarReminderEvent): string {
  const parts = [`请直接提醒用户：1 小时后有《${event.title}》。`];
  if (event.location) {
    parts.push(`地点：${event.location}。`);
  }
  if (event.participants.length > 0) {
    parts.push(`相关人：${event.participants.join("、")}。`);
  }
  const notes = collapseWhitespace(event.notes);
  if (notes) {
    const clipped = notes.length > 120 ? `${notes.slice(0, 117)}...` : notes;
    parts.push(`备注：${clipped}。`);
  }
  return parts.join(" ");
}

function resolveEventReminderAt(event: SmartCalendarReminderEvent, nowMs: number): string | null {
  const dateMatch = event.date.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const timeMatch = event.time.match(/^(\d{1,2}):(\d{2})/);
  if (!dateMatch || !timeMatch) {
    return null;
  }
  const eventAtMs = Date.parse(
    `${dateMatch[1]}-${dateMatch[2]}-${dateMatch[3]}T${timeMatch[1].padStart(2, "0")}:${timeMatch[2]}:00+08:00`,
  );
  if (!Number.isFinite(eventAtMs)) {
    return null;
  }
  const reminderAtMs = eventAtMs - EVENT_REMINDER_LEAD_MS;
  if (reminderAtMs <= nowMs) {
    return null;
  }
  return new Date(reminderAtMs).toISOString();
}

async function buildEventReminderJobs(params: {
  routing: ResolvedCalendarRouting;
  nowMs: number;
}): Promise<CronJobCreate[]> {
  const events = await loadSmartCalendarReminderEvents(params.routing.calendarHome);
  const base = {
    description: EVENT_REMINDER_DESCRIPTION,
    enabled: true,
    deleteAfterRun: true,
    sessionTarget: "main" as const,
    wakeMode: "now" as const,
    sessionKey: params.routing.reminderSessionKey,
  };
  const jobsByName = new Map<string, CronJobCreate>();

  for (const event of events) {
    const at = resolveEventReminderAt(event, params.nowMs);
    if (!at) {
      continue;
    }
    const name = `${EVENT_REMINDER_JOB_NAME_PREFIX}:${params.routing.reminderScopeKey}:${event.id}`;
    jobsByName.set(name, {
      ...base,
      name,
      schedule: { kind: "at", at },
      payload: {
        kind: "systemEvent",
        text: buildEventReminderPrompt(event),
      },
    });
  }

  return [...jobsByName.values()];
}

async function buildManagedReminderSyncPlan(params: {
  ctx: Pick<
    FinalizedMsgContext,
    | "SessionKey"
    | "AccountId"
    | "OriginatingTo"
    | "SenderId"
    | "From"
    | "ChatType"
    | "OriginatingChannel"
    | "Surface"
    | "Provider"
  >;
  cfg: OpenClawConfig;
  env?: NodeJS.ProcessEnv;
  stateDir?: string;
  routing?: ResolvedCalendarRouting;
  nowMs?: number;
}): Promise<ManagedReminderSyncPlan> {
  const routing =
    params.routing ??
    (await resolveCalendarRouting({
      ctx: params.ctx,
      cfg: params.cfg,
      env: params.env,
      stateDir: params.stateDir,
    }));
  if (!routing?.reminderSessionKey) {
    return {
      jobs: [],
      managedNamePrefixes: [],
    };
  }

  const dailyJobs = await buildDailyReminderJobs({
    ctx: params.ctx,
    cfg: params.cfg,
    env: params.env,
    stateDir: params.stateDir,
    routing,
  });
  const eventJobs = await buildEventReminderJobs({
    routing,
    nowMs: params.nowMs ?? Date.now(),
  });

  return {
    jobs: [...dailyJobs, ...eventJobs],
    managedNamePrefixes: buildManagedReminderNamePrefixes(routing.reminderScopeKey),
  };
}

function isEquivalentReminderJob(job: CronJob, spec: CronJobCreate): boolean {
  if (
    job.name !== spec.name ||
    job.description !== spec.description ||
    job.enabled !== spec.enabled ||
    job.sessionTarget !== spec.sessionTarget ||
    job.wakeMode !== spec.wakeMode ||
    job.sessionKey !== spec.sessionKey ||
    job.deleteAfterRun !== spec.deleteAfterRun ||
    job.payload.kind !== "systemEvent" ||
    spec.payload.kind !== "systemEvent" ||
    job.payload.text !== spec.payload.text ||
    Boolean(job.delivery)
  ) {
    return false;
  }

  if (job.schedule.kind === "cron" && spec.schedule.kind === "cron") {
    return (
      job.schedule.expr === spec.schedule.expr &&
      job.schedule.tz === spec.schedule.tz &&
      (job.schedule.staggerMs ?? 0) === (spec.schedule.staggerMs ?? 0)
    );
  }

  if (job.schedule.kind === "at" && spec.schedule.kind === "at") {
    return job.schedule.at === spec.schedule.at;
  }

  return false;
}

async function dispatchGatewayReminderSync(
  plan: ManagedReminderSyncPlan,
  dispatchGateway: <T>(method: string, params: Record<string, unknown>) => Promise<T>,
): Promise<boolean> {
  const desiredNames = new Set(plan.jobs.map((job) => job.name));
  const listed = await dispatchGateway<{ jobs?: CronJob[] }>("cron.list", {
    includeDisabled: true,
  });
  const existingJobs = Array.isArray(listed?.jobs) ? listed.jobs : [];
  let changed = false;

  const staleManagedJobs = existingJobs.filter(
    (job) =>
      typeof job.name === "string" &&
      plan.managedNamePrefixes.some((prefix) => job.name.startsWith(prefix)) &&
      !desiredNames.has(job.name),
  );
  for (const job of staleManagedJobs) {
    await dispatchGateway("cron.remove", { id: job.id });
    changed = true;
  }

  for (const spec of plan.jobs) {
    const matching = existingJobs.filter((job) => job.name === spec.name);
    const equivalent = matching.find((job) => isEquivalentReminderJob(job, spec));
    const stale = equivalent ? matching.filter((job) => job.id !== equivalent.id) : matching;

    for (const job of stale) {
      await dispatchGateway("cron.remove", { id: job.id });
      changed = true;
    }

    if (!equivalent) {
      await dispatchGateway("cron.add", spec);
      changed = true;
    }
  }

  return changed;
}

function buildFallbackCronState(storePath: string, nowMs: () => number) {
  return createCronServiceState({
    nowMs,
    log: {
      debug: () => undefined,
      info: () => undefined,
      warn: () => undefined,
      error: () => undefined,
    },
    storePath,
    cronEnabled: true,
    defaultAgentId: "main",
    enqueueSystemEvent: () => undefined,
    requestHeartbeatNow: () => undefined,
    runIsolatedAgentJob: async () => ({
      status: "skipped",
      summary: "bundled-skill-fastpass-fallback",
    }),
  });
}

async function fallbackReminderStoreSync(
  plan: ManagedReminderSyncPlan,
  storePath: string,
  nowMs: () => number,
): Promise<boolean> {
  const store = await loadCronStore(storePath);
  const state = buildFallbackCronState(storePath, nowMs);
  let changed = false;

  const desiredNames = new Set(plan.jobs.map((job) => job.name));
  const nextManagedFilteredJobs = store.jobs.filter(
    (job) =>
      !plan.managedNamePrefixes.some((prefix) => job.name.startsWith(prefix)) ||
      desiredNames.has(job.name),
  );
  if (nextManagedFilteredJobs.length !== store.jobs.length) {
    store.jobs = nextManagedFilteredJobs;
    changed = true;
  }

  for (const spec of plan.jobs) {
    const matching = store.jobs.filter((job) => job.name === spec.name);
    const equivalent = matching.find((job) => isEquivalentReminderJob(job, spec));
    const keptIds = equivalent ? new Set([equivalent.id]) : new Set<string>();
    const nextJobs = store.jobs.filter((job) => job.name !== spec.name || keptIds.has(job.id));
    if (nextJobs.length !== store.jobs.length) {
      store.jobs = nextJobs;
      changed = true;
    }
    if (!equivalent) {
      store.jobs.push(createJob(state, spec));
      changed = true;
    }
  }

  if (changed) {
    await saveCronStore(storePath, store);
  }
  return changed;
}

async function syncWeixinDailyReminderJobs(
  params: {
    ctx: Pick<
      FinalizedMsgContext,
      | "SessionKey"
      | "AccountId"
      | "OriginatingTo"
      | "SenderId"
      | "From"
      | "ChatType"
      | "OriginatingChannel"
      | "Surface"
      | "Provider"
    >;
    cfg: OpenClawConfig;
    routing?: ResolvedCalendarRouting;
  },
  deps: Pick<CalendarCliDeps, "cronStorePath" | "nowMs" | "dispatchGateway" | "env" | "stateDir">,
): Promise<void> {
  const plan = await buildManagedReminderSyncPlan({
    ctx: params.ctx,
    cfg: params.cfg,
    routing: params.routing,
    env: deps.env,
    stateDir: deps.stateDir,
    nowMs: deps.nowMs?.() ?? Date.now(),
  });
  if (plan.jobs.length === 0) {
    return;
  }

  const dispatchGateway =
    deps.dispatchGateway ??
    (await loadGatewayInternalDispatchRuntime()
      .then((mod) => {
        return <T>(method: string, gatewayParams: Record<string, unknown>) =>
          mod.dispatchInternalGatewayMethod<T>(method, gatewayParams, {
            syntheticScopes: ["admin"],
          });
      })
      .catch(() => undefined));

  if (dispatchGateway) {
    try {
      await dispatchGatewayReminderSync(plan, dispatchGateway);
      return;
    } catch (error) {
      logVerbose(
        `bundled-skill-fastpass: gateway reminder sync failed, falling back to store sync: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  const cfg = params.cfg ?? loadConfig();
  const storePath = resolveCronStorePath(deps.cronStorePath ?? cfg.cron?.store);
  await fallbackReminderStoreSync(plan, storePath, deps.nowMs ?? (() => Date.now()));
}

export async function tryHandleBundledSkillFastpass(
  params: {
    ctx: FinalizedMsgContext;
    cfg?: OpenClawConfig;
  },
  deps: CalendarCliDeps = {},
): Promise<BundledSkillFastpassResult> {
  try {
    const { ctx } = params;
    const cfg = params.cfg ?? loadConfig();
    const stateDir = deps.stateDir ?? resolveStateDir(deps.env ?? process.env);
    const reminderReferenceNowMs =
      resolveCronReminderReferenceNowMs(ctx) ?? deps.nowMs?.() ?? Date.now();
    const rawSourceText = resolveSourceText(ctx);
    const sourceText =
      ctx.Provider === "cron-event"
        ? expandCronReminderAbsoluteDate(rawSourceText, reminderReferenceNowMs)
        : rawSourceText;
    const intent = resolveCalendarIntent(sourceText);
    if (!intent) {
      const locationUpdate = parseExplicitLocationUpdate(sourceText, deps.nowMs?.() ?? Date.now());
      if (!locationUpdate) {
        return { handled: false };
      }

      const profileKey = resolveLocationProfileKey({ ctx, cfg });
      if (!profileKey) {
        return { handled: false };
      }

      const profile = await loadLocationProfile({
        stateDir,
        profileKey,
      });
      const updatedAt = deps.nowMs?.() ?? Date.now();
      if (locationUpdate.kind === "default") {
        profile.defaultLocation = locationUpdate.location;
        profile.updatedAt = updatedAt;
      } else {
        profile.overrides = [
          ...profile.overrides.filter(
            (entry) =>
              !(
                entry.location === locationUpdate.location &&
                entry.startDate === locationUpdate.startDate &&
                entry.endDate === locationUpdate.endDate
              ),
          ),
          {
            startDate: locationUpdate.startDate,
            endDate: locationUpdate.endDate,
            location: locationUpdate.location,
            source: "explicit",
            updatedAt,
          },
        ].toSorted((left, right) => left.updatedAt - right.updatedAt);
        profile.updatedAt = updatedAt;
      }
      await saveLocationProfile({
        stateDir,
        profileKey,
        profile,
      });

      return {
        handled: true,
        payload: {
          text:
            locationUpdate.kind === "default"
              ? `已更新默认城市为${locationUpdate.location}，后续日程提醒会带当地天气。`
              : `已记录，${locationUpdate.startDate} 到 ${locationUpdate.endDate} 按${locationUpdate.location}天气提醒，结束后恢复默认城市。`,
        },
        reason: "bundled_skill_fastpass_location_update",
      };
    }

    const calendarRouting = await resolveCalendarRouting({
      ctx,
      cfg,
      env: deps.env,
      stateDir,
    });
    if (!calendarRouting) {
      return { handled: false };
    }
    const calendarHome = calendarRouting.calendarHome;

    const { args, addSpecs, view, responseMode } = buildCalendarCliArgs(intent, sourceText, ctx);
    const queryText =
      intent === "add"
        ? undefined
        : collapseWhitespace(stripIntentPrefix(sourceText, intent) || sourceText);
    const queryParticipants = queryText ? extractWeixinScheduleParticipants(queryText) : [];
    const execFile = deps.execFile ?? execFileUtf8;
    const calendarScriptPath = deps.calendarScriptPath ?? resolveCalendarScriptPath();
    const env = {
      ...process.env,
      ...deps.env,
      SMART_CALENDAR_HOME: calendarHome,
    };

    if (isUserOriginatedWeixinDirectContext(ctx)) {
      try {
        await writeCalendarOwnerMetadata(calendarHome, ctx);
      } catch (error) {
        logVerbose(
          `bundled-skill-fastpass: failed to write calendar owner metadata for ${calendarHome}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }

    const runCalendarCli = async (cliArgs: string[], options?: { json?: boolean }) => {
      const finalArgs =
        options?.json && !cliArgs.includes("--json") ? [...cliArgs, "--json"] : [...cliArgs];
      logVerbose(
        `bundled-skill-fastpass: running calendar CLI home=${calendarHome} args=${JSON.stringify(finalArgs)}`,
      );
      return execFile("bash", [calendarScriptPath, ...finalArgs], {
        env,
        maxBuffer: 8 * 1024 * 1024,
      });
    };

    const syncReminderJobs = async () => {
      try {
        await syncWeixinDailyReminderJobs(
          {
            ctx,
            cfg,
            routing: calendarRouting,
          },
          deps,
        );
      } catch (error) {
        logVerbose(
          `bundled-skill-fastpass: failed to sync reminder jobs: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    };

    if (intent === "add") {
      const specs = addSpecs?.length ? addSpecs : [buildAddCommandSpec(sourceText, ctx)];
      let lastStdout = "";
      for (const spec of specs) {
        const addResult = await runCalendarCli(spec.args);
        if (
          addResult.code !== 0 ||
          looksLikeCalendarCliFailureSignal(addResult.stdout, addResult.stderr)
        ) {
          return { handled: false };
        }
        lastStdout = addResult.stdout;
      }

      await syncReminderJobs();

      return {
        handled: true,
        payload: {
          text: buildAddSuccessText(specs, lastStdout),
        },
        reason: "bundled_skill_fastpass_calendar_add",
      };
    }

    const result = await runCalendarCli(args ?? [], {
      json: intent === "show" || intent === "render",
    });

    if (result.code !== 0 || looksLikeCalendarCliFailureSignal(result.stdout, result.stderr)) {
      return { handled: false };
    }

    await syncReminderJobs();

    if (intent === "render") {
      const renderPayload = parseSmartCalendarRenderPayload(result.stdout);
      if (!renderPayload) {
        return { handled: false };
      }
      const mediaUrl = renderPayload.outputPath?.trim()
        ? path.isAbsolute(renderPayload.outputPath)
          ? renderPayload.outputPath
          : path.resolve(calendarHome, renderPayload.outputPath)
        : resolveRenderMediaPath(calendarHome, view ?? "week", result.stdout);
      return {
        handled: true,
        payload: {
          text: sanitizeRenderReplyText(result.stdout),
          mediaUrl,
        },
        reason: "bundled_skill_fastpass_calendar_render",
      };
    }

    const showPayload = intent === "show" ? parseSmartCalendarShowPayload(result.stdout) : null;
    if (intent === "show" && !showPayload) {
      return { handled: false };
    }
    const showTextBase =
      intent === "show" && showPayload
        ? buildCalendarTextSummary({
            events: showPayload.events,
            startDate: showPayload.query.startDate,
            endDate: showPayload.query.endDate,
          })
        : extractUserVisibleCliText(result.stdout) || "📅 日程查询完成";
    const showText =
      intent === "show" && showPayload
        ? await maybeAppendWeatherSummary({
            baseText: showTextBase,
            showPayload,
            profileKey: calendarRouting.profileKey,
            stateDir,
            deps,
          })
        : showTextBase;

    if (intent === "show" && responseMode !== "text") {
      const renderSpec = buildRenderArgs(queryText ?? sourceText, queryParticipants);
      const renderResult = await runCalendarCli(renderSpec.args, { json: true });
      if (
        renderResult.code !== 0 ||
        looksLikeCalendarCliFailureSignal(renderResult.stdout, renderResult.stderr)
      ) {
        return { handled: false };
      }
      const renderPayload = parseSmartCalendarRenderPayload(renderResult.stdout);
      if (!renderPayload) {
        return { handled: false };
      }
      const mediaUrl = renderPayload.outputPath?.trim()
        ? path.isAbsolute(renderPayload.outputPath)
          ? renderPayload.outputPath
          : path.resolve(calendarHome, renderPayload.outputPath)
        : resolveRenderMediaPath(calendarHome, renderSpec.view, renderResult.stdout);
      return {
        handled: true,
        payload: {
          text: showText,
          mediaUrl,
        },
        reason:
          responseMode === "both"
            ? "bundled_skill_fastpass_calendar_show_render"
            : "bundled_skill_fastpass_calendar_render",
      };
    }

    return {
      handled: true,
      payload: {
        text: showText,
      },
      reason: "bundled_skill_fastpass_calendar_show",
    };
  } catch (error) {
    logVerbose(
      `bundled-skill-fastpass: failed, falling back to LLM: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return { handled: false };
  }
}
