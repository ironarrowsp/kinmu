import type { IsoDate, IsoTimestamp, TimeHHMM, YearMonth } from './types.ts';

const JST_OFFSET_MINUTES = 9 * 60;
const JST_OFFSET_MS = JST_OFFSET_MINUTES * 60 * 1000;

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

export function isIsoDateString(value: string): value is IsoDate {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = Date.parse(`${value}T00:00:00Z`);
  if (Number.isNaN(parsed)) return false;
  const date = new Date(parsed);
  return (
    date.getUTCFullYear() === Number(value.slice(0, 4)) &&
    date.getUTCMonth() + 1 === Number(value.slice(5, 7)) &&
    date.getUTCDate() === Number(value.slice(8, 10))
  );
}

export function isTimeHHMMString(value: string): value is TimeHHMM {
  if (!/^\d{2}:\d{2}$/.test(value)) return false;
  const hour = Number(value.slice(0, 2));
  const minute = Number(value.slice(3, 5));
  return hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59;
}

export function isYearMonthString(value: string): value is YearMonth {
  if (!/^\d{4}-\d{2}$/.test(value)) return false;
  const month = Number(value.slice(5, 7));
  return month >= 1 && month <= 12;
}

export function isIsoTimestampString(value: string): value is IsoTimestamp {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.test(value)) {
    return false;
  }
  return !Number.isNaN(Date.parse(value));
}

function toJstParts(iso: IsoTimestamp): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  weekday: number;
} {
  const shifted = new Date(Date.parse(iso) + JST_OFFSET_MS);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
    weekday: shifted.getUTCDay(),
  };
}

export function toJstDate(iso: IsoTimestamp): IsoDate {
  const { year, month, day } = toJstParts(iso);
  return `${year}-${pad2(month)}-${pad2(day)}` as IsoDate;
}

export function toJstHHMM(iso: IsoTimestamp): TimeHHMM {
  const { hour, minute } = toJstParts(iso);
  return `${pad2(hour)}:${pad2(minute)}` as TimeHHMM;
}

export function toJstYearMonth(date: IsoDate): YearMonth {
  return date.slice(0, 7) as YearMonth;
}

export function fromJstDateAndTime(date: IsoDate, hhmm: TimeHHMM): IsoTimestamp {
  const iso = `${date}T${hhmm}:00+09:00`;
  return new Date(Date.parse(iso)).toISOString() as IsoTimestamp;
}

export function diffMinutes(start: IsoTimestamp, end: IsoTimestamp): number {
  const deltaMs = Date.parse(end) - Date.parse(start);
  return Math.floor(deltaMs / 60_000);
}

export function formatMinutesJa(minutes: number): string {
  const safe = Math.max(0, Math.round(minutes));
  const hours = Math.floor(safe / 60);
  const mins = safe % 60;
  if (hours === 0) return `${mins}分`;
  if (mins === 0) return `${hours}時間`;
  return `${hours}時間${mins}分`;
}

export function formatMinutesClock(minutes: number): string {
  const safe = Math.max(0, Math.round(minutes));
  const hours = Math.floor(safe / 60);
  const mins = safe % 60;
  return `${hours}:${pad2(mins)}`;
}

const WEEKDAY_JA = ['日', '月', '火', '水', '木', '金', '土'] as const;

export function getJstWeekdayLabel(date: IsoDate): string {
  const weekday = new Date(Date.parse(`${date}T00:00:00Z`)).getUTCDay();
  return WEEKDAY_JA[weekday] ?? '';
}

export function getJstWeekdayIndex(date: IsoDate): number {
  return new Date(Date.parse(`${date}T00:00:00Z`)).getUTCDay();
}

export function shiftYearMonth(yearMonth: YearMonth, deltaMonths: number): YearMonth {
  const year = Number(yearMonth.slice(0, 4));
  const month = Number(yearMonth.slice(5, 7));
  const date = new Date(Date.UTC(year, month - 1 + deltaMonths, 1));
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}` as YearMonth;
}

export function formatDateShortJa(date: IsoDate): string {
  const month = Number(date.slice(5, 7));
  const day = Number(date.slice(8, 10));
  return `${month}/${day}(${getJstWeekdayLabel(date)})`;
}

export function formatYearMonthJa(yearMonth: YearMonth): string {
  const year = Number(yearMonth.slice(0, 4));
  const month = Number(yearMonth.slice(5, 7));
  return `${year}年${month}月`;
}

export function diffCalendarDays(from: IsoDate, to: IsoDate): number {
  const fromMs = Date.parse(`${from}T00:00:00Z`);
  const toMs = Date.parse(`${to}T00:00:00Z`);
  return Math.round((toMs - fromMs) / 86_400_000);
}

export function addCalendarDays(date: IsoDate, days: number): IsoDate {
  const nextMs = Date.parse(`${date}T00:00:00Z`) + days * 86_400_000;
  return new Date(nextMs).toISOString().slice(0, 10) as IsoDate;
}
