import { diffMinutes } from './time.ts';
import type { IsoTimestamp, PunchAction, WorkStatus } from './types.ts';

export type PunchTransitionErrorCode = 'INVALID_TRANSITION' | 'TIME_ORDER_INVALID';

export type PunchTransitionResult =
  | { readonly ok: true; readonly status: WorkStatus }
  | {
      readonly ok: false;
      readonly code: PunchTransitionErrorCode;
      readonly message: string;
    };

export function getAvailableActions(
  status: WorkStatus,
  options?: { readonly breakPunchEnabled?: boolean },
): readonly PunchAction[] {
  switch (status.kind) {
    case 'not_started':
      return ['clock_in'];
    case 'working':
      return options?.breakPunchEnabled === false ? ['clock_out'] : ['break_start', 'clock_out'];
    case 'on_break':
      return ['break_end'];
    case 'clocked_out':
      return [];
    case 'leave':
      return [];
    default: {
      const _exhaustive: never = status;
      return _exhaustive;
    }
  }
}

export function applyPunch(
  status: WorkStatus,
  action: PunchAction,
  now: IsoTimestamp,
): PunchTransitionResult {
  switch (status.kind) {
    case 'not_started': {
      if (action === 'clock_in') {
        return {
          ok: true,
          status: {
            kind: 'working',
            clockInAt: now,
            completedBreaks: [],
          },
        };
      }
      return {
        ok: false,
        code: 'INVALID_TRANSITION',
        message: '出勤前はこの操作を実行できません。先に出勤打刻をしてください。',
      };
    }

    case 'working': {
      if (action === 'break_start') {
        if (diffMinutes(status.clockInAt, now) < 0) {
          return {
            ok: false,
            code: 'TIME_ORDER_INVALID',
            message: '休憩開始時刻は出勤時刻以降である必要があります。',
          };
        }
        return {
          ok: true,
          status: {
            kind: 'on_break',
            clockInAt: status.clockInAt,
            completedBreaks: status.completedBreaks,
            activeBreakStartAt: now,
          },
        };
      }
      if (action === 'clock_out') {
        if (diffMinutes(status.clockInAt, now) < 0) {
          return {
            ok: false,
            code: 'TIME_ORDER_INVALID',
            message: '退勤時刻は出勤時刻以降である必要があります。',
          };
        }
        return {
          ok: true,
          status: {
            kind: 'clocked_out',
            clockInAt: status.clockInAt,
            clockOutAt: now,
            completedBreaks: status.completedBreaks,
          },
        };
      }
      return {
        ok: false,
        code: 'INVALID_TRANSITION',
        message: '出勤中は「休憩に入る」または「退勤する」のみ実行できます。',
      };
    }

    case 'on_break': {
      if (action === 'break_end') {
        if (diffMinutes(status.activeBreakStartAt, now) < 0) {
          return {
            ok: false,
            code: 'TIME_ORDER_INVALID',
            message: '休憩終了時刻は休憩開始時刻以降である必要があります。',
          };
        }
        return {
          ok: true,
          status: {
            kind: 'working',
            clockInAt: status.clockInAt,
            completedBreaks: [
              ...status.completedBreaks,
              {
                startAt: status.activeBreakStartAt,
                endAt: now,
              },
            ],
          },
        };
      }
      return {
        ok: false,
        code: 'INVALID_TRANSITION',
        message: '休憩中は先に「休憩から戻る」を実行してください。',
      };
    }

    case 'clocked_out':
      return {
        ok: false,
        code: 'INVALID_TRANSITION',
        message: '本日の退勤はすでに完了しています。修正が必要な場合は管理者へ連絡してください。',
      };

    case 'leave':
      return {
        ok: false,
        code: 'INVALID_TRANSITION',
        message: '休暇・休診として登録されているため打刻できません。',
      };

    default: {
      const _exhaustive: never = status;
      return _exhaustive;
    }
  }
}
