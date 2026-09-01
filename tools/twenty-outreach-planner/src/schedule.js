export const AMSTERDAM_TIME_ZONE = "Europe/Amsterdam";
export const OUTREACH_LOCAL_HOUR = 9;
export const OUTREACH_LOCAL_MINUTE = 35;
export const MAX_SCHEDULE_DELAY_MS = 2 * 60 * 60 * 1000;

const SUPPORTED_SCHEDULES = new Map([
  ["35 7 * * 1-5", 7],
  ["35 8 * * 1-5", 8],
]);
const WEEKDAYS = new Set(["Mon", "Tue", "Wed", "Thu", "Fri"]);

export class OutreachScheduleError extends Error {
  constructor(code) {
    super(code);
    this.name = "OutreachScheduleError";
    this.code = code;
  }
}

export function resolveScheduledRun({ schedule, now = new Date() }) {
  const utcHour = SUPPORTED_SCHEDULES.get(schedule);
  if (utcHour === undefined) {
    throw new OutreachScheduleError("unsupported_schedule");
  }

  const current = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(current.getTime())) {
    throw new OutreachScheduleError("invalid_now");
  }

  const utcDate = current.toISOString().slice(0, 10);
  const nominal = new Date(
    `${utcDate}T${String(utcHour).padStart(2, "0")}:${OUTREACH_LOCAL_MINUTE}:00.000Z`,
  );
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: AMSTERDAM_TIME_ZONE,
      weekday: "short",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(nominal)
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, part.value]),
  );
  const delayMs = current.getTime() - nominal.getTime();

  const active =
    delayMs >= 0 &&
    delayMs <= MAX_SCHEDULE_DELAY_MS &&
    WEEKDAYS.has(parts.weekday) &&
    Number(parts.hour) === OUTREACH_LOCAL_HOUR &&
    Number(parts.minute) === OUTREACH_LOCAL_MINUTE;

  return {
    active,
    businessDate: active ? `${parts.year}-${parts.month}-${parts.day}` : null,
  };
}
