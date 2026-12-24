import { calculateDayMetrics } from './calculation.ts';
import { formatMinutesClock, toJstHHMM } from './time.ts';
import {
  ANOMALY_LABELS,
  EMPLOYMENT_TYPE_LABELS,
  LEAVE_TYPE_LABELS,
  STAFF_ROLE_LABELS,
  WORK_STATUS_LABELS,
  type AttendanceRecord,
  type ClinicSettings,
  type IsoDate,
  type IsoTimestamp,
  type MonthlyStaffSummary,
  type Staff,
  type YearMonth,
} from './types.ts';

const UTF8_BOM = '\uFEFF';

function escapeCsvCell(value: string | number): string {
  const text = String(value);
  if (text.includes('"') || text.includes(',') || text.includes('\n') || text.includes('\r')) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

function toCsvLine(cells: readonly (string | number)[]): string {
  return cells.map(escapeCsvCell).join(',');
}

export function buildMonthlySummaryCsv(
  summaries: readonly MonthlyStaffSummary[],
  yearMonth: YearMonth,
): string {
  const header = toCsvLine([
    '対象月',
    'スタッフ番号',
    '氏名',
    '職種',
    '雇用形態',
    '出勤日数',
    '実労働時間(HH:MM)',
    '実労働時間(分)',
    '所定内時間(HH:MM)',
    '残業時間(HH:MM)',
    '残業時間(分)',
    '休憩時間(HH:MM)',
    '有給日数',
    '欠勤日数',
    '要確認件数',
  ]);

  const rows = summaries.map((summary) =>
    toCsvLine([
      yearMonth,
      summary.staff.staffCode,
      summary.staff.name,
      STAFF_ROLE_LABELS[summary.staff.role],
      EMPLOYMENT_TYPE_LABELS[summary.staff.employmentType],
      summary.workDays,
      formatMinutesClock(summary.totalWorkMinutes),
      summary.totalWorkMinutes,
      formatMinutesClock(summary.totalRegularMinutes),
      formatMinutesClock(summary.totalOvertimeMinutes),
      summary.totalOvertimeMinutes,
      formatMinutesClock(summary.totalBreakMinutes),
      summary.paidLeaveDays,
      summary.absenceDays,
      summary.anomalyCount,
    ]),
  );

  return `${UTF8_BOM}${[header, ...rows].join('\r\n')}\r\n`;
}

export function buildDailyDetailCsv(
  records: readonly AttendanceRecord[],
  staffMap: ReadonlyMap<string, Staff>,
  settings: ClinicSettings,
  referenceDate: IsoDate,
  now: IsoTimestamp,
): string {
  const header = toCsvLine([
    '日付',
    'スタッフ番号',
    '氏名',
    '職種',
    '状態',
    '出勤時刻',
    '退勤時刻',
    '休憩時間(分)',
    '休憩回数',
    '実労働時間(HH:MM)',
    '所定内時間(分)',
    '残業時間(分)',
    'アラート',
    '備考',
  ]);

  const rows = records.map((record) => {
    const staff = staffMap.get(record.staffId);
    const metrics = calculateDayMetrics(record, settings, referenceDate, now);
    const { status } = record;
    const statusLabel =
      status.kind === 'leave' ? LEAVE_TYPE_LABELS[status.leaveType] : WORK_STATUS_LABELS[status.kind];
    const clockIn = status.kind === 'not_started' || status.kind === 'leave' ? '' : toJstHHMM(status.clockInAt);
    const clockOut = status.kind === 'clocked_out' ? toJstHHMM(status.clockOutAt) : '';
    const noteText = status.kind === 'leave' ? status.note || record.note : record.note;
    const anomalyText = metrics.anomalies.map((kind) => ANOMALY_LABELS[kind]).join(' / ');

    return toCsvLine([
      record.workDate,
      staff?.staffCode ?? '',
      staff?.name ?? '',
      staff ? STAFF_ROLE_LABELS[staff.role] : '',
      statusLabel,
      clockIn,
      clockOut,
      metrics.breakMinutes,
      metrics.breakCount,
      formatMinutesClock(metrics.workMinutes),
      metrics.regularMinutes,
      metrics.overtimeMinutes,
      anomalyText,
      noteText,
    ]);
  });

  return `${UTF8_BOM}${[header, ...rows].join('\r\n')}\r\n`;
}
