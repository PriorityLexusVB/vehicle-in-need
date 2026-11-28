import { describe, it, expect } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import React from 'react';
import DashboardStats from '../DashboardStats';

const summary = { open: 7, exchange: 2, waiting: 5, waitingLong: 2 };
const gotCar = { total: 3, incoming: 1, ground: 2, notRecorded: 0 };
const noneGot = { total: 0, incoming: 0, ground: 0, notRecorded: 0 };

describe('DashboardStats — did we get the car?', () => {
  it('leads with the question: got (secured) / exchange / waiting', () => {
    render(<DashboardStats summary={summary} gotCar={gotCar} />);
    expect(screen.getByRole('heading', { name: /did we get the car\?/i })).toBeInTheDocument();
    expect(within(screen.getByTestId('dashboard-got-car')).getByText('3')).toBeInTheDocument();
    expect(screen.getByTestId('dashboard-got-car')).toHaveTextContent('Last 30 days · 2 on the ground · 1 incoming');
    expect(within(screen.getByTestId('dashboard-exchange')).getByText('2')).toBeInTheDocument();
    expect(within(screen.getByTestId('dashboard-waiting')).getByText('5')).toBeInTheDocument();
  });

  it('states how many open orders still need a car', () => {
    const { rerender } = render(<DashboardStats summary={summary} gotCar={noneGot} />);
    expect(screen.getByTestId('dashboard-car-status')).toHaveTextContent('7 open orders still need a car');
    rerender(<DashboardStats summary={{ open: 1, exchange: 0, waiting: 1, waitingLong: 0 }} gotCar={noneGot} />);
    expect(screen.getByTestId('dashboard-car-status')).toHaveTextContent('1 open order still needs a car');
  });

  it('flags long waits only when there are some', () => {
    const { rerender } = render(<DashboardStats summary={summary} gotCar={noneGot} />);
    expect(screen.getByTestId('dashboard-waiting')).toHaveTextContent('2 over 30 days');
    rerender(<DashboardStats summary={{ ...summary, waitingLong: 0 }} gotCar={noneGot} />);
    expect(screen.getByTestId('dashboard-waiting')).toHaveTextContent('None over 30 days');
  });
});
