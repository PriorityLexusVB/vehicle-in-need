import React from 'react';
import type { OpenOrderSummary } from '../src/utils/carStatus';
import { LONG_WAIT_DAYS } from '../src/utils/carStatus';

/*
 * Manager Dashboard headline: "Did we get the car?" (Rob, 2026-11-28).
 * Got the car = the order is secured (incoming or on the ground). Linking plays
 * no part. The data has no secured date, so "Got the car" counts secured orders
 * placed in the last 30 days (the same window the old "Secured 30d" box used).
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

interface DashboardStatsProps {
  summary: OpenOrderSummary;
  /** Secured orders placed in the last 30 days. */
  gotLast30Days: number;
}

const DashboardStats: React.FC<DashboardStatsProps> = ({ summary, gotLast30Days }) => {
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
          value={gotLast30Days}
          valueClass="text-emerald-700"
          hint="Secured · orders from the last 30 days"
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
