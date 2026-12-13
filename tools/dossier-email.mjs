// Nightly dossier report email.
// Reads settings/dossier (emails, offDay), every active dossier item and the day's ticks,
// then emails one report: per person done / not done for the day, plus weekly/monthly work still delayed.
//
// Env: FIREBASE_SERVICE_ACCOUNT (JSON), MAIL_USER (Gmail address), MAIL_APP_PASSWORD (Gmail app password),
//      REPORT_DATE (optional YYYY-MM-DD, default = today in Pakistan), DRY_RUN=1 (write report.html, send nothing).
import admin from 'firebase-admin';
import nodemailer from 'nodemailer';
import fs from 'fs';
import { dossierDue, dossierPending, fmtDate, weekday } from '../docs/js/logic.js';

const dry = /^(1|true|yes)$/i.test(process.env.DRY_RUN || '');
const today = process.env.REPORT_DATE || new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(new Date());
if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) throw new Error('REPORT_DATE must be YYYY-MM-DD');

if (process.env.FIRESTORE_EMULATOR_HOST) admin.initializeApp({ projectId: process.env.GCLOUD_PROJECT || 'demo-tms' });
else {
  if (!process.env.FIREBASE_SERVICE_ACCOUNT) throw new Error('Secret FIREBASE_SERVICE_ACCOUNT is missing (repo Settings > Secrets and variables > Actions).');
  admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)) });
}
const db = admin.firestore();

const settingsRef = db.doc('settings/dossier');
const st = (await settingsRef.get()).data() || {};
const off = st.offDay ?? 'Fri';
const to = (st.emails || []).filter(Boolean);
const users = new Map((await db.collection('users').get()).docs.map(d => [d.id, d.data()]));
const items = (await db.collection('dossier_items').get()).docs.map(d => ({ id: d.id, ...d.data() }))
  .filter(i => i.active !== false && users.get(i.uid)?.active !== false);
const marks = new Map((await db.collection('dossier_marks').where('date', '==', today).get()).docs.map(d => [d.data().uid, d.data().items || {}]));

const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const byUser = new Map();
for (const it of items) {
  const u = byUser.get(it.uid) || { name: users.get(it.uid)?.name || it.userName || '?', dept: users.get(it.uid)?.department || '', today: [], delayed: [], doneLate: [] };
  const m = marks.get(it.uid) || {};
  if (dossierDue(it, today, off)) {
    const x = it.recurrence === 'Daily' ? m[it.id] || {} : it.done?.[today] || {};
    const done = it.recurrence === 'Daily' ? !!x.done : !!it.done?.[today];
    u.today.push({ task: it.task, rec: it.recurrence, done, at: x.at, remarks: x.remarks || m[`${it.id}@${today}`]?.remarks || '' });
  }
  for (const p of dossierPending(it, addOne(today), off)) u.delayed.push({ task: it.task, rec: it.recurrence, due: p.due, late: p.late - 1 });
  for (const [k, v] of Object.entries(m)) if (k.startsWith(it.id + '@') && v.done && v.due !== today) u.doneLate.push({ task: it.task, rec: it.recurrence, due: v.due, late: v.late, remarks: v.remarks || '' });
  byUser.set(it.uid, u);
}
// "delayed" = due before today and still not done (as of end of today): use tomorrow as the reference day
function addOne(s) { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); }
// today's own weekly/monthly work that is not done is already listed under today's work
for (const u of byUser.values()) u.delayed = u.delayed.filter(x => x.due !== today);

const people = [...byUser.values()].filter(u => u.today.length || u.delayed.length || u.doneLate.length).sort((a, b) => a.name.localeCompare(b.name));
const tot = people.reduce((a, u) => ({ due: a.due + u.today.length, done: a.done + u.today.filter(x => x.done).length, late: a.late + u.delayed.length }), { due: 0, done: 0, late: 0 });
const pct = (a, b) => (b ? Math.round(a * 100 / b) : 0);
const tm = ms => (ms ? new Date(ms).toLocaleTimeString('en-GB', { timeZone: 'Asia/Karachi', hour: '2-digit', minute: '2-digit' }) : '');
const td = 'style="border:1px solid #d8dee9;padding:6px 8px;vertical-align:top"';
const th = 'style="border:1px solid #d8dee9;padding:6px 8px;background:#1f4e8c;color:#fff;text-align:left"';
const color = p => (p >= 90 ? '#1f9d55' : p >= 60 ? '#b7791f' : '#c53030');

