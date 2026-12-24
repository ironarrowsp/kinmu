import { diffMinutes } from './time.ts';
import type {
  AnomalyKind,
  AttendanceMetrics,
  AttendanceRecord,
  ClinicSettings,
  CompletedBreak,
  IsoDate,
  IsoTimestamp,
  MonthlyStaffSummary,
  Staff,
  YearMonth,
} from './types.ts';

function sumBreakMinutes(breaks: readonly CompletedBreak[]): number {
  let total = 0;
  for (const item of breaks) {
    total += Math.max(0, diffMinutes(item.startAt, item.endAt));
  }
  return total;
}

export function isActionableAnomaly(kind: AnomalyKind): boolean {
  return kind !== 'overtime';
}

export function calculateDayMetrics(
  record: AttendanceRecord,
  settings: ClinicSettings,
  referenceDate: IsoDate,
  now: IsoTimestamp,
): AttendanceMetrics {
  const { status } = record;
  switch (status.kind) {
    case 'not_started':
    case 'leave':
      return {
        totalSpanMinutes: 0,
        breakMinutes: 0,
        breakCount: 0,
        workMinutes: 0,
        regularMinutes: 0,
        overtimeMinutes: 0,
        anomalies: [],
      };

    case 'working': {
      const breakMinutes = sumBreakMinutes(status.completedBreaks);
      const breakCount = status.completedBreaks.length;
      if (record.workDate < referenceDate) {
        return {
          totalSpanMinutes: 0,
          breakMinutes,
          breakCount,
          workMinutes: 0,
          regularMinutes: 0,
          overtimeMinutes: 0,
          anomalies: ['missing_clock_out'],
        };
      }
      const totalSpanMinutes = Math.max(0, diffMinutes(status.clockInAt, now));
      const workMinutes = Math.max(0, totalSpanMinutes - breakMinutes);
      const regularMinutes = Math.min(workMinutes, settings.dailyOvertimeThresholdMinutes);
      const overtimeMinutes = Math.max(0, workMinutes - settings.dailyOvertimeThresholdMinutes);
      const anomalies: AnomalyKind[] = overtimeMinutes > 0 ? ['overtime'] : [];
      return {
        totalSpanMinutes,
        breakMinutes,
        breakCount,
        workMinutes,
        regularMinutes,
        overtimeMinutes,
        anomalies,
      };
    }

    case 'on_break': {
      const completedBreakMinutes = sumBreakMinutes(status.completedBreaks);
      const breakCount = status.completedBreaks.length + 1;
      if (record.workDate < referenceDate) {
        return {
          totalSpanMinutes: 0,
          breakMinutes: completedBreakMinutes,
          breakCount,
          workMinutes: 0,
          regularMinutes: 0,
          overtimeMinutes: 0,
          anomalies: ['unclosed_break'],
        };
      }
      const activeBreakMinutes = Math.max(0, diffMinutes(status.activeBreakStartAt, now));
      const breakMinutes = completedBreakMinutes + activeBreakMinutes;
      const totalSpanMinutes = Math.max(0, diffMinutes(status.clockInAt, now));
      const workMinutes = Math.max(0, totalSpanMinutes - breakMinutes);
      const regularMinutes = Math.min(workMinutes, settings.dailyOvertimeThresholdMinutes);
      const overtimeMinutes = Math.max(0, workMinutes - settings.dailyOvertimeThresholdMinutes);
      const anomalies: AnomalyKind[] = overtimeMinutes > 0 ? ['overtime'] : [];
      return {
        totalSpanMinutes,
        breakMinutes,
        breakCount,
        workMinutes,
        regularMinutes,
        overtimeMinutes,
        anomalies,
      };
    }

    case 'clocked_out': {
      const breakMinutes = sumBreakMinutes(status.completedBreaks);
      const breakCount = status.completedBreaks.length;
      const totalSpanMinutes = Math.max(0, diffMinutes(status.clockInAt, status.clockOutAt));
      const workMinutes = Math.max(0, totalSpanMinutes - breakMinutes);
      const regularMinutes = Math.min(workMinutes, settings.dailyOvertimeThresholdMinutes);
      const overtimeMinutes = Math.max(0, workMinutes - settings.dailyOvertimeThresholdMinutes);
      const anomalies: AnomalyKind[] = [];
      if (
        settings.breakPunchEnabled &&
        ((workMinutes > 480 && breakMinutes < 60) || (workMinutes > 360 && breakMinutes < 45))
      ) {
        anomalies.push('insufficient_break');
      }
      if (overtimeMinutes > 0) {
        anomalies.push('overtime');
      }
      return {
        totalSpanMinutes,
        breakMinutes,
        breakCount,
        workMinutes,
        regularMinutes,
        overtimeMinutes,
        anomalies,
      };
    }

    default: {
      const _exhaustive: never = status;
      return _exhaustive;
    }
  }
}

export function aggregateMonthlySummary(
  staffList: readonly Staff[],
  records: readonly AttendanceRecord[],
  yearMonth: YearMonth,
  settings: ClinicSettings,
  referenceDate: IsoDate,
  now: IsoTimestamp,
): readonly MonthlyStaffSummary[] {
  const recordsByStaff = new Map<string, AttendanceRecord[]>();
  for (const record of records) {
    if (!record.workDate.startsWith(yearMonth)) continue;
    const bucket = recordsByStaff.get(record.staffId);
    if (bucket) {
      bucket.push(record);
    } else {
      recordsByStaff.set(record.staffId, [record]);
    }
  }

  return staffList.map((staff) => {
    const staffRecords = recordsByStaff.get(staff.id) ?? [];
    let workDays = 0;
    let totalWorkMinutes = 0;
    let totalRegularMinutes = 0;
    let totalOvertimeMinutes = 0;
    let totalBreakMinutes = 0;
    let paidLeaveDays = 0;
    let absenceDays = 0;
    let anomalyCount = 0;

    for (const record of staffRecords) {
      const metrics = calculateDayMetrics(record, settings, referenceDate, now);
      if (record.status.kind === 'clocked_out') {
        workDays += 1;
      } else if (record.status.kind === 'leave') {
        if (record.status.leaveType === 'paid_leave') {
          paidLeaveDays += 1;
        } else if (record.status.leaveType === 'half_paid_leave') {
          paidLeaveDays += 0.5;
        } else if (record.status.leaveType === 'absence') {
          absenceDays += 1;
        }
      }
      totalWorkMinutes += metrics.workMinutes;
      totalRegularMinutes += metrics.regularMinutes;
      totalOvertimeMinutes += metrics.overtimeMinutes;
      totalBreakMinutes += metrics.breakMinutes;
      anomalyCount += metrics.anomalies.filter(isActionableAnomaly).length;
    }

    return {
      staff,
      yearMonth,
      workDays,
      totalWorkMinutes,
      totalRegularMinutes,
      totalOvertimeMinutes,
      totalBreakMinutes,
      paidLeaveDays,
      absenceDays,
      anomalyCount,
    };
  });
}
