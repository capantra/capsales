// lib/finance.js
// P&L helpers with cancellation/bond safeguards.
//
// Key outputs:
// - grossSales: sum of sale amounts (positive)
// - grossCancellations: sum of cancellation amounts (positive)
// - netSales: grossSales - grossCancellations
// - payableSales: max(netSales, 0)  (prevents negative cost/bond)
// - revenue: (payableSales * CM) - campaignBondHeld
// - user cost: payableSales * KM
// - user bondCalculated: (cost) * KB%
// - bondBalance: max(bondCalculated - cancellationsOnBond, 0)

function calculateUserFinancials(user, campaign, sales) {
  const employmentType = String(user?.employment_type || 'user').toLowerCase();
  const salesRole = String(user?.sales_role || '').trim().toLowerCase();

  const eligibleCommissionRoles = new Set([
    'junior_sales_representative',
    'senior_sales_representative',
    'junior sales representative',
    'senior sales representative',
  ]);

  const normalizeRole = (value) => String(value || '').trim().toLowerCase().replace(/[-\s]+/g, '_');

  const getWeekStartDate = (value) => {
    if (!value) return null;
    let date;
    if (value instanceof Date) {
      date = new Date(value.getTime());
    } else if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
      date = new Date(`${value}T00:00:00.000Z`);
    } else {
      date = new Date(value);
    }

    if (Number.isNaN(date.getTime())) return null;

    const utcDay = date.getUTCDay();
    const offsetToMonday = utcDay === 0 ? -6 : 1 - utcDay;
    date.setUTCDate(date.getUTCDate() + offsetToMonday);
    date.setUTCHours(0, 0, 0, 0);
    return date;
  };

  const weekKey = (date) => {
    if (!date) return null;
    return date.toISOString().slice(0, 10);
  };

  const addDaysUtc = (date, days) => {
    const copy = new Date(date.getTime());
    copy.setUTCDate(copy.getUTCDate() + days);
    return copy;
  };

  const getCommissionMultiplier = (weeklyPayableSales) => {
    if (weeklyPayableSales >= 551) return 2;
    if (weeklyPayableSales >= 501) return 1.75;
    if (weeklyPayableSales >= 451) return 1.5;
    if (weeklyPayableSales >= 401) return 1.25;
    if (weeklyPayableSales >= 350) return 1;
    return 0;
  };

  let grossSales = 0;
  let grossCancellations = 0;
  let grossSalesCount = 0;
  let grossCancellationCount = 0;
  let hoursWorked = 0;
  let cancellationsOnBond = 0;
  const weeklySalesMap = new Map();

  for (const s of sales || []) {
    const rawAmount = Number(s?.amount) || 0;
    const amount = Math.abs(rawAmount); // enforce positive invariant at compute-time
    const type = String(s?.type || 'sale').toLowerCase();
    const appliedTo = String(s?.applied_to || '').toLowerCase();
    const salesCount = Number(s?.sales_count) || 0;

    if (type === 'cancellation') {
      grossCancellations += amount;
      grossCancellationCount += salesCount;
      if (appliedTo === 'bond') cancellationsOnBond += amount;
    } else {
      grossSales += amount;
      grossSalesCount += salesCount;
    }

    const weekStart = getWeekStartDate(s?.date || s?.created_at || null);
    const key = weekKey(weekStart);
    if (key) {
      const bucket = weeklySalesMap.get(key) || { grossSales: 0, grossCancellations: 0 };
      if (type === 'cancellation') {
        bucket.grossCancellations += amount;
      } else {
        bucket.grossSales += amount;
      }
      weeklySalesMap.set(key, bucket);
    }

    if (employmentType === 'employee') {
      hoursWorked += Number(s?.hours_worked) || 0;
    }
  }

  const netSales = grossSales - grossCancellations;
  const netSalesCount = Math.max(grossSalesCount - grossCancellationCount, 0);
  const payableSales = Math.max(netSales, 0);

  // Campaign multipliers and bond %
  const CM = Number(campaign?.campaign_multiply) || 0;
  const CBpct = Number(campaign?.campaign_bond_percentage) || 0;
  const CBRate = CBpct / 100;

  // Revenue & Campaign Bond Held (based on payable sales to avoid negative bond/rev)
  const grossRevenue = CM > 0 ? payableSales * CM : 0;
  const campaignBondHeld = grossRevenue * CBRate;
  const revenue = grossRevenue - campaignBondHeld;

  // Cost + user bond
  let cost = 0;
  let bondCalculated = 0;
  let bondBalance = 0;
  let commissionInclusiveSuper = 0;
  let commissionExSuper = 0;
  let commissionForfeited = 0;
  let baseCost = 0;
  const commissionEligible =
    employmentType === 'employee' && eligibleCommissionRoles.has(normalizeRole(salesRole));

  if (employmentType === 'employee') {
    const hourlyRate = Number(user?.hourly_rate) || 0;
    // Employee cost: (EH x EHR) x 1.12
    baseCost = hoursWorked * hourlyRate * 1.12;

    if (commissionEligible && weeklySalesMap.size > 0) {
      const sortedWeekStarts = Array.from(weeklySalesMap.keys())
        .map((key) => new Date(`${key}T00:00:00.000Z`))
        .filter((date) => !Number.isNaN(date.getTime()))
        .sort((a, b) => a.getTime() - b.getTime());

      if (sortedWeekStarts.length > 0) {
        const weeks = [];
        let cursor = new Date(sortedWeekStarts[0].getTime());
        const finalWeek = sortedWeekStarts[sortedWeekStarts.length - 1];

        while (cursor.getTime() <= finalWeek.getTime()) {
          const key = weekKey(cursor);
          const values = weeklySalesMap.get(key) || { grossSales: 0, grossCancellations: 0 };
          const payableWeekSales = Math.max(values.grossSales - values.grossCancellations, 0);
          const multiplier = getCommissionMultiplier(payableWeekSales);
          const rawCommission = payableWeekSales * multiplier;

          weeks.push({
            payableWeekSales,
            rawCommission,
            meetsMinimumThreshold: payableWeekSales >= 200,
          });

          cursor = addDaysUtc(cursor, 7);
        }

        for (let i = 0; i < weeks.length; i += 2) {
          const weekA = weeks[i];
          const weekB = weeks[i + 1] || null;

          if (!weekB) {
            if (weekA.meetsMinimumThreshold) {
              commissionInclusiveSuper += weekA.rawCommission;
            } else {
              commissionForfeited += weekA.rawCommission;
            }
            continue;
          }

          if (weekA.meetsMinimumThreshold && weekB.meetsMinimumThreshold) {
            commissionInclusiveSuper += weekA.rawCommission + weekB.rawCommission;
          } else {
            commissionForfeited += weekA.rawCommission + weekB.rawCommission;
          }
        }
      }
    }

    commissionExSuper = commissionInclusiveSuper > 0 ? commissionInclusiveSuper / 1.12 : 0;
    cost = baseCost + commissionInclusiveSuper;
  } else {
    const KM = Number(user?.compensation) || 0;
    const KBpct = Number(user?.bond_percentage) || 0;
    const KBRate = KBpct / 100;

    baseCost = payableSales * KM;
    cost = baseCost;
    bondCalculated = cost * KBRate;
    bondBalance = Math.max(bondCalculated - cancellationsOnBond, 0);
  }

  const profit = revenue - cost;

  return {
    // Back-compat: previous code used totalSales as net-of-cancellations
    totalSales: netSales,
    totalSalesCount: netSalesCount,

    grossSales,
    grossCancellations,
    grossSalesCount,
    grossCancellationCount,
    netSales,
    netSalesCount,
    payableSales,
    revenue,
    cost,
    profit,
    hoursWorked,
    baseCost,
    salesRole,
    commissionEligible,
    commissionInclusiveSuper,
    commissionExSuper,
    commissionForfeited,
    cancellationsOnBond,
    bondCalculated,
    bondBalance,
    campaignBondHeld,
  };
}

module.exports = { calculateUserFinancials };