let html = `<div style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;color:#1f2937;max-width:900px">
<h2 style="margin:0 0 4px;color:#1f4e8c">Dossier report — ${fmtDate(today)} (${weekday(today)})</h2>
<div style="margin-bottom:12px;color:#555">Work done today: <b>${tot.done} of ${tot.due}</b> (${pct(tot.done, tot.due)}%) · Delayed weekly / monthly work: <b style="color:${tot.late ? '#c53030' : '#1f9d55'}">${tot.late}</b></div>
<table style="border-collapse:collapse;margin-bottom:18px"><tr><th ${th}>Person</th><th ${th}>Department</th><th ${th}>Work today</th><th ${th}>Done</th><th ${th}>Not done</th><th ${th}>Done %</th><th ${th}>Delayed</th></tr>
${people.map(u => { const d = u.today.filter(x => x.done).length; const p = pct(d, u.today.length);
  return `<tr><td ${td}><b>${esc(u.name)}</b></td><td ${td}>${esc(u.dept)}</td><td ${td}>${u.today.length}</td><td ${td}>${d}</td><td ${td}>${u.today.length - d}</td><td ${td}><b style="color:${color(p)}">${u.today.length ? p + '%' : '-'}</b></td><td ${td}>${u.delayed.length ? `<b style="color:#c53030">${u.delayed.length}</b>` : 0}</td></tr>`; }).join('')}
</table>`;
for (const u of people) {
  html += `<h3 style="margin:18px 0 6px;color:#1f4e8c">${esc(u.name)}${u.dept ? ` <span style="color:#777;font-weight:normal">· ${esc(u.dept)}</span>` : ''}</h3>`;
  if (u.today.length) html += `<table style="border-collapse:collapse;width:100%"><tr><th ${th}>Work today</th><th ${th}>Type</th><th ${th}>Status</th><th ${th}>Remarks</th></tr>
    ${u.today.map(x => `<tr><td ${td}>${esc(x.task)}</td><td ${td}>${esc(x.rec)}</td><td ${td}>${x.done ? `<span style="color:#1f9d55">✔ Done ${tm(x.at)}</span>` : '<b style="color:#c53030">✖ Not done</b>'}</td><td ${td}>${esc(x.remarks)}</td></tr>`).join('')}</table>`;
  if (u.doneLate.length) html += `<div style="margin-top:6px"><b>Delayed work done today:</b> ${u.doneLate.map(x => `${esc(x.task)} (due ${fmtDate(x.due)}, ${x.late} day(s) late)`).join('; ')}</div>`;
  if (u.delayed.length) html += `<table style="border-collapse:collapse;width:100%;margin-top:6px"><tr><th ${th} colspan="4" >Still delayed (not done)</th></tr>
    ${u.delayed.sort((a, b) => b.late - a.late).map(x => `<tr><td ${td}>${esc(x.task)}</td><td ${td}>${esc(x.rec)}</td><td ${td}>due ${fmtDate(x.due)}</td><td ${td}><b style="color:#c53030">${x.late} day(s) late</b></td></tr>`).join('')}</table>`;
}
if (!people.length) html += '<p>No dossier work was due today.</p>';
html += `<p style="color:#888;font-size:12px;margin-top:18px">Sent automatically by the Task Management System.</p></div>`;

const subject = `Dossier report ${fmtDate(today)}: ${tot.done}/${tot.due} done${tot.late ? `, ${tot.late} delayed` : ''}`;
console.log(subject, '| people', people.length, '| to', to.join(', ') || '(no email set)');
if (dry) { fs.writeFileSync('report.html', html); console.log('DRY RUN: report.html written, nothing sent.'); process.exit(0); }
if (!to.length) { console.log('No report email set in Dossier Setup > Email & settings. Nothing sent.'); process.exit(0); }
if (!process.env.MAIL_USER || !process.env.MAIL_APP_PASSWORD) throw new Error('Secrets MAIL_USER / MAIL_APP_PASSWORD are missing.');
try {
  const tr = nodemailer.createTransport({ service: 'gmail', auth: { user: process.env.MAIL_USER, pass: process.env.MAIL_APP_PASSWORD.replace(/\s+/g, '') } });
  await tr.sendMail({ from: `Task Management <${process.env.MAIL_USER}>`, to: to.join(', '), subject, html });
  await settingsRef.set({ lastSent: { date: today, at: Date.now(), to, error: null } }, { merge: true });
  console.log('Sent.');
} catch (e) {
  await settingsRef.set({ lastSent: { date: today, at: Date.now(), to, error: String(e.message).slice(0, 200) } }, { merge: true });
  throw e;
}
