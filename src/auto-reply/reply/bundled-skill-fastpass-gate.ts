import type { MsgContext } from "../templating.js";

const CALENDAR_NOUN_RE =
  /(?:日程|日历|行程|安排|会议|提醒|calendar|schedule|agenda|event|todo)/i;
const CALENDAR_ADD_ACTION_RE =
  /(?:添加|新增|加个|加一下|安排一下|安排下|安排个|创建|记下|记个|记一下|帮我记|提醒我|设个提醒|设提醒|排个|排一下|放到日程)/i;
const CALENDAR_SHOW_ACTION_RE =
  /(?:查看|看下|看看|查下|查询|列出|显示|发我|告诉我|给我|看一眼|过一下|show|list|view)/i;
const CALENDAR_IMAGE_RE =
  /(?:发图|发图片|发个图|发张图|生成图|生成图片|日历图|日程图|安排图|render|image|png|截图)/i;
const CALENDAR_TIME_RE =
  /(?:今天|明天|后天|大后天|今晚|今早|今上午|今下午|下周|下星期|下一周|下一星期|上周|上星期|上一周|上一星期|这周|本周|本星期|这星期|一周|本月|这个月|下个月|周[一二三四五六日天]|星期[一二三四五六日天]|\d{4}[-/年]\d{1,2}(?:[-/月]\d{1,2}[日号]?)?|\d{1,2}月\d{1,2}[号日]?|\d{1,2}:\d{2}|\d{1,2}点半?|\d{1,2}时)/i;
const CALENDAR_TROUBLESHOOTING_RE =
  /(?:怎么回事|为什么|为何|异常|错误|不对|发错|没发|没有发|没准时|不准时|没收到|没有天气|日期不对|查日志|排查|误识别|怎么没|怎么又)/i;
const LOCATION_UPDATE_RE =
  /(?:我(?:现在|目前)(?:人在|在)|我人(?:在)?|我已经到(?:了)?|我到(?:了)?|位置(?:改成|更新为|换到)|当前城市(?:改成|更新为|是)|换城市了(?:现在)?(?:在|到)?|(?:未来|接下来|之后|后面|后续)[零一二两三四五六七八九十百〇\d]+\s*(?:天|日)[^，。；;\n]{0,20}?(?:在|去|到|前往|飞往|住在|待在|换到|换去))/i;

export type BundledSkillFastpassGateContext = Pick<
  MsgContext,
  | "Provider"
  | "Surface"
  | "OriginatingChannel"
  | "ChatType"
  | "BodyForCommands"
  | "CommandBody"
  | "RawBody"
  | "Body"
>;

function resolveCandidateText(ctx: Pick<MsgContext, "BodyForCommands" | "CommandBody" | "RawBody" | "Body">): string {
  return (
    [ctx.BodyForCommands, ctx.CommandBody, ctx.RawBody, ctx.Body].find(
      (value) => typeof value === "string" && value.trim().length > 0,
    ) ?? ""
  )
    .replace(/\s+/g, " ")
    .trim();
}

export function shouldUseBundledSkillFastpass(ctx: BundledSkillFastpassGateContext): boolean {
  const channels = [ctx.Provider, ctx.Surface, ctx.OriginatingChannel]
    .map((value) => value?.trim().toLowerCase())
    .filter(Boolean);
  if (channels.includes("cron-event")) {
    return true;
  }

  const chatType = ctx.ChatType?.trim().toLowerCase();
  const isDirectWecomLike =
    (!chatType || chatType === "direct") &&
    (channels.includes("openclaw-weixin") || channels.includes("wecom"));
  if (!isDirectWecomLike) {
    return false;
  }

  const message = resolveCandidateText(ctx);
  if (!message) {
    return false;
  }
  if (CALENDAR_TROUBLESHOOTING_RE.test(message)) {
    return false;
  }
  if (LOCATION_UPDATE_RE.test(message)) {
    return true;
  }

  const hasCalendarNoun = CALENDAR_NOUN_RE.test(message);
  const hasCalendarTime = CALENDAR_TIME_RE.test(message);
  const hasCalendarImage = CALENDAR_IMAGE_RE.test(message);

  if (CALENDAR_ADD_ACTION_RE.test(message) && (hasCalendarNoun || hasCalendarTime)) {
    return true;
  }
  if (CALENDAR_SHOW_ACTION_RE.test(message) && (hasCalendarNoun || hasCalendarTime || hasCalendarImage)) {
    return true;
  }
  if (hasCalendarImage && hasCalendarNoun) {
    return true;
  }

  return false;
}
