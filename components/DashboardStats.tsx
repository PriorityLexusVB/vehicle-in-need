import React from 'react';
import type { GotCarSummary, OpenOrderSummary } from '../src/utils/carStatus';
import { LONG_WAIT_DAYS } from '../src/utils/carStatus';

/*
 * Manager Dashboard headline: "Did we get the car?" (Rob, 2026-11-28).
 * Got the car = the order is secured (incoming or on the ground). Linking plays
 * no part. "Got the car" counts orders secured in the last 30 days (by securedAt;
 * orders secured before 2026-11-28 fall back to their created date) and splits
 * them into incoming / on the ground.
 * Dealer exchange + Still waiting always add up to the open orders.
 */

interface CellProps {
  label: string;
  value: number;
  valueClass: string;
  hint: React.ReactNode;
  testId: string;
}

const Cell: React.FC<CellProps> = ({ label, value, valueClass, hint, testId }) => (
  <div className="min-w-0 px-4 py-4 sm:px-6 sm:py-5" data-testid={testId}>
    <p className="text-[10px] font-bold uppercase leading-tight tracking-[0.16em] text-stone-500 sm:text-[11px]">{label}</p>
    <p className={`mt-2 text-4xl font-black leading-none tracking-tight tabular-nums sm:text-6xl ${valueClass}`}>{value}</p>
    <p className="mt-2 text-xs leading-snug text-stone-500 sm:text-sm">{hint}</p>
  </div>
);

const gotCarHint = (g: GotCarSummary): string => {
  const parts: string[] = [];
  if (g.ground > 0) parts.push(`${g.ground} on the ground`);
  if (g.incoming > 0) parts.push(`${g.incoming} incoming`);
  if (g.notRecorded > 0) parts.push(`${g.notRecorded} not recorded`);
  return parts.length ? `Last 30 days · ${parts.join(' · ')}` : 'Secured in the last 30 days';
};

interface DashboardStatsProps {
  summary: OpenOrderSummary;
  /** Orders secured in the last 30 days, split by where the car is. */
  gotCar: GotCarSummary;
}

const DashboardStats: React.FC<DashboardStatsProps> = ({ summary, gotCar }) => {
  const { open, exchange, waiting, waitingLong } = summary;

  return (
    <section className="mb-6" aria-labelledby="dashboard-car-status-title" data-testid="dashboard-car-status">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id="dashboard-car-status-title" className="text-[11px] font-bold uppercase tracking-[0.16em] text-stone-500">
          Did we get the car?
        </h2>
        <p className="text-xs tabular-nums text-stone-500 sm:text-sm">
          <span className="font-semibold text-stone-900">{open}</span> open {open === 1 ? 'order still needs' : 'orders still need'} a car
        </p>
      </div>

      <div className="grid grid-cols-3 divide-x divide-stone-100 overflow-hidden rounded-2xl bg-white shadow-card ring-1 ring-stone-950/5">
        <Cell
          testId="dashboard-got-car"
          label="Got the car"
          value={gotCar.total}
          valueClass="text-emerald-700"
          hint={gotCarHint(gotCar)}
        />
        <Cell
          testId="dashboard-exchange"
          label="Dealer exchange"
          value={exchange}
          valueClass="text-stone-950"
          hint="Sourcing from another dealer"
        />
        <Cell
          testId="dashboard-waiting"
          label="Still waiting"
          value={waiting}
          valueClass="text-stone-950"
          hint={
            waitingLong > 0 ? (
              <span className="font-bold text-amber-700">{waitingLong} over {LONG_WAIT_DAYS} days</span>
            ) : (
              <>None over {LONG_WAIT_DAYS} days</>
            )
          }
        />
      </div>
    </section>
  );
};

export default DashboardStats;
