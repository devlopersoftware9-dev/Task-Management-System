// Pure logic (no DOM, no Firebase). Testable with Node.
// Dates are handled as local "YYYY-MM-DD" strings.

export const ROLES = {
  superadmin: { label: 'Super Admin', perms: { assign: true, reports: true, viewAll: true, backup: true, dossier: true, cashier: true, cashOfficer: true, cashReports: true } },
  admin: { label: 'Admin (Assigner)', perms: { assign: true, reports: true, viewAll: false, backup: false, dossier: false } },
  user: { label: 'Assignee', perms: { assign: false, reports: false, viewAll: false, backup: false, dossier: false } },
  cashier: { label: 'Cashier', perms: { cashier: true } },
  accounts: { label: 'Accounts Officer', perms: { cashOfficer: true, cashReports: true } },
};

export const PERM_LABELS = {
  assign: 'Can assign tasks',
  reports: 'Can view reports',
  viewAll: 'Can view all users\' tasks',
  backup: 'Can backup & archive data (Excel export, remove old completed tasks)',
  dossier: 'Can set up dossier work and see dossier reports',
  cashier: 'Cashier: opening balance, cash in, confirm payments',
  cashOfficer: 'Accounts officer: send payments to cashier, add ERP JV number',
  cashReports: 'Can see all cash entries and cash reports',
};

export function pad(n) { return String(n).padStart(2, '0'); }

