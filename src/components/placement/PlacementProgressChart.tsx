import React, { useMemo, useState } from 'react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  ArrowRight,
  Minus,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import {
  PlacementAttemptRecord,
  PlacementLang,
  PlacementProgressPoint,
  PlacementProgressSummary,
  getLevelCodeByTier,
} from '../../types/placement';
import { formatElapsedTime } from '../../utils/placementScoring';

interface PlacementProgressChartProps {
  lang: PlacementLang;
  summary: PlacementProgressSummary;
  nextRecommendedSet: number | null;
  onStartSet: (setNumber: number) => void;
  onOpenReport: (attempt: PlacementAttemptRecord) => void;
}

type ChartMetric = 'tier' | 'score';
type ChartRange = '10' | '30' | 'all';

interface CustomTooltipProps {
  active?: boolean;
  payload?: Array<{ payload: PlacementProgressPoint }>;
  isCN: boolean;
}

const ProgressChartTooltip: React.FC<CustomTooltipProps> = ({
  active,
  payload,
  isCN,
}) => {
  if (!active || !payload || payload.length === 0) return null;
  const pt = payload[0].payload;
  const accentText = isCN ? 'text-rose-600' : 'text-indigo-600';

  return (
    <div className="rounded-xl bg-white border border-slate-200 shadow-md px-3.5 py-2.5 text-xs space-y-1 min-w-[170px]">
      <div className="flex items-center justify-between gap-3">
        <span className="font-bold text-slate-900 tabular-nums">
          ชุดที่ {pt.setNumber}
        </span>
        <span className={`font-extrabold tabular-nums ${accentText}`}>
          {pt.levelCode}
        </span>
      </div>
      <div className="text-slate-500 tabular-nums">{pt.fullDateLabel}</div>
      <div className="pt-1 border-t border-slate-100 space-y-0.5 text-slate-700 tabular-nums">
        <div className="flex justify-between gap-4">
          <span className="text-slate-500">คะแนนถ่วงน้ำหนัก</span>
          <span className="font-semibold">{pt.weightedScore} / 100</span>
        </div>
        <div className="flex justify-between gap-4">
          <span className="text-slate-500">ตอบถูก</span>
          <span className="font-semibold">{pt.rawCorrect} / 30 ข้อ</span>
        </div>
        <div className="flex justify-between gap-4">
          <span className="text-slate-500">เวลาที่ใช้</span>
          <span>{formatElapsedTime(pt.elapsedSec)}</span>
        </div>
      </div>
      <div className="pt-1 text-[11px] text-slate-400">
        คลิกจุดบนกราฟเพื่อดูผลวิเคราะห์และเฉลย
      </div>
    </div>
  );
};

