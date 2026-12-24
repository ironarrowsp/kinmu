import { addCalendarDays, diffCalendarDays } from './time.ts';
import type {
  ClinicSettings,
  IsoDate,
  LeavePrecheckResult,
  LeaveType,
  LeaveWarning,
  ReservationCheckResult,
  Staff,
  StaffId,
} from './types.ts';

export function getPaidLeaveDayCost(leaveType: LeaveType): number {
  if (leaveType === 'paid_leave') return 1;
  if (leaveType === 'half_paid_leave') return 0.5;
  return 0;
}

export function isPaidLeaveType(leaveType: LeaveType): boolean {
  return getPaidLeaveDayCost(leaveType) > 0;
}

export interface EvaluateLeaveRequestParams {
  readonly staff: Staff;
  readonly targetDate: IsoDate;
  readonly leaveType: LeaveType;
  readonly today: IsoDate;
  readonly settings: ClinicSettings;
  readonly activeStaff: readonly Staff[];
  readonly absentStaffIdsOnDate: ReadonlySet<StaffId>;
  readonly availablePaidLeaveBalance: number;
  readonly reservationResult: ReservationCheckResult;
}

export function evaluateLeaveRequest(params: EvaluateLeaveRequestParams): LeavePrecheckResult {
  const {
    staff,
    targetDate,
    leaveType,
    today,
    settings,
    activeStaff,
    absentStaffIdsOnDate,
    availablePaidLeaveBalance,
    reservationResult,
  } = params;

  const daysInAdvance = diffCalendarDays(today, targetDate);
  const earliestEligibleDate = addCalendarDays(today, settings.paidLeaveNoticeDays);
  const requiredBalance = getPaidLeaveDayCost(leaveType);
  const warnings: LeaveWarning[] = [];
  let eligible = true;

  if (isPaidLeaveType(leaveType)) {
    if (daysInAdvance < settings.paidLeaveNoticeDays) {
      eligible = false;
      warnings.push({
        kind: 'insufficient_notice',
        daysInAdvance,
        requiredDays: settings.paidLeaveNoticeDays,
        earliestEligibleDate,
      });
    }
    if (requiredBalance > availablePaidLeaveBalance) {
      eligible = false;
      warnings.push({
        kind: 'insufficient_balance',
        requiredDays: requiredBalance,
        availableBalance: availablePaidLeaveBalance,
      });
    }
  } else if (daysInAdvance < 0) {
    eligible = false;
  }

  if (!reservationResult.ok) {
    warnings.push({
      kind: 'reservation_sync_unavailable',
      message: reservationResult.error,
    });
  } else if (reservationResult.appointments.length > 0) {
    warnings.push({
      kind: 'patient_appointments',
      count: reservationResult.appointments.length,
      appointments: reservationResult.appointments,
    });
  }

  const absentWithSelf = new Set(absentStaffIdsOnDate);
  absentWithSelf.add(staff.id);

  const absentStaffNames = activeStaff
    .filter((member) => absentStaffIdsOnDate.has(member.id) && member.id !== staff.id)
    .map((member) => member.name);

  const totalActiveStaff = activeStaff.length;
  const remainingStaffCount = activeStaff.filter((member) => !absentWithSelf.has(member.id)).length;
  const remainingRoleCount = activeStaff.filter(
    (member) => member.role === staff.role && !absentWithSelf.has(member.id),
  ).length;

  if (remainingStaffCount < settings.minStaffPerDay) {
    warnings.push({
      kind: 'understaffed_total',
      remainingCount: remainingStaffCount,
      minimumRequired: settings.minStaffPerDay,
      absentStaffNames,
    });
  }

  const minForRole = settings.minStaffByRole[staff.role];
  if (remainingRoleCount < minForRole) {
    warnings.push({
      kind: 'understaffed_role',
      role: staff.role,
      remainingCount: remainingRoleCount,
      minimumRequired: minForRole,
    });
  }

  return {
    eligible,
    daysInAdvance,
    earliestEligibleDate,
    remainingStaffCount,
    totalActiveStaff,
    remainingRoleCount,
    requiredBalance,
    availableBalance: availablePaidLeaveBalance,
    warnings,
  };
}