export function dateStr(d) {
  if (!d) return '';
  if (typeof d === 'string') return d.slice(0, 10);
  if (typeof d.toDate === 'function') d = d.toDate();
  if (typeof d === 'number') d = new Date(d);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function todayStr(now = new Date()) { return dateStr(now); }

function toUTC(s) { const [y, m, d] = s.split('-').map(Number); return Date.UTC(y, m - 1, d); }

// whole calendar days from a to b (b - a)
export function daysBetween(a, b) {
  if (!a || !b) return 0;
  return Math.round((toUTC(dateStr(b)) - toUTC(dateStr(a))) / 86400000);
}

export function addDays(s, n) {
  const t = new Date(toUTC(dateStr(s)) + n * 86400000);
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

// Monday-based week
export function weekStart(s) {
  const t = new Date(toUTC(dateStr(s)));
  const dow = (t.getUTCDay() + 6) % 7; // Mon=0
  return addDays(dateStr(s), -dow);
}
export function weekEnd(s) { return addDays(weekStart(s), 6); }
export function monthStart(s) { return dateStr(s).slice(0, 8) + '01'; }
export function monthEnd(s) {
  const [y, m] = dateStr(s).split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${y}-${pad(m)}-${pad(last)}`;
}

export function fmtDate(s) {
  if (!s) return '-';
  const [y, m, d] = dateStr(s).split('-');
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m) - 1];
  return `${d}-${mon}-${y}`;
}

export function slug(name) {
  return String(name || '').trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '.').replace(/^\.+|\.+$/g, '');
}

export function effectivePerms(user) {
  if (!user) return { assign: false, reports: false, viewAll: false, backup: false, dossier: false };
  const base = (ROLES[user.role] || ROLES.user).perms;
  if (user.role === 'superadmin') return { ...base };
  return { ...base, ...(user.perms || {}) };
}

export function addMonths(s, n) {
  const [y, m, d] = dateStr(s).split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(Math.min(d, last))}`;
}

// Task metrics -------------------------------------------------------------
// task: { createdDate, initialDue, currentDue, status, completedDate, history[] }
export function taskMetrics(t, today = todayStr()) {
  const created = t.createdDate;
  const done = t.status === 'done';
  const end = done ? t.completedDate : today;
  const ageDays = Math.max(0, daysBetween(created, end));
  const due = t.currentDue || t.initialDue;
  const overdueDays = !done && due ? Math.max(0, daysBetween(due, today)) : 0;
  const dueChanges = (t.history || []).filter(h => h.type === 'update' && h.dueDate && h.prevDue && h.dueDate !== h.prevDue).length;
  // no committed date yet when finished = nothing to be late against
  const onTimeFirst = done ? (t.initialDue ? daysBetween(t.completedDate, t.initialDue) >= 0 : true) : null;
  const onTimeFinal = done && due ? daysBetween(t.completedDate, due) >= 0 : null;
  const lateDays = done && t.initialDue ? Math.max(0, daysBetween(t.initialDue, t.completedDate)) : 0;
  return {
    ageDays,                // pending days (if pending) or days taken (if done)
    daysTaken: done ? ageDays : null,
    pendingDays: done ? null : ageDays,
    overdueDays,
    isOverdue: overdueDays > 0,
    dueChanges,
    updates: (t.history || []).filter(h => h.type === 'update').length,
    onTimeFirst,
    onTimeFinal,
    lateDays,
  };
}

export function ageBucket(days) {
  if (days <= 3) return '0-3 days';
  if (days <= 7) return '4-7 days';
  if (days <= 15) return '8-15 days';
  if (days <= 30) return '16-30 days';
  return '30+ days';
}
export const AGE_BUCKETS = ['0-3 days', '4-7 days', '8-15 days', '16-30 days', '30+ days'];

const inRange = (d, from, to) => !!d && (!from || d >= from) && (!to || d <= to);

function emptyRow(key, name) {
  return { key, name, assigned: 0, completed: 0, pending: 0, overdue: 0, onTime: 0, late: 0,
    sumDaysTaken: 0, dueChanges: 0, updates: 0, oldestPending: 0 };
}

function finishRow(r) {
  r.avgDaysTaken = r.completed ? +(r.sumDaysTaken / r.completed).toFixed(1) : 0;
  r.onTimePct = r.completed ? Math.round((r.onTime / r.completed) * 100) : 0;
  r.completionPct = (r.completed + r.pending) ? Math.round((r.completed / (r.completed + r.pending)) * 100) : 0;
  return r;
}

// Group-wise report for a period.
//  assigned  = tasks created in period
//  completed = tasks completed in period
//  pending   = tasks still pending at end of period (created on/before `to`, not done by `to`)
//  overdue   = of pending, due date before `to`
export function groupReport(tasks, by, from, to, today = todayStr()) {
  const keyF = by === 'assigner' ? t => [t.assignerUid, t.assignerName] : t => [t.assigneeUid, t.assigneeName];
  const end = to && to < today ? to : today;
  const rows = new Map();
  for (const t of tasks) {
    const [k, n] = keyF(t);
    if (!rows.has(k)) rows.set(k, emptyRow(k, n || '?'));
    const r = rows.get(k);
    const m = taskMetrics(t, today);
    if (inRange(t.createdDate, from, to)) r.assigned++;
    if (t.status === 'done' && inRange(t.completedDate, from, to)) {
      r.completed++;
      r.sumDaysTaken += m.daysTaken;
      if (m.onTimeFirst) r.onTime++; else r.late++;
    }
    const pendingAtEnd = t.createdDate <= end && !(t.status === 'done' && t.completedDate <= end);
    if (pendingAtEnd || (t.status === 'done' && inRange(t.completedDate, from, to))) r.dueChanges += m.dueChanges;
    if (pendingAtEnd) {
      r.pending++;
      const due = t.currentDue || t.initialDue;
      if (due && due < end) r.overdue++;
      r.oldestPending = Math.max(r.oldestPending, daysBetween(t.createdDate, end));
    }
    r.updates += (t.history || []).filter(h => h.type === 'update' && inRange(dateStr(h.at), from, to)).length;
  }
  const list = [...rows.values()].filter(r => r.assigned || r.completed || r.pending).map(finishRow);
  list.sort((a, b) => b.pending - a.pending || a.name.localeCompare(b.name));
  const total = finishRow(list.reduce((acc, r) => {
    for (const f of ['assigned', 'completed', 'pending', 'overdue', 'onTime', 'late', 'sumDaysTaken', 'dueChanges', 'updates']) acc[f] += r[f];
    acc.oldestPending = Math.max(acc.oldestPending, r.oldestPending);
    return acc;
  }, emptyRow('total', 'Total')));
  return { rows: list, total };
}

// Trend by period: periods = [{label, from, to}]
export function trend(tasks, periods) {
  return periods.map(p => {
    const created = tasks.filter(t => inRange(t.createdDate, p.from, p.to)).length;
    const doneList = tasks.filter(t => t.status === 'done' && inRange(t.completedDate, p.from, p.to));
    const pendingEnd = tasks.filter(t => t.createdDate <= p.to && !(t.status === 'done' && t.completedDate <= p.to)).length;
    const avg = doneList.length ? +(doneList.reduce((s, t) => s + daysBetween(t.createdDate, t.completedDate), 0) / doneList.length).toFixed(1) : 0;
    const onTime = doneList.filter(t => t.initialDue && t.completedDate <= t.initialDue).length;
    return { ...p, created, completed: doneList.length, pendingEnd, avgDays: avg,
      onTimePct: doneList.length ? Math.round(onTime / doneList.length * 100) : 0 };
  });
}

export function lastWeeks(n, today = todayStr()) {
  const out = [];
  let ws = weekStart(today);
  for (let i = 0; i < n; i++) {
    out.unshift({ label: `${fmtDate(ws)} – ${fmtDate(addDays(ws, 6))}`, from: ws, to: addDays(ws, 6) });
    ws = addDays(ws, -7);
  }
  return out;
}

export function lastMonths(n, today = todayStr()) {
  const out = [];
  let ms = monthStart(today);
  for (let i = 0; i < n; i++) {
    const [y, m] = ms.split('-');
    const name = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m) - 1];
    out.unshift({ label: `${name} ${y}`, from: ms, to: monthEnd(ms) });
    ms = monthStart(addDays(ms, -1));
  }
  return out;
}