export const PlacementProgressChart: React.FC<PlacementProgressChartProps> = ({
  lang,
  summary,
  nextRecommendedSet,
  onStartSet,
  onOpenReport,
}) => {
  const [metric, setMetric] = useState<ChartMetric>('tier');
  const [range, setRange] = useState<ChartRange>('10');

  const isCN = lang === 'CN';
  const strokeHex = isCN ? '#e11d48' : '#4f46e5';
  const gradientId = isCN ? 'placementProgressGradCN' : 'placementProgressGradEN';
  const accentBtn = isCN
    ? 'bg-rose-600 hover:bg-rose-700 text-white'
    : 'bg-indigo-600 hover:bg-indigo-700 text-white';

  const visiblePoints = useMemo(() => {
    if (range === '10') return summary.points.slice(-10);
    if (range === '30') return summary.points.slice(-30);
    return summary.points;
  }, [summary.points, range]);

  if (summary.totalAttempts === 0) {
    return null;
  }

  // Single-attempt encouraging prompt (need >= 2 points to draw a meaningful trend line)
  if (summary.totalAttempts === 1 && summary.firstPoint) {
    return (
      <section className="rounded-2xl bg-white border border-slate-200 p-5 sm:p-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-base font-bold text-slate-900">
              กราฟติดตามพัฒนาการตามเวลา
            </h2>
            <p className="text-sm text-slate-600 leading-relaxed">
              บันทึกผลตั้งต้นแล้วที่ระดับ{' '}
              <span className="font-semibold text-slate-900">
                {summary.firstPoint.levelCode}
              </span>{' '}
              ({summary.firstPoint.weightedScore}/100 คะแนน) — ทำเพิ่มอีกอย่างน้อย 1 ชุด
              เพื่อเริ่มแสดงเส้นแนวโน้มการพัฒนาของคุณ
            </p>
          </div>
          {nextRecommendedSet !== null && (
            <button
              type="button"
              onClick={() => onStartSet(nextRecommendedSet)}
              className={`shrink-0 inline-flex items-center justify-center gap-2 min-h-[42px] px-4 py-2 rounded-xl text-sm font-semibold whitespace-nowrap transition-colors ${accentBtn}`}
            >
              <span>ทำชุดที่ {nextRecommendedSet}</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          )}
        </div>
      </section>
    );
  }

  const tierTicks = [1, 2, 3, 4, 5, 6];
  const highestLevelLabel =
    summary.highestTierIndex >= 1 && summary.highestTierIndex <= 6
      ? getLevelCodeByTier(lang, summary.highestTierIndex as 1 | 2 | 3 | 4 | 5 | 6)
      : '-';

  const renderDeltaLabel = () => {
    if (metric === 'tier') {
      if (summary.tierDelta > 0) {
        return (
          <span className="inline-flex items-center gap-1 font-semibold text-emerald-700 tabular-nums">
            <TrendingUp className="w-4 h-4" />
            <span>พัฒนาขึ้น +{summary.tierDelta} ระดับจากครั้งแรก</span>
          </span>
        );
      }
      if (summary.tierDelta < 0) {
        return (
          <span className="inline-flex items-center gap-1 font-semibold text-amber-700 tabular-nums">
            <TrendingDown className="w-4 h-4" />
            <span>ต่างจากครั้งแรก {summary.tierDelta} ระดับ</span>
          </span>
        );
      }
      return (
        <span className="inline-flex items-center gap-1 font-semibold text-slate-700 tabular-nums">
          <Minus className="w-4 h-4 text-slate-400" />
          <span>คงที่ระดับ {summary.latestPoint?.levelCode}</span>
        </span>
      );
    }

    if (summary.scoreDelta > 0) {
      return (
        <span className="inline-flex items-center gap-1 font-semibold text-emerald-700 tabular-nums">
          <TrendingUp className="w-4 h-4" />
          <span>คะแนนเพิ่มขึ้น +{summary.scoreDelta} คะแนน</span>
        </span>
      );
    }
    if (summary.scoreDelta < 0) {
      return (
        <span className="inline-flex items-center gap-1 font-semibold text-amber-700 tabular-nums">
          <TrendingDown className="w-4 h-4" />
          <span>คะแนนเปลี่ยน {summary.scoreDelta} คะแนน</span>
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 font-semibold text-slate-700 tabular-nums">
        <Minus className="w-4 h-4 text-slate-400" />
        <span>คะแนนคงที่ {summary.latestPoint?.weightedScore}/100</span>
      </span>
    );
  };

  return (
    <section className="rounded-2xl bg-white border border-slate-200 p-5 sm:p-6 space-y-5">
      {/* Header & Controls */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <h2 className="text-base font-bold text-slate-900">
            กราฟพัฒนาการวัดระดับภาษา{isCN ? 'จีน' : 'อังกฤษ'}
          </h2>
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-500">
            {renderDeltaLabel()}
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">
              สูงสุดที่เคยได้ {highestLevelLabel} ({summary.bestWeightedScore}/100)
            </span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">รวม {summary.totalAttempts} ครั้ง</span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Metric Toggle */}
          <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-slate-100">
            <button
              type="button"
              onClick={() => setMetric('tier')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors ${
                metric === 'tier'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              ระดับ ({isCN ? 'HSK' : 'CEFR'})
            </button>
            <button
              type="button"
              onClick={() => setMetric('score')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors ${
                metric === 'score'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              คะแนน (0–100)
            </button>
          </div>

          {/* Range Toggle (shown when >10 attempts exist) */}
          {summary.totalAttempts > 10 && (
            <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-slate-100">
              {(
                [
                  { id: '10', label: '10 ล่าสุด' },
                  { id: '30', label: '30 ล่าสุด' },
                  { id: 'all', label: 'ทั้งหมด' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setRange(opt.id)}
                  className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap tabular-nums transition-colors ${
                    range === opt.id
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Chart Canvas */}
      <div className="w-full h-60 sm:h-64">
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart
            data={visiblePoints}
            margin={{ top: 10, right: 14, left: 0, bottom: 4 }}
            onClick={(state: any) => {
              const idx = state?.activeTooltipIndex;
              if (typeof idx === 'number' && visiblePoints[idx]) {
                onOpenReport(visiblePoints[idx].attempt);
              }
            }}
          >
            <defs>
              <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor={strokeHex} stopOpacity={0.18} />
                <stop offset="95%" stopColor={strokeHex} stopOpacity={0.01} />
              </linearGradient>
            </defs>
            <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
            <XAxis
              dataKey="dateLabel"
              tick={{ fontSize: 11, fill: '#64748b' }}
              axisLine={{ stroke: '#e2e8f0' }}
              tickLine={false}
              interval="preserveStartEnd"
              minTickGap={24}
            />
            {metric === 'tier' ? (
              <YAxis
                domain={[1, 6]}
                ticks={tierTicks}
                width={52}
                axisLine={false}
                tickLine={false}
                tick={{ fontSize: 11, fill: '#475569', fontWeight: 600 }}
                tickFormatter={(val: number) =>
                  val >= 1 && val <= 6
                    ? getLevelCodeByTier(lang, val as 1 | 2 | 3 | 4 | 5 | 6)
                    : ''
                }
              />
            ) : (
              <YAxis
                domain={[0, 100]}
                ticks={[0, 25, 50, 75, 100]}
                width={42}
                axisLine={false}
                tickLine={false}
                tick={{ fontSize: 11, fill: '#475569' }}
              />
            )}
            <Tooltip content={<ProgressChartTooltip isCN={isCN} />} />
            <Area
              type="monotone"
              dataKey={metric === 'tier' ? 'tierIndex' : 'weightedScore'}
              stroke={strokeHex}
              strokeWidth={2.5}
              fill={`url(#${gradientId})`}
              dot={{
                r: 4.5,
                fill: '#ffffff',
                stroke: strokeHex,
                strokeWidth: 2.2,
                cursor: 'pointer',
              }}
              activeDot={{
                r: 6.5,
                fill: strokeHex,
                stroke: '#ffffff',
                strokeWidth: 2,
                cursor: 'pointer',
              }}
              isAnimationActive={false}
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </section>
  );
};
