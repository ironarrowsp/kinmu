import {
  formatDateShortJa,
  formatYearMonthJa,
  shiftYearMonth,
  toJstYearMonth,
} from '../../shared/domain/time.ts';
import {
  LEAVE_TYPE_LABELS,
  type IsoDate,
  type LeaveCalendarEntry,
  type YearMonth,
} from '../../shared/domain/types.ts';

interface LeaveCalendarProps {
  month: YearMonth;
  today: IsoDate;
  entries: readonly LeaveCalendarEntry[];
  loading: boolean;
  onMonthChange: (month: YearMonth) => void;
  onSelectDate: (date: IsoDate) => void;
}

const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'] as const;

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

export function LeaveCalendar({
  month,
  today,
  entries,
  loading,
  onMonthChange,
  onSelectDate,
}: LeaveCalendarProps) {
  const year = Number(month.slice(0, 4));
  const monthNum = Number(month.slice(5, 7));
  const firstDayWeekday = new Date(Date.UTC(year, monthNum - 1, 1)).getUTCDay();
  const daysInMonth = new Date(Date.UTC(year, monthNum, 0)).getUTCDate();

  const entriesByDate = new Map<string, LeaveCalendarEntry[]>();
  for (const entry of entries) {
    const list = entriesByDate.get(entry.date);
    if (list) {
      list.push(entry);
    } else {
      entriesByDate.set(entry.date, [entry]);
    }
  }

  const cells: (null | { day: number; date: IsoDate; weekday: number })[] = [];
  for (let i = 0; i < firstDayWeekday; i += 1) {
    cells.push(null);
  }
  for (let day = 1; day <= daysInMonth; day += 1) {
    const date = `${year}-${pad2(monthNum)}-${pad2(day)}` as IsoDate;
    cells.push({
      day,
      date,
      weekday: (firstDayWeekday + day - 1) % 7,
    });
  }
  while (cells.length % 7 !== 0) {
    cells.push(null);
  }

  return (
    <div className="card">
      <div className="section-header">
        <div>
          <h3 className="section-title" style={{ fontSize: '1.1rem' }}>
            確定済み休暇カレンダー
          </h3>
          <p className="section-desc">
            承認された休暇のみ表示します。承認済のスタッフは予約管理アプリ側でも予約不可になります。
          </p>
        </div>

        <div className="action-group">
          <div className="month-switcher">
            <button
              type="button"
              className="btn btn-outline btn-sm"
              aria-label="前月"
              onClick={() => onMonthChange(shiftYearMonth(month, -1))}
            >
              ‹
            </button>
            <span className="month-label">{formatYearMonthJa(month)}</span>
            <button
              type="button"
              className="btn btn-outline btn-sm"
              aria-label="翌月"
              onClick={() => onMonthChange(shiftYearMonth(month, 1))}
            >
              ›
            </button>
          </div>
          <button
            type="button"
            className="btn btn-outline btn-sm"
            onClick={() => onMonthChange(toJstYearMonth(today))}
          >
            今月
          </button>
        </div>
      </div>

      {loading ? (
        <div className="empty-state">カレンダーを読み込み中...</div>
      ) : (
        <>
          <div className="calendar-wrapper">
            <div className="calendar-grid calendar-header" aria-hidden="true">
              {WEEKDAYS.map((label, idx) => (
                <div
                  key={label}
                  className="calendar-weekday"
                  data-weekend={idx === 0 ? 'sun' : idx === 6 ? 'sat' : 'weekday'}
                >
                  {label}
                </div>
              ))}
            </div>

            <div className="calendar-grid" role="grid" aria-label={`${formatYearMonthJa(month)} 休暇カレンダー`}>
              {cells.map((cell, index) => {
                if (!cell) {
                  return <div key={`empty-${index}`} className="calendar-cell calendar-empty" />;
                }
                const dayEntries = entriesByDate.get(cell.date) ?? [];
                const isToday = cell.date === today;
                return (
                  <div
                    key={cell.date}
                    role="gridcell"
                    className="calendar-cell"
                    data-today={isToday ? 'true' : 'false'}
                    data-weekend={cell.weekday === 0 ? 'sun' : cell.weekday === 6 ? 'sat' : 'weekday'}
                  >
                    <div className="calendar-cell-top">
                      <span className="calendar-day-num">{cell.day}</span>
                      {cell.date >= today ? (
                        <button
                          type="button"
                          className="calendar-add-btn"
                          aria-label={`${cell.date} に有給・休暇を申請`}
                          onClick={() => onSelectDate(cell.date)}
                        >
                          ＋
                        </button>
                      ) : null}
                    </div>
                    <div className="calendar-entries">
                      {dayEntries.map((entry) => (
                        <div
                          key={`${entry.date}-${entry.staffId}`}
                          className="calendar-chip"
                          data-type={entry.leaveType}
                        >
                          <span className="calendar-chip-name">{entry.staffName}</span>
                          <span className="calendar-chip-meta">
                            {LEAVE_TYPE_LABELS[entry.leaveType]}
                            {entry.reservationBlocked ? '・予約不可' : ''}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="calendar-agenda" aria-label={`${formatYearMonthJa(month)} の確定済み休暇一覧`}>
            <h4 className="calendar-agenda-title">
              {formatYearMonthJa(month)} の確定済み休暇一覧（{entries.length}件）
            </h4>
            {entries.length === 0 ? (
              <p className="hint" style={{ margin: 0 }}>
                この月の確定済み休暇はありません。
              </p>
            ) : (
              <ul className="calendar-agenda-list">
                {[...entries]
                  .sort((a, b) => a.date.localeCompare(b.date) || a.staffName.localeCompare(b.staffName, 'ja'))
                  .map((entry) => (
                    <li key={`${entry.date}-${entry.staffId}`} className="calendar-agenda-item">
                      <span>
                        <strong>{formatDateShortJa(entry.date)}</strong> {entry.staffName}
                      </span>
                      <span className="stacked-cell-inline">
                        <span
                          className={`badge ${
                            entry.leaveType === 'absence'
                              ? 'badge-danger'
                              : entry.leaveType === 'clinic_holiday'
                                ? 'badge-leave'
                                : 'badge-working'
                          }`}
                        >
                          {LEAVE_TYPE_LABELS[entry.leaveType]}
                        </span>
                        {entry.reservationBlocked ? (
                          <span className="badge badge-warning">予約不可</span>
                        ) : null}
                      </span>
                    </li>
                  ))}
              </ul>
            )}
          </div>
        </>
      )}
    </div>
  );
}
