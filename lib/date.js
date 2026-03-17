// lib/date.js
// Timezone-safe date helpers (default: Australia/Perth)
// Avoids Date#toISOString() for business-date keys (prevents UTC date drift).

const DEFAULT_TZ = process.env.BILLING_TZ || 'Australia/Perth';

function _partsInTz(date, timeZone = DEFAULT_TZ) {
  // Force 2-digit month/day/hour/min/sec so parsing is stable
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });

  const parts = dtf.formatToParts(date);
  const out = {};
  for (const p of parts) out[p.type] = p.value;

  // weekday: Sun/Mon/Tue...
  const weekdayMap = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

  return {
    year: Number(out.year),
    month: Number(out.month),
    day: Number(out.day),
    hour: Number(out.hour),
    minute: Number(out.minute),
    second: Number(out.second),
    weekday: weekdayMap[out.weekday] ?? null,
  };
}

function getTimeZoneOffsetMinutes(date, timeZone = DEFAULT_TZ) {
  // Offset = (as-if-UTC millis for tz parts) - actual millis
  const p = _partsInTz(date, timeZone);
  const asIfUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return (asIfUtc - date.getTime()) / 60000;
}

function zonedMidnightUtcMillis(date, timeZone = DEFAULT_TZ) {
  const p = _partsInTz(date, timeZone);
  const candidate = new Date(Date.UTC(p.year, p.month - 1, p.day, 0, 0, 0));
  const offsetMin = getTimeZoneOffsetMinutes(candidate, timeZone);
  return Date.UTC(p.year, p.month - 1, p.day, 0, 0, 0) - offsetMin * 60000;
}

function formatISODateInTZ(date, timeZone = DEFAULT_TZ) {
  // en-CA yields YYYY-MM-DD
  const dtf = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return dtf.format(date);
}

function getWeekRangeTZ(offsetWeeks = 0, timeZone = DEFAULT_TZ) {
  // Monday-start week in the target timezone; weekEnd is exclusive (+7 days)
  const now = new Date();
  const midnightMs = zonedMidnightUtcMillis(now, timeZone);
  const todayMidnight = new Date(midnightMs);

  const weekday = _partsInTz(todayMidnight, timeZone).weekday; // 0=Sun..6=Sat
  const diffToMonday = (weekday + 6) % 7; // days since Monday

  const startMs = midnightMs - diffToMonday * 86400000 + offsetWeeks * 7 * 86400000;
  const endMs = startMs + 7 * 86400000;

  const start = new Date(startMs);
  const end = new Date(endMs);

  return {
    weekStart: formatISODateInTZ(start, timeZone),
    weekEnd: formatISODateInTZ(end, timeZone), // exclusive
  };
}

function formatDateDDMMYYYY(dateStr) {
  const [y, m, d] = String(dateStr).split('-');
  if (!y || !m || !d) return String(dateStr);
  return `${d}-${m}-${y}`;
}

module.exports = {
  DEFAULT_TZ,
  getWeekRangeTZ,
  formatISODateInTZ,
  formatDateDDMMYYYY,
};