export function pendingAgeing(tasks, today = todayStr()) {
  const res = Object.fromEntries(AGE_BUCKETS.map(b => [b, 0]));
  for (const t of tasks) if (t.status !== 'done') res[ageBucket(daysBetween(t.createdDate, today))]++;
  return res;
}

export function toCSV(headers, rows) {
  const esc = v => {
    const s = v == null ? '' : String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return '﻿' + [headers.map(esc).join(','), ...rows.map(r => r.map(esc).join(','))].join('\r\n');
}

export function searchMatch(t, q) {
  if (!q) return true;
  q = q.toLowerCase();
  return [t.title, t.description, t.assignerName, t.assigneeName, t.lastRemarks, t.taskNo]
    .some(v => String(v || '').toLowerCase().includes(q));
}

// ---------------------------------------------------------------- dossier (recurring daily / weekly / monthly work)
export const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const RECURRENCES = ['Daily', 'Weekly', 'Fortnightly', 'Monthly', 'Quarterly', 'Half-yearly', 'Yearly'];
export function weekday(s) { return DAYS[new Date(toUTC(dateStr(s))).getUTCDay()]; }
// the date a "day N" task falls on in a month: clamped to month end, moved one day earlier if it is the weekly off day
export function targetInMonth(y, m, day, offDay = '') {
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  let s = `${y}-${pad(m)}-${pad(Math.min(Math.max(1, Number(day) || 1), last))}`;
  if (offDay && weekday(s) === offDay) s = addDays(s, -1);
  return s;
}
function monthAllowed(item, m) {
  const start = Number(item.month) || 1;
  const gap = { Quarterly: 3, 'Half-yearly': 6, Yearly: 12 }[item.recurrence];
  return !gap || ((m - start) % gap + gap) % gap === 0;
}
// Is this dossier item due on this date?
export function dossierDue(item, date, offDay = '') {
  if (!item || item.active === false) return false;
  const d = dateStr(date);
  const wd = weekday(d);
  const r = item.recurrence;
  if (r === 'Daily') return wd !== offDay;
  if (r === 'Weekly') return wd === item.day;
  const days = r === 'Fortnightly' ? [item.date || 1, item.date2 || Math.min(28, (Number(item.date) || 1) + 15)] : [item.date || 1];
  const [y, m] = d.split('-').map(Number);
  // the target can move back into the previous month (e.g. the 1st is an off day), so check this month and the next
  for (const [yy, mm] of [[y, m], m === 12 ? [y + 1, 1] : [y, m + 1]]) {
    if (!monthAllowed(item, mm)) continue;
    if (days.some(day => targetInMonth(yy, mm, day, offDay) === d)) return true;
  }
  return false;
}
export function dossierWhen(item) {
  const r = item.recurrence;
  if (r === 'Daily') return 'Every day';
  if (r === 'Weekly') return `Every ${item.day || '-'}`;
  if (r === 'Fortnightly') return `Dates ${item.date || 1} & ${item.date2 || Math.min(28, (Number(item.date) || 1) + 15)}`;
  if (r === 'Monthly') return `Date ${item.date || 1} every month`;
  const start = Number(item.month) || 1;
  const gap = { Quarterly: 3, 'Half-yearly': 6, Yearly: 12 }[r] || 12;
  const ms = []; for (let k = 0; k < 12 / gap; k++) ms.push(MONTHS[(start - 1 + k * gap) % 12]);
  return `Date ${item.date || 1} of ${ms.join(', ')}`;
}
// Missed (not done) weekly / monthly / … occurrences before today: they stay pending until done.
// item.done = { 'YYYY-MM-DD' (due date): {...} }; item.startDate = first date the work counts from.
export function dossierPending(item, today, offDay = '', lookbackDays = 400) {
  if (!item || item.active === false || item.recurrence === 'Daily') return [];
  const done = item.done || {};
  let d = item.startDate && item.startDate > addDays(today, -lookbackDays) ? item.startDate : addDays(today, -lookbackDays);
  const out = [];
  for (; d < today; d = addDays(d, 1)) if (!done[d] && dossierDue(item, d, offDay)) out.push({ due: d, late: daysBetween(d, today) });
  return out;
}
