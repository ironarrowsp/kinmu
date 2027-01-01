import { useCallback, useEffect, useId, useState } from 'react';
import { ApiError, downloadCsvExport, fetchSummary } from '../api.ts';
import {
  formatMinutesClock,
  formatMinutesJa,
  formatYearMonthJa,
  shiftYearMonth,
} from '../../shared/domain/time.ts';
import {
  EMPLOYMENT_TYPE_LABELS,
  STAFF_ROLE_LABELS,
  type MonthlyStaffSummary,
  type YearMonth,
} from '../../shared/domain/types.ts';

interface SummaryViewProps {
  month: YearMonth;
  onMonthChange: (month: YearMonth) => void;
  directorCode: string;
  onUnauthorized: () => void;
  onNotify: (text: string, tone: 'success' | 'error' | 'info') => void;
}

export function SummaryView({
  month,
  onMonthChange,
  directorCode,
  onUnauthorized,
  onNotify,
}: SummaryViewProps) {
  const captionId = useId();
  const [summaries, setSummaries] = useState<readonly MonthlyStaffSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [downloading, setDownloading] = useState<'summary' | 'daily' | null>(null);

  const loadSummary = useCallback(async () => {
    if (!directorCode) {
      onUnauthorized();
      return;
    }
    setLoading(true);
    setErrorText(null);
    try {
      const data = await fetchSummary(month, directorCode);
      setSummaries(data.summaries);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        onUnauthorized();
        return;
      }
      setErrorText(error instanceof Error ? error.message : '月次集計の取得に失敗しました。');
    } finally {
      setLoading(false);
    }
  }, [month, directorCode, onUnauthorized]);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary]);

  const totals = summaries.reduce(
    (acc, item) => ({
      workMinutes: acc.workMinutes + item.totalWorkMinutes,
      overtimeMinutes: acc.overtimeMinutes + item.totalOvertimeMinutes,
      paidLeaveDays: acc.paidLeaveDays + item.paidLeaveDays,
      anomalyCount: acc.anomalyCount + item.anomalyCount,
    }),
    { workMinutes: 0, overtimeMinutes: 0, paidLeaveDays: 0, anomalyCount: 0 },
  );

  const handleDownload = async (type: 'summary' | 'daily'): Promise<void> => {
    setDownloading(type);
    try {
      await downloadCsvExport(month, type, directorCode);
      onNotify(
        type === 'summary'
          ? '月次集計CSVをダウンロードしました。'
          : '日次明細CSVをダウンロードしました。',
        'success',
      );
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        onUnauthorized();
        return;
      }
      onNotify(
        error instanceof Error ? error.message : 'CSVダウンロードに失敗しました。',
        'error',
      );
    } finally {
      setDownloading(null);
    }
  };

  return (
    <section aria-label="月次集計とCSV出力">
      <div className="section-header">
        <div>
          <h2 className="section-title">月次集計・給与CSV出力</h2>
          <p className="section-desc">
            Excel・給与計算ソフトへそのまま取り込める UTF-8（BOM付き）CSVを出力します。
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
            className="btn btn-primary"
            disabled={downloading !== null}
            onClick={() => void handleDownload('summary')}
          >
            {downloading === 'summary' ? '出力中...' : '月次集計CSV'}
          </button>
          <button
            type="button"
            className="btn btn-outline"
            disabled={downloading !== null}
            onClick={() => void handleDownload('daily')}
          >
            {downloading === 'daily' ? '出力中...' : '日次明細CSV'}
          </button>
        </div>
      </div>

      <div className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-label">医院全体の総労働時間</div>
          <div className="kpi-value">{formatMinutesJa(totals.workMinutes)}</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">総残業時間</div>
          <div className="kpi-value">{formatMinutesJa(totals.overtimeMinutes)}</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">有給取得合計</div>
          <div className="kpi-value">{totals.paidLeaveDays}日</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">要確認アラート件数</div>
          <div className={`kpi-value ${totals.anomalyCount > 0 ? 'kpi-value-danger' : ''}`}>
            {totals.anomalyCount}件
          </div>
        </div>
      </div>

      {errorText ? (
        <div className="inline-alert" role="alert">
          {errorText}
        </div>
      ) : loading ? (
        <div className="card empty-state">読み込み中...</div>
      ) : (
        <div tabIndex={0} role="region" aria-labelledby={captionId} className="table-wrapper">
          <table>
            <caption id={captionId}>{formatYearMonthJa(month)} スタッフ別集計</caption>
            <thead>
              <tr>
                <th>スタッフ</th>
                <th>職種 / 雇用</th>
                <th className="num-cell">出勤日数</th>
                <th className="num-cell">実労働</th>
                <th className="num-cell">所定内</th>
                <th className="num-cell">残業</th>
                <th className="num-cell">休憩合計</th>
                <th className="num-cell">有給</th>
                <th className="num-cell">要確認</th>
              </tr>
            </thead>
            <tbody>
              {summaries.map((item) => (
                <tr key={item.staff.id} data-alert={item.anomalyCount > 0 ? 'true' : 'false'}>
                  <th>
                    <div>{item.staff.name}</div>
                    <div className="hint">{item.staff.staffCode}</div>
                  </th>
                  <td data-label="職種 / 雇用">
                    <div className="stacked-cell-inline">
                      <span className="badge badge-role">{STAFF_ROLE_LABELS[item.staff.role]}</span>
                      <span className="hint" style={{ display: 'inline' }}>
                        {EMPLOYMENT_TYPE_LABELS[item.staff.employmentType]}
                      </span>
                    </div>
                  </td>
                  <td data-label="出勤日数" className="num-cell">
                    {item.workDays}日
                  </td>
                  <td data-label="実労働" className="num-cell">
                    <strong>{formatMinutesClock(item.totalWorkMinutes)}</strong>
                  </td>
                  <td data-label="所定内" className="num-cell">
                    {formatMinutesClock(item.totalRegularMinutes)}
                  </td>
                  <td data-label="残業" className="num-cell">
                    {formatMinutesClock(item.totalOvertimeMinutes)}
                  </td>
                  <td data-label="休憩合計" className="num-cell">
                    {formatMinutesClock(item.totalBreakMinutes)}
                  </td>
                  <td data-label="有給" className="num-cell">
                    {item.paidLeaveDays}日
                  </td>
                  <td data-label="要確認" className="num-cell">
                    {item.anomalyCount > 0 ? (
                      <span className="badge badge-danger">{item.anomalyCount}件</span>
                    ) : (
                      <span className="hint">0件</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
