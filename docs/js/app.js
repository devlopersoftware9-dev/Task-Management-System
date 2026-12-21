import { initializeApp, deleteApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import {
  getAuth, connectAuthEmulator, signInWithEmailAndPassword, createUserWithEmailAndPassword, signOut, onAuthStateChanged,
  updatePassword, EmailAuthProvider, reauthenticateWithCredential,
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';
import {
  initializeFirestore, connectFirestoreEmulator, memoryLocalCache, persistentLocalCache, persistentMultipleTabManager,
  doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, addDoc, collection, query, where, onSnapshot,
  serverTimestamp, writeBatch, runTransaction, arrayUnion, increment, deleteField,
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';
import { firebaseConfig, EMAIL_DOMAIN, APP_TITLE } from './firebase-config.js?v=4';
import {
  ROLES, PERM_LABELS, effectivePerms, todayStr, dateStr, fmtDate, addDays, daysBetween, slug,
  taskMetrics, groupReport, trend, lastWeeks, lastMonths, pendingAgeing, AGE_BUCKETS, toCSV, searchMatch,
  weekStart, weekEnd, monthStart, monthEnd, addMonths,
  DAYS, MONTHS, RECURRENCES, weekday, dossierDue, dossierWhen, dossierPending,
} from './logic.js?v=6';

// ---------------------------------------------------------------- helpers
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const show = (el, on = true) => (typeof el === 'string' ? $(el) : el).classList.toggle('d-none', !on);
const PRIORITY = { normal: ['Normal', 'grey'], high: ['High', 'warn'], urgent: ['Urgent', 'bad'] };

function toast(msg, type = 'primary', ms = 4000) {
  const el = document.createElement('div');
  el.className = `toast align-items-center text-bg-${type} border-0 show`;
  el.innerHTML = `<div class="d-flex"><div class="toast-body">${msg}</div><button class="btn-close btn-close-white me-2 m-auto"></button></div>`;
  $('#toasts').appendChild(el);
  el.querySelector('button').onclick = () => el.remove();
  setTimeout(() => el.remove(), ms);
  return el;
}

function askConfirm(html, yes = 'Yes') {
  return new Promise(res => {
    const m = bootstrap.Modal.getOrCreateInstance('#confirmModal');
    $('#confirmText').innerHTML = html;
    $('#confirmYes').textContent = yes;
    let answered = false;
    $('#confirmYes').onclick = () => { answered = true; m.hide(); res(true); };
    $('#confirmModal').addEventListener('hidden.bs.modal', () => { if (!answered) res(false); }, { once: true });
    m.show();
  });
}

// Button feedback: "Saving…" -> "✔ Saved" / "✖ Not saved"
async function busy(btn, fn, okText = '✔ Saved') {
  const old = btn ? btn.innerHTML : '';
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner-border spinner-border-sm"></span> Saving…'; }
  try {
    const r = await fn();
    if (btn) { btn.innerHTML = okText; setTimeout(() => { btn.innerHTML = old; btn.disabled = false; }, 1200); }
    return r;
  } catch (e) {
    console.error(e);
    if (btn) { btn.innerHTML = '✖ Not saved'; setTimeout(() => { btn.innerHTML = old; btn.disabled = false; }, 1800); }
    toast(esc(friendlyError(e)), 'danger', 7000);
    throw e;
  }
}

function friendlyError(e) {
  const c = e?.code || '';
  if (c.includes('invalid-credential') || c.includes('wrong-password') || c.includes('user-not-found')) return 'Wrong username or password.';
  if (c.includes('email-already-in-use')) return 'This username already exists.';
  if (c.includes('weak-password')) return 'Password must be at least 6 characters.';
  if (c.includes('permission-denied')) return 'You do not have permission for this action.';
  if (c.includes('too-many-requests')) return 'Too many attempts. Please try again later.';
  if (c.includes('unavailable') || c.includes('network')) return 'Please check your internet connection.';
  return e?.message || String(e);
}

function readForm(form) {
  const o = {};
  for (const el of form.elements) {
    if (!el.name) continue;
    if (el.type === 'radio') { if (el.checked) o[el.name] = el.value; continue; }
    if (el.type === 'checkbox') {
      if (el.value && el.value !== 'on') { (o[el.name] ||= []); if (el.checked) o[el.name].push(el.value); } else o[el.name] = el.checked;
      continue;
    }
    o[el.name] = el.value.trim();
  }
  return o;
}

// ---------------------------------------------------------------- firebase
// ?emulator=1 on localhost -> local Firebase emulator (testing only)
const EMU = new URLSearchParams(location.search).has('emulator') && ['localhost', '127.0.0.1'].includes(location.hostname);
const cfg = EMU ? { ...firebaseConfig, apiKey: 'demo-key', projectId: 'demo-tms', authDomain: 'demo-tms.firebaseapp.com' } : firebaseConfig;
const configured = EMU || !String(firebaseConfig.apiKey).startsWith('PASTE');
let fbApp, auth, db;
const S = {
  uid: null, me: null, perms: {}, users: new Map(),
  inbox: new Map(), assigned: new Map(), allPending: new Map(),
  completed: null, reportTasks: null, notifs: [], unsubs: [], firstNotif: true,
  report: { tab: 'assignee', from: '', to: '', dept: '' }, filters: {},
  dos: { items: new Map(), mark: null, markDate: '', settings: {}, unsubMark: null, all: null, tab: 'report', user: '' },
};

document.title = APP_TITLE;

if (!configured) {
  show('#loading', false); show('#configScreen');
} else {
  fbApp = initializeApp(cfg);
  auth = getAuth(fbApp);
  try {
    db = initializeFirestore(fbApp, { localCache: EMU ? memoryLocalCache() : persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });
  } catch { db = initializeFirestore(fbApp, {}); }
  if (EMU) { connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true }); connectFirestoreEmulator(db, '127.0.0.1', 8080); }
  onAuthStateChanged(auth, onAuth);
}

const emailFor = username => username.includes('@') ? username.trim().toLowerCase() : `${slug(username)}@${EMAIL_DOMAIN}`;

let settingUp = false; // first-time setup writes the profile itself; don't sign out meanwhile
async function onAuth(user) {
  if (settingUp) return;
  stopListeners();
  if (!user) return showLogin();
  try {
    const snap = await getDoc(doc(db, 'users', user.uid));
    if (!snap.exists() || snap.data().active === false) {
      await signOut(auth);
      showLogin(snap.exists() ? 'Your account is disabled. Please contact the Super Admin.' : 'Your profile was not found. Please contact the Super Admin.');
      return;
    }
    S.uid = user.uid;
    S.me = { id: user.uid, ...snap.data() };
    S.perms = effectivePerms(S.me);
    startApp();
  } catch (e) {
    console.error(e);
    showLogin(friendlyError(e));
  }
}

async function showLogin(msg = '') {
  show('#loading', false); show('#app', false); show('#authScreen');
  $('#loginErr').textContent = msg;
  try {
    const setup = await getDoc(doc(db, 'settings', 'setup'));
    const needSetup = !setup.exists();
    show('#setupForm', needSetup); show('#loginForm', !needSetup);
  } catch (e) { console.warn(e); show('#loginForm'); }
}

$('#loginForm').addEventListener('submit', async e => {
  e.preventDefault();
  const f = readForm(e.target);
  const btn = e.target.querySelector('button');
  btn.disabled = true; $('#loginErr').textContent = '';
  try { await signInWithEmailAndPassword(auth, emailFor(f.username), f.password); }
  catch (err) { $('#loginErr').textContent = friendlyError(err); }
  finally { btn.disabled = false; }
});

$('#setupForm').addEventListener('submit', async e => {
  e.preventDefault();
  const f = readForm(e.target);
  const btn = e.target.querySelector('button');
  btn.disabled = true; $('#setupErr').textContent = '';
  settingUp = true;
  try {
    let cred;
    try { cred = await createUserWithEmailAndPassword(auth, emailFor(f.username), f.password); }
    catch (err) {
      // login already made by an earlier half-finished attempt: sign in with it and finish the profile
      if (!String(err.code).includes('email-already-in-use')) throw err;
      cred = await signInWithEmailAndPassword(auth, emailFor(f.username), f.password);
    }
    const b = writeBatch(db);
    b.set(doc(db, 'users', cred.user.uid), {
      name: f.name, username: f.username, username_lc: slug(f.username), email: emailFor(f.username),
      role: 'superadmin', perms: ROLES.superadmin.perms, department: '', designation: 'Super Admin',
      active: true, createdAt: serverTimestamp(),
    });
    b.set(doc(db, 'settings', 'setup'), { done: true, by: cred.user.uid, at: serverTimestamp() });
    await b.commit();
    location.reload();
  } catch (err) {
    settingUp = false;
    $('#setupErr').textContent = friendlyError(err); btn.disabled = false;
    if (auth.currentUser) signOut(auth).catch(() => {});
  }
});

$('#logoutBtn').onclick = async () => { stopListeners(); await signOut(auth); location.hash = ''; };

// ---------------------------------------------------------------- data
function normTask(d) {
  const t = { id: d.id, ...d.data() };
  t.createdDate = t.createdDate || dateStr(t.createdAt) || todayStr();
  t.history = t.history || [];
  return t;
}

function stopListeners() { S.unsubs.forEach(u => u()); S.unsubs = []; }

function listen(q, map, after) {
  S.unsubs.push(onSnapshot(q, snap => {
    map.clear();
    snap.forEach(d => map.set(d.id, normTask(d)));
    after?.();
  }, err => { console.error(err); toast(esc(friendlyError(err)), 'danger'); }));
}

function startApp() {
  show('#loading', false); show('#authScreen', false); show('#app');
  $('#meName').textContent = S.me.name;
  $('#meRole').textContent = `${ROLES[S.me.role]?.label || S.me.role}${S.me.department ? ' · ' + S.me.department : ''}`;
  S.completed = null; S.reportTasks = null; S.firstNotif = true;

  const tasks = collection(db, 'tasks');
  const rerender = () => { renderNav(); refreshPage(); };
  S.unsubs.push(onSnapshot(collection(db, 'users'), snap => {
    S.users.clear(); snap.forEach(d => S.users.set(d.id, { id: d.id, ...d.data() }));
    const mine = S.users.get(S.uid);
    if (mine && mine.active === false) { signOut(auth); return; }
    if (mine) { S.me = mine; S.perms = effectivePerms(mine); }
    rerender();
  }));
  listen(query(tasks, where('assigneeUid', '==', S.uid), where('status', '==', 'pending')), S.inbox, rerender);
  listen(query(tasks, where('assignerUid', '==', S.uid), where('status', '==', 'pending')), S.assigned, rerender);
  if (S.perms.viewAll) listen(query(tasks, where('status', '==', 'pending')), S.allPending, rerender);
  // dossier: my recurring work, today's ticks, settings (weekly off day)
  S.dos.items.clear(); S.dos.all = null; S.dos.markDate = '';
  S.unsubs.push(onSnapshot(query(collection(db, 'dossier_items'), where('uid', '==', S.uid)), snap => {
    S.dos.items.clear(); snap.forEach(d => S.dos.items.set(d.id, { id: d.id, ...d.data() }));
    rerender();
  }, e => console.warn('dossier', e.code)));
  S.unsubs.push(onSnapshot(doc(db, 'settings', 'dossier'), d => { S.dos.settings = d.exists() ? d.data() : {}; rerender(); }, () => {}));
  watchDossierDay();
  startCash();

  S.unsubs.push(onSnapshot(query(collection(db, 'notifications'), where('toUid', '==', S.uid)), snap => {
    S.notifs = snap.docs.map(d => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (b.at?.toMillis?.() || Date.now()) - (a.at?.toMillis?.() || Date.now()));
    if (!S.firstNotif) {
      snap.docChanges().filter(c => c.type === 'added' && !c.doc.metadata.hasPendingWrites).forEach(c => alertNotif(c.doc.data()));
    }
    S.firstNotif = false;
    renderNotifs();
    renderNav(); refreshPage();
  }));

  registerSW();
  renderNav();
  route();
}

// ---------------------------------------------------------------- notifications
let swReg = null;
async function registerSW() {
  if ('serviceWorker' in navigator) {
    try { swReg = await navigator.serviceWorker.register('sw.js'); } catch (e) { console.warn('sw', e); }
  }
  updateNotifBtn();
}
function updateNotifBtn() {
  const b = $('#enableNotifBtn');
  if (!('Notification' in window)) { b.classList.add('d-none'); return; }
  b.classList.toggle('d-none', Notification.permission === 'granted');
}
$('#enableNotifBtn').onclick = async () => {
  const p = await Notification.requestPermission();
  updateNotifBtn();
  toast(p === 'granted' ? 'Alerts are on. You will get alerts while the app is open or in the background.' : 'Alert permission was not given.', p === 'granted' ? 'success' : 'warning');
};

function alertNotif(n) {
  toast(`<b>${esc(n.fromName)}</b>: ${esc(n.text)}`, 'dark', 7000);
  try { navigator.vibrate?.(200); } catch {}
  if ('Notification' in window && Notification.permission === 'granted') {
    const opts = { body: `${n.fromName}: ${n.text}`, icon: 'icon.svg', tag: n.taskId, data: { taskId: n.taskId } };
    if (swReg) swReg.showNotification(n.taskTitle || APP_TITLE, opts).catch(() => {});
    else try { new Notification(n.taskTitle || APP_TITLE, opts); } catch {}
  }
}

function renderNotifs() {
  const c = S.notifs.length;
  $('#bellCount').textContent = c > 99 ? '99+' : c;
  show('#bellCount', c > 0);
  document.title = (c ? `(${c}) ` : '') + APP_TITLE;
  $('#notifList').innerHTML = c ? S.notifs.map(n => `
    <div class="notif unread" data-id="${n.id}" data-task="${esc(n.taskId)}" data-link="${esc(n.link || '')}">
      <div><b>${esc(n.fromName)}</b> · <span class="text-muted small">${esc(n.taskNo || '')}</span></div>
      <div>${esc(n.text)}</div>
      <div class="w">${esc(n.taskTitle)} · ${n.at?.toDate ? n.at.toDate().toLocaleString() : ''}</div>
    </div>`).join('') : '<div class="empty m-3"><i class="bi bi-bell-slash"></i>No new notifications</div>';
  $$('#notifList .notif').forEach(el => el.onclick = () => {
    bootstrap.Offcanvas.getOrCreateInstance('#notifPanel').hide();
    if (el.dataset.task) openTask(el.dataset.task); // openTask clears this task's notifications
    else { dropNotif(el.dataset.id); if (el.dataset.link) location.hash = el.dataset.link; }
  });
}
$('#bellBtn').onclick = () => bootstrap.Offcanvas.getOrCreateInstance('#notifPanel').show();
$('#markAllRead').onclick = async () => {
  if (!S.notifs.length) return;
  const b = writeBatch(db);
  S.notifs.slice(0, 450).forEach(n => b.delete(doc(db, 'notifications', n.id)));
  await b.commit().catch(e => toast(esc(friendlyError(e)), 'danger'));
};

async function notify(toUid, t, type, text) {
  if (!toUid || toUid === S.uid) return;
  try {
    await addDoc(collection(db, 'notifications'), {
      toUid, fromUid: S.uid, fromName: S.me.name, taskId: t.id, taskNo: t.taskNo || '', taskTitle: t.title || '',
      type, text: String(text).slice(0, 300), at: serverTimestamp(),
    });
  } catch (e) { console.warn('notify failed', e); }
}

// ---------------------------------------------------------------- navigation
const PAGES = {
  inbox: { label: 'My Tasks', short: 'My Tasks', icon: 'inbox', ok: () => taskUser(), count: () => S.inbox.size, src: () => S.inbox,
    help: 'Tasks assigned TO you by others. Open a task to set your target date, give updates or mark it Done.' },
  assigned: { label: 'Assigned by Me', short: 'Assigned', icon: 'send', ok: () => S.perms.assign || S.assigned.size > 0, count: () => S.assigned.size, src: () => S.assigned,
    help: 'Tasks YOU gave to others. Blue rows have a new response (date, remarks or Done) — open them to read.' },
  all: { label: 'All Pending', short: 'All', icon: 'list-task', ok: () => S.perms.viewAll, count: () => S.allPending.size, src: () => S.allPending,
    help: 'Every pending task in the system, from all assigners.' },
  completed: { label: 'Completed', short: 'Done', icon: 'check2-circle', ok: () => taskUser(), newOnly: true },
  reports: { label: 'Reports', short: 'Reports', icon: 'bar-chart-line', ok: () => S.perms.reports },
  dossier: { label: 'My Dossier', short: 'Dossier', icon: 'journal-check', ok: () => S.dos.items.size > 0, count: () => dossierLeft(),
    help: 'Your fixed work for TODAY, and weekly / monthly work that is still not done (Delayed). Tick each one when done.' },
  dossierAdmin: { label: 'Dossier Setup', short: 'Setup', icon: 'journal-text', ok: () => !!S.perms.dossier },
  cash: { label: 'Cash Book', short: 'Cash', icon: 'cash-coin', ok: () => hasCash(), count: () => cashCount() },
  users: { label: 'Users & Access', short: 'Users', icon: 'people', ok: () => S.me?.role === 'superadmin' },
  backup: { label: 'Backup & Archive', short: 'Backup', icon: 'archive', ok: () => !!S.perms.backup },
  profile: { label: 'Profile', short: 'Profile', icon: 'person', ok: () => true, hidden: true },
};
// cashier / accounts-only users don't use tasks, unless someone has given them a task
const taskUser = () => !['cashier', 'accounts'].includes(S.me?.role) || S.inbox.size > 0 || !!S.perms.assign;
const currentPage = () => {
  const p = location.hash.replace('#', '').split('/')[0];
  return PAGES[p]?.ok() ? p : Object.keys(PAGES).find(k => PAGES[k].ok() && !PAGES[k].hidden) || 'profile';
};

function renderNav() {
  if (!S.me) return;
  const cur = currentPage();
  const items = Object.entries(PAGES).filter(([, p]) => p.ok() && !p.hidden);
  const newIds = new Set(S.notifs.map(n => n.taskId));
  const badge = p => {
    const nNew = p.src ? [...p.src().keys()].filter(id => newIds.has(id)).length
      : p.newOnly ? S.notifs.filter(n => n.type === 'done' && !S.inbox.has(n.taskId) && !S.assigned.has(n.taskId)).length : 0;
    const n = p.count?.();
    return (nNew ? `<span class="badge rounded-pill bg-primary" title="New responses">${nNew} new</span>` : '')
      + (n ? `<span class="badge rounded-pill bg-secondary ${nNew ? 'ms-1' : ''}" title="Pending">${n}</span>` : '');
  };
  $('#sidebar').innerHTML = items.map(([k, p]) => `<a href="#${k}" class="${k === cur ? 'active' : ''}"><i class="bi bi-${p.icon}"></i>${p.label}${badge(p)}</a>`).join('')
    + `<a href="#profile" class="${cur === 'profile' ? 'active' : ''}"><i class="bi bi-person"></i>Profile</a>`;
  const bItems = items.length < 5 ? [...items, ['profile', PAGES.profile]] : items.slice(0, 5);
  // mobile: one small badge — blue "new" count if any, otherwise pending count
  const badgeShort = p => { const b = badge(p); const m = b.match(/<span[^>]*bg-primary[^>]*>(\d+) new<\/span>/);
    return m ? `<span class="badge rounded-pill bg-primary">${m[1]}</span>` : b; };
  const extra = $('#menuExtra');
  if (extra) extra.innerHTML = items.filter(([k]) => ['users', 'backup', 'reports', 'dossier', 'dossierAdmin', 'cash'].includes(k))
    .map(([k, p]) => `<li><a class="dropdown-item" href="#${k}"><i class="bi bi-${p.icon}"></i> ${p.label}</a></li>`).join('');
  $('#bottomnav').innerHTML = bItems.map(([k, p]) => `<a href="#${k}" class="${k === cur ? 'active' : ''}"><i class="bi bi-${p.icon}"></i>${p.short}${badgeShort(p)}</a>`).join('');
}

window.addEventListener('hashchange', route);
function route() { if (!S.me) return; renderNav(); renderPage(true); window.scrollTo(0, 0); }
let refreshTimer = null;
function refreshPage() { clearTimeout(refreshTimer); refreshTimer = setTimeout(() => renderPage(false), 80); }

function renderPage(fresh) {
  const p = currentPage();
  const c = $('#content');
  // keep typing focus/scroll when live data refreshes
  if (!fresh && ['reports', 'profile', 'completed', 'backup', 'dossierAdmin'].includes(p)) return;
  // while typing a remark, only refresh the counters (keeps the cursor in place)
  if (!fresh && p === 'dossier' && document.activeElement?.classList?.contains('dos-rem')) { dosStats(); return; }
  if (!fresh && p === 'users' && $('#modal').classList.contains('show')) return;
  // cash page: don't redraw while typing, or on the report / settings tabs (loaded on demand)
  if (!fresh && p === 'cash' && (['report', 'settings'].includes(S.cash.tab) || document.activeElement?.closest?.('#cashBody form') || $('#modal').classList.contains('show'))) return;
  const y = window.scrollY;
  ({ inbox: () => renderTaskPage(c, 'inbox'), assigned: () => renderTaskPage(c, 'assigned'), all: () => renderTaskPage(c, 'all'),
    completed: () => renderCompleted(c), reports: () => renderReports(c), users: () => renderUsers(c), backup: () => renderBackup(c), dossier: () => renderDossier(c), dossierAdmin: () => renderDossierAdmin(c), cash: () => renderCash(c), profile: () => renderProfile(c) })[p]();
  if (!fresh) window.scrollTo(0, y);
}

// ---------------------------------------------------------------- new responses (= unread notifications per task)
function newFor(taskId) { return S.notifs.filter(n => n.taskId === taskId); }
function newAction(n) {
  if (n.type === 'update') return /^Target date set/.test(n.text) ? 'set the target date' : /^Target date changed/.test(n.text) ? 'changed the target date' : 'gave an update';
  return { assigned: 'assigned you a task', done: 'completed the task', comment: 'sent a remark', reopen: 'reopened the task', edit: 'edited the task' }[n.type] || 'responded';
}
const deleting = new Set();
function dropNotif(id) {
  if (!id || deleting.has(id)) return;
  deleting.add(id);
  deleteDoc(doc(db, 'notifications', id)).catch(() => {}).finally(() => setTimeout(() => deleting.delete(id), 10000));
}
function clearNew(taskId) {
  newFor(taskId).forEach(n => dropNotif(n.id));
}

// ---------------------------------------------------------------- task lists

function personOptions(selected = '', { onlyActive = false } = {}) {
  return [...S.users.values()].filter(u => !onlyActive || u.active !== false).sort((a, b) => a.name.localeCompare(b.name))
    .map(u => `<option value="${u.id}" ${u.id === selected ? 'selected' : ''}>${esc(u.name)}${u.department ? ' · ' + esc(u.department) : ''}${u.active === false ? ' (disabled)' : ''}</option>`).join('');
}

// Report-style task list: grouped by person (collapsible), one compact row per task.
S.collapsed ||= new Set();
function taskRow(t) {
  const fresh = newFor(t.id);
  const m = taskMetrics(t);
  const done = t.status === 'done';
  const due = t.currentDue || t.initialDue;
  const [pl, pc] = PRIORITY[t.priority] || PRIORITY.normal;
  const age = done ? m.daysTaken : m.pendingDays;
  const ageCls = done ? 'ok' : age > 14 ? 'bad' : age > 7 ? 'warn' : 'grey';
  let status;
  if (done) status = m.onTimeFirst ? '<span class="chip ok">Done · on time</span>' : `<span class="chip bad">Done · ${m.lateDays}d late</span>`;
  else if (!due) status = '<span class="chip warn">Waiting for date</span>';
  else if (m.isOverdue) status = `<span class="chip bad">Overdue ${m.overdueDays}d</span>`;
  else if (due === todayStr()) status = '<span class="chip warn">Due today</span>';
  else status = '<span class="chip">Pending</span>';
  const n0 = fresh[0];
  return `<tr class="trow ${fresh.length ? 'has-new' : ''} ${!done && m.isOverdue ? 'overdue' : ''}" data-id="${t.id}">
    <td data-label="Task ID" class="nowrap"><b>${esc(t.taskNo || '')}</b>${t.priority && t.priority !== 'normal' ? `<div><span class="chip ${pc}">${pl}</span></div>` : ''}</td>
    <td data-label="Title & instructions" class="tt-title">
      ${n0 ? `<div class="new-pill"><span class="dot"></span>NEW · ${esc(n0.fromName)} ${newAction(n0)}${fresh.length > 1 ? ` (+${fresh.length - 1})` : ''}</div>` : ''}
      <b>${esc(t.title)}</b>${t.description ? `<div class="tt-desc">${esc(t.description)}</div>` : ''}</td>
    <td data-label="Assigner">${esc(t.assignerName)}</td>
    <td data-label="Assignee">${esc(t.assigneeName)}</td>
    <td data-label="Assigned" class="nowrap">${fmtDate(t.createdDate)}</td>
    ${done ? `<td data-label="Completed" class="nowrap">${fmtDate(t.completedDate)}</td>`
      : `<td data-label="Target date" class="nowrap">${due ? fmtDate(due) : '<span class="text-muted">not set</span>'}${m.dueChanges ? `<div class="small text-muted">changed ${m.dueChanges}x</div>` : ''}</td>`}
    <td data-label="${done ? 'Days taken' : 'Aging'}"><span class="chip ${ageCls}">${age} day${age === 1 ? '' : 's'}</span></td>
    <td data-label="Remarks" class="tt-rem">${t.lastRemarks ? esc(t.lastRemarks) : '<span class="text-muted">-</span>'}</td>
    <td data-label="Status">${status}</td>
    <td data-label="Log"><button class="btn btn-sm btn-outline-primary no-busy nowrap" title="Open task & full log"><i class="bi bi-clock-history"></i> ${(t.history || []).length}</button></td>
  </tr>`;
}
function taskTable(list, groupBy, done = false) {
  const head = ['Task ID', 'Title & instructions', 'Assigner', 'Assignee', 'Assigned', done ? 'Completed' : 'Target date', done ? 'Days taken' : 'Aging', 'Remarks', 'Status', 'Log'];
  const W = [6, 24, 8, 8, 9, 9, 7, 12, 10, 7];
  const thead = `<colgroup>${W.map(w => `<col style="width:${w}%">`).join('')}</colgroup><thead><tr>${head.map(h => `<th>${h}</th>`).join('')}</tr></thead>`;
  if (groupBy === 'none') return `<div class="tgroup"><div class="table-wrap"><table class="table tbl-cards ttable">${thead}<tbody>${list.map(taskRow).join('')}</tbody></table></div></div>`;
  const key = groupBy === 'assigner' ? ['assignerUid', 'assignerName', 'Assigner'] : ['assigneeUid', 'assigneeName', 'Assignee'];
  const groups = new Map();
  list.forEach(t => { const g = groups.get(t[key[0]]) || { name: t[key[1]] || '?', list: [] }; g.list.push(t); groups.set(t[key[0]], g); });
  return [...groups.entries()].sort((a, b) => a[1].name.localeCompare(b[1].name)).map(([id, g]) => {
    const ck = groupBy + ':' + id + (done ? ':d' : '');
    const closed = S.collapsed.has(ck);
    const nNew = g.list.filter(t => newFor(t.id).length).length;
    const nOver = done ? 0 : g.list.filter(t => taskMetrics(t).isOverdue).length;
    return `<div class="tgroup ${closed ? 'closed' : ''}">
      <div class="tgroup-h" data-ck="${esc(ck)}" role="button">
        <span><i class="bi bi-person"></i> ${key[2]}: <b>${esc(g.name)}</b> <span class="badge bg-primary">${g.list.length} task${g.list.length > 1 ? 's' : ''}</span>
          ${nNew ? `<span class="badge bg-info text-dark">${nNew} new</span>` : ''}${nOver ? ` <span class="badge bg-danger">${nOver} overdue</span>` : ''}</span>
        <span class="small text-primary">${closed ? 'Expand' : 'Collapse'} <i class="bi bi-chevron-${closed ? 'down' : 'up'}"></i></span>
      </div>
      <div class="table-wrap"><table class="table tbl-cards ttable">${thead}<tbody>${g.list.map(taskRow).join('')}</tbody></table></div>
    </div>`;
  }).join('');
}
function bindTaskTable(root, redraw) {
  $$('tr.trow', root).forEach(el => el.onclick = e => { if (!e.target.closest('a')) openTask(el.dataset.id); });
  $$('.tgroup-h', root).forEach(h => h.onclick = () => { const k = h.dataset.ck; S.collapsed.has(k) ? S.collapsed.delete(k) : S.collapsed.add(k); redraw(); });
}
function groupSelect(id, val) {
  return `<select class="form-select" id="${id}" title="Group by">${[['assignee', 'Group by assignee'], ['assigner', 'Group by assigner'], ['none', 'No grouping']]
    .map(([v, l]) => `<option value="${v}" ${v === val ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
}

function renderTaskPage(c, kind) {
  const src = { inbox: S.inbox, assigned: S.assigned, all: S.allPending }[kind];
  const f = S.filters[kind] ||= { q: '', person: '', show: '', sort: 'pending' };
  f.group ||= kind === 'inbox' ? 'assigner' : 'assignee';
  const title = PAGES[kind].label;
  const personField = kind === 'inbox' ? 'assignerUid' : kind === 'assigned' ? 'assigneeUid' : 'assigneeUid';
  const personLabel = kind === 'inbox' ? 'All assigners' : 'All assignees';
  const today = todayStr();
  let list = [...src.values()];
  const all = list;
  list = list.filter(t => searchMatch(t, f.q) && (!f.person || t[personField] === f.person || (kind === 'all' && t.assignerUid === f.person)));
  const due = t => t.currentDue || t.initialDue || '9999';
  if (f.show === 'overdue') list = list.filter(t => due(t) < today);
  if (f.show === 'today') list = list.filter(t => due(t) === today);
  if (f.show === 'week') list = list.filter(t => due(t) >= today && due(t) <= addDays(today, 7));
  if (f.show === 'noupdate') list = list.filter(t => !(t.updatesCount > 0));
  if (f.show === 'nodate') list = list.filter(t => !(t.currentDue || t.initialDue));
  if (f.show === 'new') list = list.filter(t => newFor(t.id).length);
  const sorters = {
    pending: (a, b) => a.createdDate.localeCompare(b.createdDate),
    due: (a, b) => due(a).localeCompare(due(b)),
    new: (a, b) => b.createdDate.localeCompare(a.createdDate) || (b.taskNo || '').localeCompare(a.taskNo || ''),
    updated: (a, b) => (b.lastUpdateAt?.toMillis?.() || 0) - (a.lastUpdateAt?.toMillis?.() || 0),
  };
  const hasNew = t => (newFor(t.id).length ? 0 : 1);
  list.sort((a, b) => hasNew(a) - hasNew(b) || (sorters[f.sort] || sorters.pending)(a, b)); // new responses always on top
  const newCount = all.filter(t => newFor(t.id).length).length;
  const people = [...new Set(all.map(t => t[personField]))];
  const overdue = all.filter(t => due(t) < today).length;
  const dueToday = all.filter(t => due(t) === today).length;
  const noDate = all.filter(t => !(t.currentDue || t.initialDue)).length;

  const hadFocus = document.activeElement?.id === 'fq';
  c.innerHTML = `
    <div class="page-head"><div><h4>${title}</h4><div class="text-muted small">${PAGES[kind].help}</div></div>
      ${S.perms.assign ? '<button class="btn btn-primary no-busy" id="newTaskBtn"><i class="bi bi-plus-lg"></i> New Task</button>' : ''}</div>
    <div class="stats">
      <div class="stat new ${newCount ? 'on' : ''}" id="newTile" role="button" title="Show only tasks with a new response"><div class="v">${newCount}</div><div class="l">New responses</div></div>
      <div class="stat"><div class="v">${all.length}</div><div class="l">Pending</div></div>
      <div class="stat bad"><div class="v">${overdue}</div><div class="l">Overdue</div></div>
      <div class="stat warn"><div class="v">${dueToday}</div><div class="l">Due today</div></div>
      <div class="stat warn"><div class="v">${noDate}</div><div class="l">Waiting for target date</div></div>
    </div>
    <div class="filters">
      <input class="form-control" id="fq" placeholder="Search…" value="${esc(f.q)}">
      <select class="form-select" id="fperson"><option value="">${personLabel}</option>${people.map(id => {
        const u = S.users.get(id); const name = u?.name || all.find(t => t[personField] === id)?.[kind === 'inbox' ? 'assignerName' : 'assigneeName'] || id;
        return `<option value="${id}" ${id === f.person ? 'selected' : ''}>${esc(name)}</option>`; }).join('')}</select>
      <select class="form-select" id="fshow">
        <option value="">Show all</option><option value="overdue">Overdue only</option><option value="today">Due today</option>
        <option value="week">Due in next 7 days</option><option value="noupdate">No update yet</option><option value="nodate">Waiting for target date</option><option value="new">New responses only</option></select>
      <select class="form-select" id="fsort">
        <option value="pending">Oldest first</option><option value="due">By due date</option>
        <option value="new">Newest first</option><option value="updated">Latest update first</option></select>
      ${groupSelect('fgroup', f.group)}
    </div>
    ${list.length ? taskTable(list, f.group)
      : `<div class="empty"><i class="bi bi-emoji-smile"></i>${all.length ? 'No tasks match this filter' : 'No pending tasks'}</div>`}`;
  $('#fshow').value = f.show; $('#fsort').value = f.sort;
  $('#newTile').onclick = () => { f.show = f.show === 'new' ? '' : 'new'; renderTaskPage(c, kind); };
  const fq = $('#fq');
  fq.oninput = () => { f.q = fq.value; renderTaskPage(c, kind); };
  if (hadFocus) { fq.focus(); fq.setSelectionRange(fq.value.length, fq.value.length); }
  $('#fperson').onchange = e => { f.person = e.target.value; renderTaskPage(c, kind); };
  $('#fshow').onchange = e => { f.show = e.target.value; renderTaskPage(c, kind); };
  $('#fsort').onchange = e => { f.sort = e.target.value; renderTaskPage(c, kind); };
  $('#fgroup').onchange = e => { f.group = e.target.value; renderTaskPage(c, kind); };
  $('#newTaskBtn')?.addEventListener('click', () => openTaskForm());
  bindTaskTable(c, () => renderTaskPage(c, kind));
}

// ---------------------------------------------------------------- completed
async function loadCompleted(force = false) {
  if (S.completed && !force) return S.completed;
  const tasks = collection(db, 'tasks');
  const qs = S.perms.viewAll ? [query(tasks, where('status', '==', 'done'))]
    : [query(tasks, where('assigneeUid', '==', S.uid), where('status', '==', 'done')),
      query(tasks, where('assignerUid', '==', S.uid), where('status', '==', 'done'))];
  const map = new Map();
  for (const q of qs) (await getDocs(q)).forEach(d => map.set(d.id, normTask(d)));
  S.completed = map;
  return map;
}

async function renderCompleted(c, force = false) {
  c.innerHTML = '<div class="text-center p-4"><div class="spinner-border text-primary"></div></div>';
  try { await loadCompleted(force); } catch (e) { c.innerHTML = `<div class="alert alert-danger">${esc(friendlyError(e))}</div>`; return; }
  const f = S.filters.completed ||= { q: '', person: '', from: monthStart(todayStr()), to: '' };
  f.group ||= 'assignee';
  const draw = () => {
    const all = [...S.completed.values()];
    const list = all.filter(t => searchMatch(t, f.q) && (!f.person || t.assigneeUid === f.person || t.assignerUid === f.person)
      && (!f.from || t.completedDate >= f.from) && (!f.to || t.completedDate <= f.to))
      .sort((a, b) => (b.completedDate || '').localeCompare(a.completedDate || ''));
    const ms = list.map(t => taskMetrics(t));
    const avg = ms.length ? (ms.reduce((s, m) => s + m.daysTaken, 0) / ms.length).toFixed(1) : 0;
    const onTime = ms.filter(m => m.onTimeFirst).length;
    const people = new Map();
    all.forEach(t => { people.set(t.assigneeUid, t.assigneeName); people.set(t.assignerUid, t.assignerName); });
    $('#cList').innerHTML = `
      <div class="stats">
        <div class="stat ok"><div class="v">${list.length}</div><div class="l">Completed</div></div>
        <div class="stat"><div class="v">${ms.length ? avg : '-'}</div><div class="l">Average days</div></div>
        <div class="stat ok"><div class="v">${list.length ? Math.round(onTime / list.length * 100) : 0}%</div><div class="l">On time (first committed date)</div></div>
      </div>
      ${list.length ? taskTable(list, f.group, true) : '<div class="empty"><i class="bi bi-inbox"></i>No completed tasks in this period</div>'}`;
    bindTaskTable($('#cList'), draw);
    if (!$('#cperson').dataset.filled) {
      $('#cperson').innerHTML = '<option value="">Everyone</option>' + [...people].sort((a, b) => String(a[1]).localeCompare(String(b[1])))
        .map(([id, n]) => `<option value="${id}" ${id === f.person ? 'selected' : ''}>${esc(n)}</option>`).join('');
      $('#cperson').dataset.filled = 1;
    }
  };
  c.innerHTML = `
    <div class="page-head"><h4>Completed Tasks</h4><button class="btn btn-outline-secondary btn-sm no-busy" id="cRefresh"><i class="bi bi-arrow-clockwise"></i> Refresh</button></div>
    <div class="filters">
      <input class="form-control" id="cq" placeholder="Search…" value="${esc(f.q)}">
      <select class="form-select" id="cperson"></select>
      <input type="date" class="form-control" id="cfrom" value="${f.from}" title="From">
      <input type="date" class="form-control" id="cto" value="${f.to}" title="To">
      ${groupSelect('cgroup', f.group)}
    </div><div id="cList"></div>`;
  $('#cq').oninput = e => { f.q = e.target.value; draw(); };
  $('#cperson').onchange = e => { f.person = e.target.value; draw(); };
  $('#cfrom').onchange = e => { f.from = e.target.value; draw(); };
  $('#cto').onchange = e => { f.to = e.target.value; draw(); };
  $('#cgroup').onchange = e => { f.group = e.target.value; draw(); };
  $('#cRefresh').onclick = () => renderCompleted(c, true);
  draw();
}

// ---------------------------------------------------------------- task form (create / edit)
function openModal(title, html, size = 'modal-lg') {
  $('#modalTitle').innerHTML = title;
  $('#modalBody').innerHTML = html;
  const dlg = $('#modal .modal-dialog');
  dlg.className = `modal-dialog ${size} modal-dialog-scrollable modal-fullscreen-sm-down`;
  const m = bootstrap.Modal.getOrCreateInstance('#modal');
  if (modalHiding) $('#modal').addEventListener('hidden.bs.modal', () => m.show(), { once: true });
  else m.show();
  return m;
}
let modalHiding = false;
$('#modal').addEventListener('hide.bs.modal', () => { modalHiding = true; });
$('#modal').addEventListener('hidden.bs.modal', () => { modalHiding = false; });
const closeModal = () => bootstrap.Modal.getOrCreateInstance('#modal').hide();

// ---------------------------------------------------------------- attachments
// Free plan has no file storage, so files are kept as compressed data in Firestore (1 file = 1 document).
const MAX_FILES = 5, MAX_RAW = 700 * 1024;
const fileInput = (label = 'Attachments') => `<div class="mb-2"><label class="form-label">${label} <span class="text-muted small">(optional)</span></label>
  <input type="file" class="form-control" name="files" multiple accept="image/*,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv,.zip">
  <div class="form-text">Up to ${MAX_FILES} files. Pictures are compressed automatically; other files up to 700 KB each.</div></div>`;

const readAsDataURL = file => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(file); });

async function compressImage(file, maxSide = 1600, quality = 0.8) {
  const url = await readAsDataURL(file);
  const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
  const k = Math.min(1, maxSide / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  let q = quality, out = c.toDataURL('image/jpeg', q);
  while (out.length > 900000 && q > 0.35) { q -= 0.15; out = c.toDataURL('image/jpeg', q); }
  return out;
}

// Reads + checks the chosen files before anything is saved. Throws a readable error.
async function prepareFiles(form) {
  const files = [...(form.querySelector('[name=files]')?.files || [])];
  if (files.length > MAX_FILES) throw new Error(`Please attach at most ${MAX_FILES} files.`);
  const out = [];
  for (const f of files) {
    const isImg = /^image\/(jpeg|png|webp|bmp|heic|heif)$/i.test(f.type);
    let data;
    if (isImg) { try { data = await compressImage(f); } catch { data = null; } }
    if (!data) {
      if (f.size > MAX_RAW) throw new Error(`"${f.name}" is too large (${Math.round(f.size / 1024)} KB). Max 700 KB for non-picture files.`);
      data = await readAsDataURL(f);
    }
    const name = isImg && data.startsWith('data:image/jpeg') ? f.name.replace(/\.[^.]+$/, '') + '.jpg' : f.name;
    out.push({ name, type: data.slice(5, data.indexOf(';')) || f.type || 'application/octet-stream', size: Math.round(data.length * 0.75), data });
  }
  return out;
}

async function saveFiles(prepared, taskId) {
  const refs = [];
  for (const p of prepared) {
    const ref = doc(collection(db, 'files'));
    await setDoc(ref, { taskId, name: p.name, type: p.type, size: p.size, data: p.data, byUid: S.uid, byName: S.me.name, at: serverTimestamp() });
    refs.push({ id: ref.id, name: p.name, type: p.type, size: p.size });
  }
  return refs;
}

async function openFile(id) {
  const tab = window.open('', '_blank');
  try {
    const snap = await getDoc(doc(db, 'files', id));
    if (!snap.exists()) throw new Error('File not found.');
    const f = snap.data();
    const blob = await (await fetch(f.data)).blob();
    const url = URL.createObjectURL(blob);
    if (tab && /^(image\/|application\/pdf|text\/)/.test(f.type)) tab.location = url;
    else {
      tab?.close();
      const a = document.createElement('a'); a.href = url; a.download = f.name; a.click();
    }
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (e) { tab?.close(); toast(esc(friendlyError(e)), 'danger'); }
}

const fileLinks = files => (files || []).length ? `<div class="d-flex flex-wrap gap-1 mt-1">${files.map(f =>
  `<button type="button" class="btn btn-sm btn-outline-secondary no-busy file-link" data-file="${esc(f.id)}"><i class="bi bi-${/^image\//.test(f.type) ? 'image' : 'paperclip'}"></i> ${esc(f.name)}</button>`).join('')}</div>` : '';

// ---------------------------------------------------------------- task form (create / edit)
function openTaskForm(t = null) {
  const edit = !!t;
  const users = [...S.users.values()].filter(u => u.active !== false).sort((a, b) => a.name.localeCompare(b.name));
  const html = `
    <form id="taskForm">
      <div class="mb-2"><label class="form-label">Task title *</label><input class="form-control" name="title" required maxlength="200" value="${esc(t?.title)}"></div>
      <div class="mb-2"><label class="form-label">Details</label><textarea class="form-control" name="description" rows="3" maxlength="3000">${esc(t?.description)}</textarea></div>
      <div class="mb-2"><label class="form-label">Priority</label><select class="form-select" name="priority">
        ${Object.entries(PRIORITY).map(([k, [l]]) => `<option value="${k}" ${t?.priority === k ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
      ${edit ? `<div class="mb-3"><label class="form-label">Assignee</label><select class="form-select" name="assignee">${personOptions(t.assigneeUid, { onlyActive: true })}</select></div>`
      : `<label class="form-label">Assign to * <span class="text-muted small">(you can pick several — each gets a separate task)</span></label>
      <input class="form-control form-control-sm mb-1" placeholder="Search name…" id="asSearch">
      <div class="border rounded p-2 mb-2" style="max-height:220px;overflow:auto" id="asList">
        ${users.map(u => `<div class="form-check" data-n="${esc((u.name + ' ' + (u.department || '')).toLowerCase())}">
          <input class="form-check-input" type="checkbox" name="assignees" value="${u.id}" id="as_${u.id}">
          <label class="form-check-label" for="as_${u.id}">${esc(u.name)} <span class="text-muted small">${esc(u.department || '')} ${esc(u.designation || '')}</span></label></div>`).join('')}
      </div>
      ${fileInput()}
      <div class="alert alert-light border small py-2"><i class="bi bi-calendar-check"></i> The assignee will set the target date when they accept the task.</div>`}
      <button class="btn btn-primary w-100" type="submit">${edit ? 'Save changes' : 'Assign task'}</button>
    </form>`;
  openModal(edit ? `Edit ${esc(t.taskNo)}` : '<i class="bi bi-plus-circle"></i> New Task', html);
  $('#asSearch')?.addEventListener('input', e => {
    const q = e.target.value.toLowerCase();
    $$('#asList .form-check').forEach(el => el.classList.toggle('d-none', !el.dataset.n.includes(q)));
  });
  $('#taskForm').onsubmit = async e => {
    e.preventDefault();
    const f = readForm(e.target);
    const btn = e.target.querySelector('button[type=submit]');
    if (edit) await busy(btn, () => saveEdit(t, f)).then(closeModal).catch(() => {});
    else {
      if (!f.assignees?.length) { toast('Select at least one assignee', 'warning'); return; }
      await busy(btn, async () => createTasks(f, await prepareFiles(e.target)))
        .then(n => { closeModal(); toast(`${n} task${n > 1 ? 's' : ''} assigned ✔`, 'success'); }).catch(() => {});
    }
  };
}

async function createTasks(f, prepared = []) {
  const now = Date.now();
  const today = todayStr();
  const counter = doc(db, 'counters', 'tasks');
  // reserve ids first so attachments can point to their task
  const refs = f.assignees.map(() => doc(collection(db, 'tasks')));
  const filesByTask = [];
  for (const ref of refs) filesByTask.push(prepared.length ? await saveFiles(prepared, ref.id) : []);
  const created = await runTransaction(db, async tx => {
    const c = await tx.get(counter);
    let n = c.exists() ? c.data().n || 0 : 0;
    const out = [];
    f.assignees.forEach((uid, i) => {
      const u = S.users.get(uid);
      n++;
      const data = {
        taskNo: `T-${String(n).padStart(4, '0')}`, title: f.title, description: f.description || '', priority: f.priority || 'normal',
        assignerUid: S.uid, assignerName: S.me.name, assigneeUid: uid, assigneeName: u?.name || '', assigneeDept: u?.department || '',
        status: 'pending', createdAt: serverTimestamp(), createdDate: today, initialDue: null, currentDue: null,
        updatesCount: 0, lastRemarks: '', lastUpdateAt: null, lastUpdateBy: '', completedDate: null, daysTaken: null,
        history: [{ type: 'created', by: S.uid, byName: S.me.name, at: now, remarks: f.description || '', files: filesByTask[i] }],
      };
      tx.set(refs[i], data);
      out.push({ id: refs[i].id, ...data });
    });
    tx.set(counter, { n }, { merge: true });
    return out;
  });
  await Promise.all(created.map(t => notify(t.assigneeUid, t, 'assigned', `New task: "${t.title}". Please set your target date.`)));
  return created.length;
}

async function saveEdit(t, f) {
  const changes = [];
  const upd = {};
  if (f.title !== t.title) { upd.title = f.title; changes.push('title'); }
  if ((f.description || '') !== (t.description || '')) { upd.description = f.description; changes.push('details'); }
  if (f.priority !== (t.priority || 'normal')) { upd.priority = f.priority; changes.push(`priority: ${PRIORITY[f.priority][0]}`); }
  let newAssignee = null;
  if (f.assignee && f.assignee !== t.assigneeUid) {
    const u = S.users.get(f.assignee);
    newAssignee = u;
    Object.assign(upd, { assigneeUid: u.id, assigneeName: u.name, assigneeDept: u.department || '' });
    changes.push(`assignee: ${t.assigneeName} → ${u.name}`);
  }
  if (!changes.length) return;
  upd.history = arrayUnion({ type: 'edit', by: S.uid, byName: S.me.name, at: Date.now(), remarks: 'Task edited: ' + changes.join(', ') });
  await updateDoc(doc(db, 'tasks', t.id), upd);
  const nt = { ...t, ...upd };
  if (newAssignee) {
    await notify(newAssignee.id, nt, 'assigned', `Task assigned to you: "${nt.title}". Please set your target date.`);
    await notify(t.assigneeUid, nt, 'edit', `Task "${t.title}" was reassigned to ${newAssignee.name}`);
  } else await notify(t.assigneeUid, nt, 'edit', `Task changed: ${changes.join(', ')}`);
}

// ---------------------------------------------------------------- task detail
let taskUnsub = null;
let curTask = null;
$('#modal').addEventListener('hidden.bs.modal', () => { taskUnsub?.(); taskUnsub = null; curTask = null; });
const rerenderTask = () => { if (curTask && taskUnsub) renderTaskDetail(curTask); };

function openTask(id) {
  clearNew(id);
  taskUnsub?.();
  openModal('Task', '<div class="text-center p-4"><div class="spinner-border text-primary"></div></div>');
  let first = true;
  taskUnsub = onSnapshot(doc(db, 'tasks', id), snap => {
    if (!snap.exists()) { $('#modalBody').innerHTML = '<div class="alert alert-warning">This task has been deleted.</div>'; return; }
    const t = normTask(snap);
    curTask = t;
    // don't wipe a half-typed remark on live refresh
    const typing = !first && $('#modalBody textarea')?.value;
    if (typing) { $('#liveNote')?.classList.remove('d-none'); return; }
    renderTaskDetail(t);
    first = false;
  }, err => { $('#modalBody').innerHTML = `<div class="alert alert-danger">${esc(friendlyError(err))}</div>`; });
}

function histLabel(h) {
  return { created: 'Task assigned', update: 'Update', done: 'Marked DONE', reopen: 'Reopened', comment: 'Remark', edit: 'Edit', transfer: 'Transfer' }[h.type] || h.type;
}

function renderTaskDetail(t) {
  const m = taskMetrics(t);
  const done = t.status === 'done';
  const isAssignee = t.assigneeUid === S.uid;
  const isAssigner = t.assignerUid === S.uid || S.me.role === 'superadmin';
  const [pl, pc] = PRIORITY[t.priority] || PRIORITY.normal;
  const due = t.currentDue || t.initialDue || '';
  $('#modalTitle').innerHTML = `<span class="text-muted small">${esc(t.taskNo)}</span> ${esc(t.title)}`;
  const hist = [...t.history].sort((a, b) => (b.at || 0) - (a.at || 0));
  // target-date log: every date the assignee committed, oldest first
  const dateLog = [...t.history].filter(h => h.type === 'update' && h.dueDate && h.dueDate !== h.prevDue).sort((a, b) => (a.at || 0) - (b.at || 0));
  $('#modalBody').innerHTML = `
    <div id="liveNote" class="alert alert-info py-1 small d-none">This task has a new update — it will show after you save.</div>
    ${t.description ? `<p style="white-space:pre-wrap">${esc(t.description)}</p>` : ''}
    <div class="info-grid">
      <div><small>Status</small><span class="${done ? 'text-success' : m.isOverdue ? 'text-danger' : ''}">${done ? 'Completed' : !due ? 'Waiting for target date' : m.isOverdue ? 'Overdue' : 'Pending'}</span></div>
      <div><small>Assigner</small><span>${esc(t.assignerName)}</span></div>
      <div><small>Assignee</small><span>${esc(t.assigneeName)}</span></div>
      <div><small>Priority</small><span class="chip ${pc}">${pl}</span></div>
      <div><small>Assigned on</small><span>${fmtDate(t.createdDate)}</span></div>
      <div><small>First target date</small><span>${fmtDate(t.initialDue)}</span></div>
      <div><small>Current target date</small><span>${fmtDate(due)}</span></div>
      <div><small>Target date changed</small><span class="${m.dueChanges ? 'text-warning' : ''}">${m.dueChanges} time${m.dueChanges === 1 ? '' : 's'}</span></div>
      ${done ? `<div><small>Completed on</small><span>${fmtDate(t.completedDate)}</span></div>
        <div><small>Days taken</small><span>${m.daysTaken} days</span></div>
        <div><small>On time?</small><span class="${m.onTimeFirst ? 'text-success' : 'text-danger'}">${m.onTimeFirst ? 'Yes' : m.lateDays + ' days late'}</span></div>`
      : `<div><small>Pending since assigned</small><span>${m.pendingDays} days</span></div>
        <div><small>Overdue</small><span class="${m.isOverdue ? 'text-danger' : ''}">${m.overdueDays} days</span></div>`}
      <div><small>Updates</small><span>${m.updates}</span></div>
    </div>

    ${dateLog.length ? `<h6 class="mb-1"><i class="bi bi-calendar-event"></i> Target date history</h6>
    <div class="table-wrap"><table class="table table-sm tbl-cards mb-0">
      <thead><tr><th>#</th><th>Given on</th><th>Target date</th><th>Remarks</th></tr></thead>
      <tbody>${dateLog.map((h, i) => `<tr><td data-label="#">${i + 1}${i ? ' <span class="chip warn">changed</span>' : ' <span class="chip">first</span>'}</td>
        <td data-label="Given on">${new Date(h.at).toLocaleString()}</td>
        <td data-label="Target date">${h.prevDue ? `<s class="text-muted">${fmtDate(h.prevDue)}</s> → ` : ''}<b>${fmtDate(h.dueDate)}</b></td>
        <td data-label="Remarks">${esc(h.remarks)}</td></tr>`).join('')}</tbody></table></div>` : ''}

    ${!done && isAssignee ? `
    <div class="action-box">
      <div class="fw-semibold mb-2"><i class="bi bi-pencil-square"></i> ${due ? 'Give your update' : 'Accept the task: set your target date'}</div>
      <form id="updForm">
        <div class="row g-2">
          <div class="col-sm-4"><label class="form-label">${due ? 'Target date' : 'I will finish by *'}</label><input type="date" class="form-control" name="due" value="${due}" min="${due ? '' : todayStr()}" required></div>
          <div class="col-sm-8"><label class="form-label">Remarks *</label><textarea class="form-control" name="remarks" rows="2" required maxlength="2000" placeholder="What is the progress?"></textarea></div>
        </div>
        ${fileInput()}
        <div class="d-flex flex-wrap gap-2 mt-2">
          <button class="btn btn-primary flex-fill" type="submit"><i class="bi bi-save"></i> Save update</button>
          <button class="btn btn-success flex-fill" type="button" id="doneBtn"><i class="bi bi-check2-circle"></i> Task Done</button>
        </div>
      </form>
    </div>` : ''}

    ${isAssigner && !isAssignee && !done ? `
    <div class="action-box">
      <div class="fw-semibold mb-2"><i class="bi bi-chat-dots"></i> Send a remark to the assignee</div>
      <form id="cmtForm"><textarea class="form-control mb-2" name="remarks" rows="2" required maxlength="2000"></textarea>
        ${fileInput()}
        <div class="d-flex flex-wrap gap-2"><button class="btn btn-outline-primary flex-fill" type="submit">Send remark</button>
        <button class="btn btn-outline-success flex-fill" type="button" id="doneBtn2"><i class="bi bi-check2-circle"></i> Mark Done myself</button></div></form>
    </div>` : ''}

    ${isAssigner && done ? `
    <div class="action-box">
      <form id="reopenForm"><label class="form-label">Not done properly? Write the reason and reopen</label>
        <textarea class="form-control mb-2" name="remarks" rows="2" required maxlength="2000"></textarea>
        <button class="btn btn-warning w-100" type="submit"><i class="bi bi-arrow-counterclockwise"></i> Reopen</button></form>
    </div>` : ''}

    <div class="d-flex justify-content-between align-items-center mb-2">
      <h6 class="mb-0"><i class="bi bi-clock-history"></i> Full record (${hist.length})</h6>
      ${isAssigner ? `<div class="btn-group btn-group-sm">
        <button class="btn btn-outline-secondary no-busy" id="editBtn"><i class="bi bi-pencil"></i> Edit</button>
        <button class="btn btn-outline-danger no-busy" id="delBtn"><i class="bi bi-trash"></i></button></div>` : ''}
    </div>
    <div class="timeline">
      ${hist.map(h => `<div class="tl-item ${h.type}">
        <div class="h"><b>${histLabel(h)}</b> · ${esc(h.byName)} · ${h.at ? new Date(h.at).toLocaleString() : ''}
          ${h.type === 'update' && h.dueDate && h.dueDate !== h.prevDue
            ? ` · <span class="chip ${h.prevDue ? 'warn' : ''}">${h.prevDue ? 'Target date: ' + fmtDate(h.prevDue) + ' → ' : 'Target date set: '}${fmtDate(h.dueDate)}</span>` : ''}</div>
        ${h.remarks ? `<div class="b">${esc(h.remarks)}</div>` : ''}
        ${fileLinks(h.files)}
      </div>`).join('')}
    </div>`;

  $$('#modalBody .file-link').forEach(b => b.onclick = () => openFile(b.dataset.file));
  $('#updForm')?.addEventListener('submit', async e => {
    e.preventDefault();
    const f = readForm(e.target);
    await busy(e.target.querySelector('button[type=submit]'), async () => assigneeUpdate(t, f.due, f.remarks, await prepareFiles(e.target)))
      .then(() => { e.target.reset(); setTimeout(rerenderTask, 1000); }).catch(() => {});
  });
  const doneHandler = async btn => {
    const form = $('#updForm') || $('#cmtForm');
    const remarks = form?.querySelector('[name=remarks]').value.trim();
    if (!remarks) { toast('Write remarks before marking Done (what was done)', 'warning'); return; }
    if (!(await askConfirm(`Is "<b>${esc(t.title)}</b>" complete? It will move to the Completed tab.`, 'Yes, Done'))) return;
    await busy(btn, async () => markDone(t, remarks, await prepareFiles(form)), '✔ Done').catch(() => {});
  };
  $('#doneBtn')?.addEventListener('click', e => doneHandler(e.currentTarget));
  $('#doneBtn2')?.addEventListener('click', e => doneHandler(e.currentTarget));
  $('#cmtForm')?.addEventListener('submit', async e => {
    e.preventDefault();
    const f = readForm(e.target);
    await busy(e.target.querySelector('button[type=submit]'), async () => addComment(t, f.remarks, await prepareFiles(e.target)), '✔ Sent')
      .then(() => { e.target.reset(); setTimeout(rerenderTask, 1000); }).catch(() => {});
  });
  $('#reopenForm')?.addEventListener('submit', async e => {
    e.preventDefault();
    const f = readForm(e.target);
    await busy(e.target.querySelector('button[type=submit]'), () => reopenTask(t, f.remarks)).catch(() => {});
  });
  $('#editBtn')?.addEventListener('click', () => openTaskForm(t));
  $('#delBtn')?.addEventListener('click', async () => {
    if (!(await askConfirm(`Task "<b>${esc(t.title)}</b>" and its full record will be deleted permanently. Are you sure?`, 'Delete'))) return;
    try {
      await deleteDoc(doc(db, 'tasks', t.id));
      const ids = t.history.flatMap(h => (h.files || []).map(f => f.id));
      await Promise.all(ids.map(id => deleteDoc(doc(db, 'files', id)).catch(() => {})));
      closeModal(); toast('Task deleted', 'secondary'); S.completed?.delete(t.id);
    } catch (e) { toast(esc(friendlyError(e)), 'danger'); }
  });
}

async function assigneeUpdate(t, newDue, remarks, prepared = []) {
  const prevDue = t.currentDue || t.initialDue || null;
  const files = await saveFiles(prepared, t.id);
  const upd = {
    currentDue: newDue,
    history: arrayUnion({ type: 'update', by: S.uid, byName: S.me.name, at: Date.now(), dueDate: newDue, prevDue, remarks, files }),
    updatesCount: increment(1), lastUpdateAt: serverTimestamp(), lastUpdateBy: S.me.name, lastRemarks: remarks,
  };
  if (!t.initialDue) upd.initialDue = newDue; // first committed date
  await updateDoc(doc(db, 'tasks', t.id), upd);
  const dueTxt = !prevDue ? `Target date set: ${fmtDate(newDue)}. ` : newDue !== prevDue ? `Target date changed ${fmtDate(prevDue)} → ${fmtDate(newDue)}. ` : '';
  await notify(t.assignerUid, t, 'update', `${dueTxt}Remarks: ${remarks}${files.length ? ` (${files.length} attachment${files.length > 1 ? 's' : ''})` : ''}`);
}

async function markDone(t, remarks, prepared = []) {
  const today = todayStr();
  const files = await saveFiles(prepared, t.id);
  await updateDoc(doc(db, 'tasks', t.id), {
    status: 'done', completedDate: today, completedAt: serverTimestamp(), daysTaken: Math.max(0, daysBetween(t.createdDate, today)),
    history: arrayUnion({ type: 'done', by: S.uid, byName: S.me.name, at: Date.now(), remarks, files }),
    lastUpdateAt: serverTimestamp(), lastUpdateBy: S.me.name, lastRemarks: remarks,
  });
  S.completed = null; S.reportTasks = null;
  const to = t.assigneeUid === S.uid ? t.assignerUid : t.assigneeUid;
  await notify(to, t, 'done', `Task DONE: "${t.title}" — ${remarks}`);
  closeModal();
  toast('Task moved to Completed ✔', 'success');
}

async function addComment(t, remarks, prepared = []) {
  const files = await saveFiles(prepared, t.id);
  await updateDoc(doc(db, 'tasks', t.id), {
    history: arrayUnion({ type: 'comment', by: S.uid, byName: S.me.name, at: Date.now(), remarks, files }),
    lastUpdateAt: serverTimestamp(), lastUpdateBy: S.me.name, lastRemarks: remarks,
  });
  await notify(t.assigneeUid, t, 'comment', `Remark: ${remarks}${files.length ? ` (${files.length} attachment${files.length > 1 ? 's' : ''})` : ''}`);
}

async function reopenTask(t, remarks) {
  await updateDoc(doc(db, 'tasks', t.id), {
    status: 'pending', completedDate: null, completedAt: null, daysTaken: null,
    history: arrayUnion({ type: 'reopen', by: S.uid, byName: S.me.name, at: Date.now(), remarks }),
    lastUpdateAt: serverTimestamp(), lastUpdateBy: S.me.name, lastRemarks: remarks,
  });
  S.completed?.delete(t.id); S.reportTasks = null;
  await notify(t.assigneeUid, t, 'reopen', `Task reopened: ${remarks}. Please give a new target date.`);
  closeModal();
  toast('Task is pending again', 'warning');
  if (currentPage() === 'completed') renderCompleted($('#content'));
}

// ---------------------------------------------------------------- reports
async function loadReportTasks(force = false) {
  if (S.reportTasks && !force) return S.reportTasks;
  const tasks = collection(db, 'tasks');
  const qs = S.perms.viewAll ? [tasks]
    : [query(tasks, where('assigneeUid', '==', S.uid)), query(tasks, where('assignerUid', '==', S.uid))];
  const map = new Map();
  for (const q of qs) (await getDocs(q)).forEach(d => map.set(d.id, normTask(d)));
  S.reportTasks = [...map.values()];
  S.reportLoadedAt = new Date();
  return S.reportTasks;
}

let lastTable = null;
function table(headers, rows, { foot = null, nums = [], name = 'report' } = {}) {
  lastTable = { headers, rows: foot ? [...rows, foot] : rows, name };
  const td = (v, i) => `<td data-label="${esc(headers[i])}" class="${nums.includes(i) ? 'num' : ''}">${v && v.html ? v.html : esc(v)}</td>`;
  return `<div class="table-wrap"><table class="table table-hover tbl-cards">
    <thead><tr>${headers.map((h, i) => `<th class="${nums.includes(i) ? 'num' : ''}">${esc(h)}</th>`).join('')}</tr></thead>
    <tbody>${rows.length ? rows.map(r => `<tr>${r.map(td).join('')}</tr>`).join('') : `<tr><td colspan="${headers.length}" class="text-center text-muted" data-label="">No data</td></tr>`}</tbody>
    ${foot ? `<tfoot><tr>${foot.map(td).join('')}</tr></tfoot>` : ''}</table></div>`;
}
const plain = v => (v && v.html ? v.text ?? v.html.replace(/<[^>]+>/g, '') : v);

function downloadCSV() {
  if (!lastTable) return;
  const csv = toCSV(lastTable.headers, lastTable.rows.map(r => r.map(plain)));
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = `${lastTable.name}-${todayStr()}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

const REPORT_TABS = {
  assignee: 'Assignee-wise', assigner: 'Assigner-wise', pending: 'Pending', overdue: 'Overdue',
  weekly: 'Weekly', monthly: 'Monthly', completed: 'Completed list', person: 'One person',
};

async function renderReports(c, force = false) {
  c.innerHTML = '<div class="text-center p-4"><div class="spinner-border text-primary"></div></div>';
  try { await loadReportTasks(force); } catch (e) { c.innerHTML = `<div class="alert alert-danger">${esc(friendlyError(e))}</div>`; return; }
  const R = S.report;
  if (!R.from && !R.to) { R.from = monthStart(todayStr()); R.to = todayStr(); }
  if (!R.week) R.week = todayStr();
  if (!R.month) R.month = todayStr().slice(0, 7);
  const depts = [...new Set(S.reportTasks.map(t => t.assigneeDept).filter(Boolean))].sort();
  c.innerHTML = `
    <div class="page-head"><h4>Reports</h4>
      <div class="d-flex gap-2 no-print">
        <button class="btn btn-outline-secondary btn-sm no-busy" id="rRefresh" title="Reload data"><i class="bi bi-arrow-clockwise"></i></button>
        <button class="btn btn-outline-success btn-sm no-busy" id="rCsv"><i class="bi bi-file-earmark-spreadsheet"></i> Excel (CSV)</button>
        <button class="btn btn-outline-primary btn-sm no-busy" onclick="window.print()"><i class="bi bi-printer"></i> Print / PDF</button>
      </div></div>
    <ul class="nav nav-pills report-tabs">${Object.entries(REPORT_TABS).map(([k, l]) => `<li class="nav-item"><a class="nav-link ${k === R.tab ? 'active' : ''}" href="javascript:void 0" data-tab="${k}">${l}</a></li>`).join('')}</ul>
    <div class="filters" id="rFilters"></div>
    <div class="print-only"><h5 id="rPrintTitle"></h5></div>
    <div id="rBody"></div>
    <div class="text-muted small no-print">Data: ${S.reportTasks.length} tasks · load ${S.reportLoadedAt?.toLocaleTimeString() || ''}</div>`;
  $$('.report-tabs .nav-link', c).forEach(a => a.onclick = () => { R.tab = a.dataset.tab; renderReports(c); });
  $('#rRefresh').onclick = () => renderReports(c, true);
  $('#rCsv').onclick = downloadCSV;

  const deptSel = depts.length ? `<select class="form-select" id="rDept"><option value="">All departments</option>${depts.map(d => `<option ${d === R.dept ? 'selected' : ''}>${esc(d)}</option>`).join('')}</select>` : '';
  const rangeF = `<input type="date" class="form-control" id="rFrom" value="${R.from}" title="Se"><input type="date" class="form-control" id="rTo" value="${R.to}" title="Tak">
    <select class="form-select" id="rQuick"><option value="">Quick pick…</option><option value="tw">This week</option><option value="lw">Last week</option>
    <option value="tm">This month</option><option value="lm">Last month</option><option value="ty">This year</option><option value="all">All time</option></select>`;
  const fx = {
    assignee: rangeF + deptSel, assigner: rangeF + deptSel, completed: rangeF + deptSel,
    pending: deptSel, overdue: deptSel,
    weekly: `<input type="date" class="form-control" id="rWeek" value="${R.week}" title="Any day of the week">` + deptSel,
    monthly: `<input type="month" class="form-control" id="rMonth" value="${R.month}">` + deptSel,
    person: `<select class="form-select" id="rPerson"><option value="">Choose a person…</option>${personOptions(R.person)}</select>` + rangeF,
  }[R.tab];
  $('#rFilters').innerHTML = fx;
  const rerun = () => drawReport();
  $('#rDept')?.addEventListener('change', e => { R.dept = e.target.value; rerun(); });
  $('#rFrom')?.addEventListener('change', e => { R.from = e.target.value; rerun(); });
  $('#rTo')?.addEventListener('change', e => { R.to = e.target.value; rerun(); });
  $('#rWeek')?.addEventListener('change', e => { R.week = e.target.value || todayStr(); rerun(); });
  $('#rMonth')?.addEventListener('change', e => { R.month = e.target.value || todayStr().slice(0, 7); rerun(); });
  $('#rPerson')?.addEventListener('change', e => { R.person = e.target.value; rerun(); });
  $('#rQuick')?.addEventListener('change', e => {
    const t = todayStr();
    const q = {
      tw: [weekStart(t), weekEnd(t)], lw: [weekStart(addDays(t, -7)), weekEnd(addDays(t, -7))],
      tm: [monthStart(t), monthEnd(t)], lm: [monthStart(addDays(monthStart(t), -1)), monthEnd(addDays(monthStart(t), -1))],
      ty: [t.slice(0, 4) + '-01-01', t.slice(0, 4) + '-12-31'], all: ['', ''],
    }[e.target.value];
    if (!q) return;
    [R.from, R.to] = q; $('#rFrom').value = R.from; $('#rTo').value = R.to; rerun();
  });
  drawReport();
}

function reportScope() {
  const R = S.report;
  return S.reportTasks.filter(t => !R.dept || t.assigneeDept === R.dept);
}

function statTiles(items) {
  return `<div class="stats">${items.map(([v, l, cls = '']) => `<div class="stat ${cls}"><div class="v">${v}</div><div class="l">${l}</div></div>`).join('')}</div>`;
}

function groupTable(rep, label, name) {
  const headers = [label, 'New assigned', 'Completed', 'Pending', 'Overdue', 'On time %', 'Avg days (done)', 'Date changes', 'Updates', 'Oldest pending (days)', 'Completion %'];
  const row = r => [r.name, r.assigned, r.completed, r.pending, r.overdue ? { html: `<span class="text-danger fw-semibold">${r.overdue}</span>`, text: r.overdue } : 0,
    r.completed ? r.onTimePct + '%' : '-', (r.completed ? r.avgDaysTaken : '-'), r.dueChanges, r.updates, r.oldestPending || '-',
    { html: `<div class="d-flex align-items-center gap-2 justify-content-end"><div class="bar flex-grow-1"><span style="width:${r.completionPct}%"></span></div>${r.completionPct}%</div>`, text: r.completionPct + '%' }];
  return table(headers, rep.rows.map(row), { foot: row(rep.total), nums: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], name });
}

function taskRows(list, today = todayStr()) {
  return list.map(t => {
    const m = taskMetrics(t, today);
    return [t.taskNo, t.title, t.assignerName, t.assigneeName, t.assigneeDept || '', fmtDate(t.createdDate), fmtDate(t.initialDue), fmtDate(t.currentDue || t.initialDue),
      t.status === 'done' ? fmtDate(t.completedDate) : '-', m.ageDays, m.overdueDays || (t.status === 'done' ? m.lateDays : 0), m.dueChanges, m.updates, t.lastRemarks || ''];
  });
}
const TASK_HEADERS = ['No', 'Task', 'Assigner', 'Assignee', 'Department', 'Diya', 'First target', 'Current target', 'Done', 'Days (pending/taken)', 'Overdue/late days', 'Date changes', 'Updates', 'Last remarks'];
const TASK_NUMS = [9, 10, 11, 12];

function periodBlock(tasks, from, to, label, trendPeriods, trendLabel) {
  const a = groupReport(tasks, 'assignee', from, to);
  const tr = trend(tasks, trendPeriods);
  const tot = a.total;
  const trendTbl = `<h6 class="mt-3">${trendLabel}</h6>` + table(['Period', 'New assigned', 'Completed', 'Pending at end', 'Avg days', 'On time %'],
    tr.map(p => [p.label, p.created, p.completed, p.pendingEnd, (p.completed ? p.avgDays : '-'), p.completed ? p.onTimePct + '%' : '-']), { nums: [1, 2, 3, 4, 5], name: 'trend' });
  const mainTbl = groupTable(a, 'Assignee', label.replace(/\s+/g, '-'));
  // main table last so CSV exports it
  return statTiles([[tot.assigned, 'New assigned'], [tot.completed, 'Completed', 'ok'], [tot.pending, 'Pending at end'], [tot.overdue, 'Overdue', 'bad'],
    [tot.completed ? tot.onTimePct + '%' : '-', 'On time'], [tot.completed ? tot.avgDaysTaken : '-', 'Avg days']])
    + trendTbl.replace(/^/, '') + `<h6 class="mt-3">${label} — assignee-wise</h6>` + mainTbl;
}

function drawReport() {
  const R = S.report;
  const tasks = reportScope();
  const today = todayStr();
  const body = $('#rBody');
  let html = '';
  let title = REPORT_TABS[R.tab];
  const rangeTxt = `${R.from ? fmtDate(R.from) : 'Start'} to ${R.to ? fmtDate(R.to) : 'today'}`;
  if (R.tab === 'assignee' || R.tab === 'assigner') {
    const rep = groupReport(tasks, R.tab, R.from, R.to);
    const t = rep.total;
    title += ` report · ${rangeTxt}`;
    html = statTiles([[t.assigned, 'New assigned'], [t.completed, 'Completed', 'ok'], [t.pending, 'Pending (at period end)'], [t.overdue, 'Overdue', 'bad'],
      [t.completed ? t.onTimePct + '%' : '-', 'On time'], [t.completed ? t.avgDaysTaken : '-', 'Avg days']])
      + groupTable(rep, R.tab === 'assignee' ? 'Assignee' : 'Assigner', `${R.tab}-wise`)
      + '<div class="small text-muted">New assigned = assigned in this period · Completed = done in this period · Pending/Overdue = status on the last day of the period · On time = done by the first committed date.</div>';
  } else if (R.tab === 'pending' || R.tab === 'overdue') {
    let list = tasks.filter(t => t.status !== 'done');
    if (R.tab === 'overdue') list = list.filter(t => (t.currentDue || t.initialDue) < today);
    list.sort((a, b) => a.createdDate.localeCompare(b.createdDate));
    const age = pendingAgeing(list);
    title += ` tasks · ${fmtDate(today)}`;
    html = statTiles([[list.length, R.tab === 'overdue' ? 'Overdue' : 'Pending', R.tab === 'overdue' ? 'bad' : ''], ...AGE_BUCKETS.map(b => [age[b], b + ' old', b.startsWith('30') ? 'bad' : ''])])
      + table(TASK_HEADERS, taskRows(list), { nums: TASK_NUMS, name: R.tab });
  } else if (R.tab === 'completed') {
    const list = tasks.filter(t => t.status === 'done' && (!R.from || t.completedDate >= R.from) && (!R.to || t.completedDate <= R.to))
      .sort((a, b) => b.completedDate.localeCompare(a.completedDate));
    title += ` · ${rangeTxt}`;
    html = table(TASK_HEADERS, taskRows(list), { nums: TASK_NUMS, name: 'completed' });
  } else if (R.tab === 'weekly') {
    const from = weekStart(R.week), to = weekEnd(R.week);
    title = `Weekly report · ${fmtDate(from)} – ${fmtDate(to)}`;
    html = periodBlock(tasks, from, to, 'This week', lastWeeks(8, R.week), 'Last 8 weeks');
  } else if (R.tab === 'monthly') {
    const from = R.month + '-01', to = monthEnd(from);
    title = `Monthly report · ${R.month}`;
    html = periodBlock(tasks, from, to, 'This month', lastMonths(12, from), 'Last 12 months');
  } else if (R.tab === 'person') {
    if (!R.person) { html = '<div class="empty"><i class="bi bi-person"></i>Choose a person above</div>'; lastTable = null; }
    else {
      const u = S.users.get(R.person);
      const mine = S.reportTasks.filter(t => t.assigneeUid === R.person);
      const rep = groupReport(mine, 'assignee', R.from, R.to).total;
      const list = mine.filter(t => (t.status !== 'done') || ((!R.from || t.completedDate >= R.from) && (!R.to || t.completedDate <= R.to)))
        .sort((a, b) => (a.status === 'done') - (b.status === 'done') || a.createdDate.localeCompare(b.createdDate));
      title = `${u?.name || ''} · ${rangeTxt}`;
      html = statTiles([[rep.assigned, 'New received'], [rep.completed, 'Completed', 'ok'], [rep.pending, 'Pending'], [rep.overdue, 'Overdue', 'bad'],
        [rep.completed ? rep.onTimePct + '%' : '-', 'On time'], [rep.completed ? rep.avgDaysTaken : '-', 'Avg days'], [rep.dueChanges, 'Date changes']])
        + table(TASK_HEADERS, taskRows(list), { nums: TASK_NUMS, name: slug(u?.name || 'person') });
    }
  }
  $('#rPrintTitle').textContent = `${APP_TITLE} — ${title}${R.dept ? ' · ' + R.dept : ''}`;
  body.innerHTML = `<div class="fw-semibold mb-2 no-print text-muted">${esc(title)}</div>` + html;
}

// ---------------------------------------------------------------- users (super admin)
function renderUsers(c) {
  const users = [...S.users.values()].sort((a, b) => (a.active === false) - (b.active === false) || a.name.localeCompare(b.name));
  const pendingOf = uid => [...S.allPending.values()].filter(t => t.assigneeUid === uid).length;
  const rows = users.map(u => {
    const p = effectivePerms(u);
    return `<tr class="${u.active === false ? 'text-muted' : ''}">
      <td data-label="Naam"><b>${esc(u.name)}</b><div class="small text-muted">${esc(u.designation || '')}</div></td>
      <td data-label="Username">${esc(u.username)}</td>
      <td data-label="Role">${esc(ROLES[u.role]?.label || u.role)}</td>
      <td data-label="Department">${esc(u.department || '-')}</td>
      <td data-label="Access">${Object.keys(PERM_LABELS).filter(k => p[k]).map(k => `<span class="chip">${{ assign: 'Assign', reports: 'Reports', viewAll: 'View all', backup: 'Backup', dossier: 'Dossier', cashier: 'Cashier', cashOfficer: 'Cash payments', cashReports: 'Cash reports' }[k]}</span>`).join(' ') || '<span class="chip grey">Own tasks only</span>'}</td>
      <td data-label="Pending" class="num">${pendingOf(u.id)}</td>
      <td data-label="Status">${u.active === false ? '<span class="chip bad">Disabled</span>' : '<span class="chip ok">Active</span>'}</td>
      <td data-label=""><div class="btn-group btn-group-sm">
        <button class="btn btn-outline-primary no-busy" data-edit="${u.id}"><i class="bi bi-pencil"></i> Edit</button>
        <button class="btn btn-outline-secondary no-busy" data-transfer="${u.id}" title="Give pending tasks to someone else"><i class="bi bi-arrow-left-right"></i></button>
      </div></td></tr>`;
  }).join('');
  c.innerHTML = `
    <div class="page-head"><h4>Users & Access</h4><button class="btn btn-primary no-busy" id="addUserBtn"><i class="bi bi-person-plus"></i> New User</button></div>
    <div class="alert alert-light border small">
      <b>Roles:</b> <b>Super Admin</b> = everything (users, access, all tasks, reports). <b>Admin (Assigner)</b> = assigns tasks, sees the tasks they assigned and reports.
      <b>Assignee</b> = updates / completes only their own tasks. Each user's access can be changed with Edit below.
    </div>
    <div class="table-wrap"><table class="table table-hover tbl-cards align-middle">
      <thead><tr><th>Naam</th><th>Username</th><th>Role</th><th>Department</th><th>Access</th><th class="num">Pending</th><th>Status</th><th></th></tr></thead>
      <tbody>${rows}</tbody></table></div>`;
  $('#addUserBtn').onclick = () => openUserForm();
  $$('[data-edit]', c).forEach(b => b.onclick = () => openUserForm(S.users.get(b.dataset.edit)));
  $$('[data-transfer]', c).forEach(b => b.onclick = () => openTransfer(S.users.get(b.dataset.transfer)));
}

function permBoxes(role, perms) {
  const p = { ...ROLES[role].perms, ...(perms || {}) };
  return Object.entries(PERM_LABELS).map(([k, l]) => `<div class="form-check">
    <input class="form-check-input" type="checkbox" name="perm_${k}" id="perm_${k}" ${p[k] ? 'checked' : ''} ${role === 'superadmin' ? 'disabled' : ''}>
    <label class="form-check-label" for="perm_${k}">${l}</label></div>`).join('');
}

function openUserForm(u = null) {
  const edit = !!u;
  const role = u?.role || 'user';
  const isSelf = u?.id === S.uid;
  openModal(edit ? `Edit: ${esc(u.name)}` : '<i class="bi bi-person-plus"></i> New User', `
    <form id="userForm">
      <div class="row g-2 mb-2">
        <div class="col-sm-6"><label class="form-label">Full name *</label><input class="form-control" name="name" required value="${esc(u?.name)}"></div>
        <div class="col-sm-6"><label class="form-label">Username *</label><input class="form-control" name="username" required autocapitalize="none" pattern="[A-Za-z0-9._\\- ]+" value="${esc(u?.username)}" ${edit ? 'disabled' : ''}>
          ${edit ? '' : '<div class="form-text">Used to sign in. Letters and numbers only.</div>'}</div>
        ${edit ? '' : '<div class="col-sm-6"><label class="form-label">Password * (min 6)</label><input class="form-control" name="password" required minlength="6"></div>'}
        <div class="col-sm-6"><label class="form-label">Department</label><input class="form-control" name="department" list="deptList" value="${esc(u?.department)}">
          <datalist id="deptList">${[...new Set([...S.users.values()].map(x => x.department).filter(Boolean))].map(d => `<option value="${esc(d)}">`).join('')}</datalist></div>
        <div class="col-sm-6"><label class="form-label">Designation</label><input class="form-control" name="designation" value="${esc(u?.designation)}"></div>
        <div class="col-sm-6"><label class="form-label">Role *</label><select class="form-select" name="role" id="roleSel" ${isSelf ? 'disabled' : ''}>
          ${Object.entries(ROLES).map(([k, r]) => `<option value="${k}" ${k === role ? 'selected' : ''}>${r.label}</option>`).join('')}</select></div>
      </div>
      <label class="form-label">Access</label>
      <div class="border rounded p-2 mb-2" id="permBox">${permBoxes(role, u?.perms)}</div>
      ${edit && !isSelf ? `<div class="form-check form-switch mb-3"><input class="form-check-input" type="checkbox" name="active" id="activeSw" ${u.active !== false ? 'checked' : ''}>
        <label class="form-check-label" for="activeSw">Account active (turn off to block sign-in)</label></div>` : ''}
      <button class="btn btn-primary w-100" type="submit">${edit ? 'Save' : 'User banayein'}</button>
    </form>`);
  $('#roleSel').onchange = e => { $('#permBox').innerHTML = permBoxes(e.target.value, null); };
  $('#userForm').onsubmit = async e => {
    e.preventDefault();
    const f = readForm(e.target);
    const r = isSelf ? u.role : f.role;
    const perms = r === 'superadmin' ? ROLES.superadmin.perms : Object.fromEntries(Object.keys(PERM_LABELS).map(k => [k, !!f['perm_' + k]]));
    const data = { name: f.name, department: f.department || '', designation: f.designation || '', role: r, perms };
    if (edit && !isSelf) data.active = !!f.active;
    const btn = e.target.querySelector('button[type=submit]');
    try {
      await busy(btn, async () => {
        if (edit) await updateDoc(doc(db, 'users', u.id), data);
        else await createUser(f, data);
      });
      closeModal();
      toast(edit ? 'User updated' : `User created. Username: <b>${esc(f.username)}</b>`, 'success', 8000);
    } catch {}
  };
}

async function createUser(f, data) {
  const email = emailFor(f.username);
  if ([...S.users.values()].some(x => x.email === email)) throw Object.assign(new Error('This username already exists.'), { code: 'email-already-in-use' });
  const sec = initializeApp(cfg, 'secondary-' + Date.now());
  try {
    const sAuth = getAuth(sec);
    if (EMU) connectAuthEmulator(sAuth, 'http://127.0.0.1:9099', { disableWarnings: true });
    let cred;
    try { cred = await createUserWithEmailAndPassword(sAuth, email, f.password); }
    catch (err) {
      // login exists but has no profile (half-finished earlier attempt): same password repairs it
      if (!String(err.code).includes('email-already-in-use')) throw err;
      try { cred = await signInWithEmailAndPassword(sAuth, email, f.password); }
      catch { throw Object.assign(new Error('This username already exists. Enter the same password used before, or choose a new username.'), { code: 'x' }); }
    }
    await setDoc(doc(db, 'users', cred.user.uid), {
      ...data, username: f.username, username_lc: slug(f.username), email, active: true, createdAt: serverTimestamp(),
    });
    await signOut(sAuth);
  } finally { await deleteApp(sec).catch(() => {}); }
}

function openTransfer(u) {
  const pend = [...S.allPending.values()].filter(t => t.assigneeUid === u.id);
  openModal(`Pending tasks transfer: ${esc(u.name)}`, `
    <p>${esc(u.name)} has <b>${pend.length}</b> pending tasks. Who should get them? (The transfer is saved in each task record.)</p>
    <form id="trForm"><select class="form-select mb-3" name="to" required><option value="">Choose…</option>${personOptions('', { onlyActive: true })}</select>
    <button class="btn btn-primary w-100" type="submit" ${pend.length ? '' : 'disabled'}>Transfer</button></form>`, 'modal-md');
  $('#trForm').onsubmit = async e => {
    e.preventDefault();
    const to = S.users.get(readForm(e.target).to);
    if (!to || to.id === u.id) return toast('Choose a different user', 'warning');
    await busy(e.target.querySelector('button'), async () => {
      for (let i = 0; i < pend.length; i += 400) {
        const b = writeBatch(db);
        pend.slice(i, i + 400).forEach(t => b.update(doc(db, 'tasks', t.id), {
          assigneeUid: to.id, assigneeName: to.name, assigneeDept: to.department || '',
          history: arrayUnion({ type: 'transfer', by: S.uid, byName: S.me.name, at: Date.now(), remarks: `Transferred from ${u.name} to ${to.name}` }),
        }));
        await b.commit();
      }
      await notify(to.id, { id: pend[0].id, taskNo: '', title: `${pend.length} tasks` }, 'assigned', `${pend.length} pending tasks of ${u.name} were transferred to you`);
    }).then(() => { closeModal(); toast('Transfer done', 'success'); }).catch(() => {});
  };
}

// ---------------------------------------------------------------- profile
function renderProfile(c) {
  const p = S.perms;
  c.innerHTML = `
    <div class="page-head"><h4>Profile</h4></div>
    <div class="row g-3">
      <div class="col-lg-6"><div class="action-box bg-white">
        <h6>${esc(S.me.name)}</h6>
        <div class="small text-muted mb-2">Username: <b>${esc(S.me.username)}</b> · ${esc(ROLES[S.me.role]?.label)}${S.me.department ? ' · ' + esc(S.me.department) : ''}</div>
        ${Object.entries(PERM_LABELS).map(([k, l]) => `<div>${p[k] ? '✅' : '⛔'} ${l}</div>`).join('')}
      </div></div>
      <div class="col-lg-6"><div class="action-box bg-white">
        <h6><i class="bi bi-key"></i> Change password</h6>
        <form id="pwForm">
          <input class="form-control mb-2" type="password" name="cur" placeholder="Current password" required autocomplete="current-password">
          <input class="form-control mb-2" type="password" name="np" placeholder="New password (min 6)" minlength="6" required autocomplete="new-password">
          <button class="btn btn-primary w-100" type="submit">Change password</button>
        </form>
      </div></div>
    </div>`;
  $('#pwForm').onsubmit = async e => {
    e.preventDefault();
    const f = readForm(e.target);
    await busy(e.target.querySelector('button'), async () => {
      const user = auth.currentUser;
      await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, f.cur));
      await updatePassword(user, f.np);
    }, '✔ Changed').then(() => e.target.reset()).catch(() => {});
  };
}


// ---------------------------------------------------------------- backup & archive
// SheetJS is loaded only when needed, with several CDNs in case one is blocked.
let xlsxLoading = null;
function ensureXLSX() {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  const urls = ['https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js',
    'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js',
    'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js',
    'https://unpkg.com/xlsx@0.18.5/dist/xlsx.full.min.js'];
  xlsxLoading ||= (async () => {
    for (const u of urls) {
      try {
        await new Promise((ok, bad) => { const sc = document.createElement('script'); sc.src = u; sc.onload = ok; sc.onerror = bad; document.head.appendChild(sc); setTimeout(bad, 15000); });
        if (window.XLSX) return window.XLSX;
      } catch (e) { /* try next */ }
    }
    xlsxLoading = null;
    throw new Error('Excel library could not load. Check your internet and try again.');
  })();
  return xlsxLoading;
}
const ms = v => (v?.toMillis ? v.toMillis() : typeof v === 'number' ? v : v?.seconds ? v.seconds * 1000 : null);
const dt = v => { const m = ms(v); return m ? new Date(m).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : ''; };
const cut = v => { const x = String(v ?? ''); return x.length > 32000 ? x.slice(0, 32000) + '…' : x; };
const HIST_LABEL = { created: 'Assigned', update: 'Update', done: 'Completed', comment: 'Assigner remark', reopen: 'Reopened', edit: 'Edited', transfer: 'Transferred' };

async function loadAllTasks() {
  const snap = await getDocs(collection(db, 'tasks'));
  return snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => String(a.taskNo).localeCompare(String(b.taskNo), undefined, { numeric: true }));
}

function buildWorkbook(XLSX, tasks, title) {
  const today = todayStr();
  const taskRows = tasks.map(t => {
    const m = taskMetrics(t, today);
    const files = (t.history || []).flatMap(h => h.files || []);
    return {
      'Task No': t.taskNo, Title: cut(t.title), Description: cut(t.description), Priority: PRIORITY[t.priority]?.[0] || t.priority || '',
      Status: t.status === 'done' ? 'Completed' : 'Pending', Assigner: t.assignerName, Assignee: t.assigneeName, Department: t.assigneeDept || '',
      'Assigned on': fmtDate(t.createdDate), 'First target date': t.initialDue ? fmtDate(t.initialDue) : '', 'Current target date': t.currentDue ? fmtDate(t.currentDue) : '',
      'Target date changed (times)': m.dueChanges, Updates: m.updates, 'Last remarks': cut(t.lastRemarks),
      'Completed on': t.completedDate ? fmtDate(t.completedDate) : '', 'Days taken': m.daysTaken ?? '', 'Pending days': m.pendingDays ?? '',
      'Overdue days': m.overdueDays || '', Attachments: files.length || '',
    };
  });
  const histRows = [], dateRows = [];
  tasks.forEach(t => (t.history || []).forEach((h, i) => {
    histRows.push({ 'Task No': t.taskNo, Title: cut(t.title), '#': i + 1, Type: HIST_LABEL[h.type] || h.type, By: h.byName || '', 'Date & time': dt(h.at),
      'Target date': h.dueDate ? fmtDate(h.dueDate) : '', 'Previous target': h.prevDue ? fmtDate(h.prevDue) : '', Remarks: cut(h.remarks),
      Attachments: (h.files || []).map(f => f.name).join(', ') });
    if (h.type === 'update' && h.dueDate && h.dueDate !== h.prevDue)
      dateRows.push({ 'Task No': t.taskNo, Title: cut(t.title), Assignee: t.assigneeName, 'Given on': dt(h.at),
        'Old date': h.prevDue ? fmtDate(h.prevDue) : '(first date)', 'New date': fmtDate(h.dueDate), Remarks: cut(h.remarks) });
  }));
  const userRows = [...S.users.values()].map(u => {
    const p = effectivePerms(u);
    return { Name: u.name, Username: u.username, Role: ROLES[u.role]?.label || u.role, Department: u.department || '', Designation: u.designation || '',
      Status: u.active === false ? 'Disabled' : 'Active', Access: Object.keys(PERM_LABELS).filter(k => p[k]).join(', ') };
  });
  const wb = XLSX.utils.book_new();
  const add = (name, rows, empty) => {
    const ws = XLSX.utils.json_to_sheet(rows.length ? rows : [empty]);
    const keys = Object.keys(rows[0] || empty);
    ws['!cols'] = keys.map(k => ({ wch: Math.min(50, Math.max(k.length, ...rows.slice(0, 200).map(r => String(r[k] ?? '').length)) + 2) }));
    XLSX.utils.book_append_sheet(wb, ws, name);
  };
  add('Tasks', taskRows, { 'Task No': 'No tasks' });
  add('Updates', histRows, { 'Task No': 'No updates' });
  add('Target date changes', dateRows, { 'Task No': 'No date changes' });
  add('Users', userRows, { Name: 'No users' });
  add('Info', [{ Item: 'Backup', Value: title }, { Item: 'Exported on', Value: new Date().toLocaleString('en-GB') }, { Item: 'Exported by', Value: S.me.name },
    { Item: 'Tasks', Value: tasks.length }, { Item: 'Updates', Value: histRows.length }], { Item: '', Value: '' });
  return wb;
}

function saveBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
function plainTask(t) {
  const o = {};
  for (const [k, v] of Object.entries(t)) o[k] = v?.toMillis ? v.toMillis() : v;
  return o;
}
async function loadFilesOf(tasks, progress) {
  const ids = [...new Set(tasks.flatMap(t => (t.history || []).flatMap(h => (h.files || []).map(f => f.id))))];
  const out = [];
  for (let i = 0; i < ids.length; i += 10) {
    const part = await Promise.all(ids.slice(i, i + 10).map(id => getDoc(doc(db, 'files', id)).then(d => d.exists() ? { id, ...d.data() } : null).catch(() => null)));
    part.forEach(f => f && out.push({ id: f.id, taskId: f.taskId, name: f.name, type: f.type, size: f.size, byName: f.byName, at: ms(f.at), data: f.data }));
    progress?.(Math.min(ids.length, i + 10), ids.length);
  }
  return { ids, files: out };
}
function attachmentsFile(tasks, files, kind, extra = {}) {
  return new Blob([JSON.stringify({ app: 'Task Management System', kind, exportedAt: new Date().toISOString(), by: S.me.name, ...extra,
    tasks: tasks.map(plainTask), files })], { type: 'application/json' });
}

function renderBackup(c) {
  const before = addMonths(todayStr(), -6);
  c.innerHTML = `
    <div class="page-head"><div><h4>Backup &amp; Archive</h4>
      <div class="text-muted small">Keep a copy of your data in Excel, and remove old completed tasks so the app stays fast and the free database does not fill up.</div></div></div>
    <div class="row g-3">
      <div class="col-lg-6"><div class="action-box bg-white h-100">
        <h6><i class="bi bi-file-earmark-excel text-success"></i> 1. Full backup (nothing is deleted)</h6>
        <p class="small text-muted mb-2">One Excel file with every task (pending and completed), every update and remark, all target date changes, and the users list.</p>
        <button class="btn btn-success mb-2 no-busy" id="bkExcel"><i class="bi bi-download"></i> Download Excel backup</button>
        <p class="small text-muted mb-1">Attachments (pictures, PDFs) cannot go inside Excel. To keep them too, also download this file:</p>
        <button class="btn btn-outline-secondary btn-sm no-busy" id="bkFiles"><i class="bi bi-paperclip"></i> Download attachments file</button>
        <div class="small mt-2" id="bkMsg"></div>
      </div></div>
      <div class="col-lg-6"><div class="action-box bg-white h-100">
        <h6><i class="bi bi-archive text-primary"></i> 2. Archive old completed tasks</h6>
        <p class="small text-muted mb-2">Completed tasks finished <b>before</b> the date below are first downloaded (Excel + attachments file), then removed from the database.
          <b>Pending tasks are never removed.</b> Do this every 6 months, or whenever you like.</p>
        <label class="form-label small mb-1">Completed before</label>
        <div class="d-flex gap-2 mb-2"><input type="date" class="form-control" id="arBefore" value="${before}" max="${todayStr()}" style="max-width:200px">
          <button class="btn btn-outline-primary no-busy" id="arCheck">Check</button></div>
        <div class="small mb-2" id="arInfo"></div>
        <button class="btn btn-danger no-busy d-none" id="arRun"></button>
      </div></div>
      <div class="col-lg-6"><div class="action-box bg-white h-100">
        <h6><i class="bi bi-folder2-open"></i> 3. Open an attachments / archive file</h6>
        <p class="small text-muted mb-2">Choose a file you downloaded above (.json) to see its tasks and open its attachments. Nothing is uploaded.</p>
        <input type="file" class="form-control" id="arOpen" accept=".json,application/json">
        <div id="arView" class="mt-2"></div>
      </div></div>
      <div class="col-lg-6"><div class="action-box bg-white h-100">
        <h6><i class="bi bi-clock-history"></i> Archive history</h6>
        <div id="arLog" class="small text-muted">Loading…</div>
      </div></div>
    </div>`;

  const msg = (el, html) => { $(el).innerHTML = html; };
  const spin = t => `<span class="spinner-border spinner-border-sm"></span> ${t}`;
  const lock = (btn, on, text) => { if (on) { btn.dataset.old = btn.innerHTML; btn.disabled = true; btn.innerHTML = spin(text); } else { btn.disabled = false; btn.innerHTML = btn.dataset.old; } };

  getDoc(doc(db, 'settings', 'archiveLog')).then(d => {
    const items = (d.exists() ? d.data().items || [] : []).slice().reverse();
    $('#arLog').innerHTML = items.length ? `<table class="table table-sm mb-0"><thead><tr><th>Done on</th><th>By</th><th>Completed before</th><th class="num">Tasks</th></tr></thead><tbody>
      ${items.map(i => `<tr><td>${esc(dt(i.at))}</td><td>${esc(i.byName)}</td><td>${esc(fmtDate(i.before))}</td><td class="num">${i.count}</td></tr>`).join('')}</tbody></table>`
      : 'No archive done yet.';
  }).catch(() => { $('#arLog').textContent = 'No archive done yet.'; });

  $('#bkExcel').onclick = async e => {
    const b = e.currentTarget; lock(b, true, 'Preparing…');
    try {
      const [XLSX, tasks] = await Promise.all([ensureXLSX(), loadAllTasks()]);
      XLSX.writeFile(buildWorkbook(XLSX, tasks, 'Full backup'), `Tasks-Backup-${todayStr()}.xlsx`, { compression: true });
      msg('#bkMsg', `<span class="text-success">✔ Downloaded: ${tasks.length} tasks.</span>`);
    } catch (err) { console.error(err); toast(esc(err.code ? friendlyError(err) : err.message), 'danger', 7000); }
    lock(b, false);
  };
  $('#bkFiles').onclick = async e => {
    const b = e.currentTarget; lock(b, true, 'Preparing…');
    try {
      const tasks = await loadAllTasks();
      const { files } = await loadFilesOf(tasks, (n, all) => { b.innerHTML = spin(`Attachments ${n}/${all}…`); });
      saveBlob(attachmentsFile(tasks, files, 'backup'), `Tasks-Attachments-${todayStr()}.json`);
      msg('#bkMsg', `<span class="text-success">✔ Downloaded: ${files.length} attachments.</span>`);
    } catch (err) { console.error(err); toast(esc(err.code ? friendlyError(err) : err.message), 'danger', 7000); }
    lock(b, false);
  };

  let picked = [];
  const runBtn = $('#arRun');
  $('#arBefore').onchange = () => { show(runBtn, false); msg('#arInfo', ''); };
  $('#arCheck').onclick = async e => {
    const b = e.currentTarget; const d = $('#arBefore').value;
    if (!d) return toast('Please choose a date.', 'warning');
    lock(b, true, 'Checking…');
    try {
      const done = (await getDocs(query(collection(db, 'tasks'), where('status', '==', 'done')))).docs.map(x => ({ id: x.id, ...x.data() }));
      picked = done.filter(t => t.completedDate && t.completedDate < d);
      const nFiles = picked.reduce((n, t) => n + (t.history || []).flatMap(h => h.files || []).length, 0);
      msg('#arInfo', picked.length
        ? `<b>${picked.length}</b> completed task(s) finished before <b>${fmtDate(d)}</b>, with ${nFiles} attachment(s). ${done.length - picked.length} newer completed task(s) will stay.`
        : `No completed tasks finished before <b>${fmtDate(d)}</b>. Nothing to archive.`);
      runBtn.innerHTML = `<i class="bi bi-archive"></i> Download &amp; remove ${picked.length} task(s)`;
      show(runBtn, picked.length > 0);
    } catch (err) { console.error(err); toast(esc(friendlyError(err)), 'danger', 7000); }
    lock(b, false);
  };
  runBtn.onclick = async () => {
    const d = $('#arBefore').value;
    if (!picked.length) return;
    lock(runBtn, true, 'Downloading…');
    let fileIds = [];
    try {
      const XLSX = await ensureXLSX();
      const tag = `before-${d}`;
      XLSX.writeFile(buildWorkbook(XLSX, picked, `Archive: completed before ${fmtDate(d)}`), `Tasks-Archive-${tag}.xlsx`, { compression: true });
      const r = await loadFilesOf(picked, (n, all) => { runBtn.innerHTML = spin(`Attachments ${n}/${all}…`); });
      fileIds = r.ids;
      saveBlob(attachmentsFile(picked, r.files, 'archive', { before: d }), `Tasks-Archive-${tag}.json`);
    } catch (err) { console.error(err); toast(esc(err.code ? friendlyError(err) : err.message), 'danger', 7000); lock(runBtn, false); return; }
    lock(runBtn, false);
    const ok = await askConfirm(`Two files were downloaded: <b>Tasks-Archive-before-${esc(d)}.xlsx</b> and <b>.json</b> (attachments).<br><br>
      Please check they are in your Downloads folder and keep them safe (e.g. Google Drive).<br><br>
      Now remove <b>${picked.length}</b> completed task(s) and ${fileIds.length} attachment(s) from the database? <b>This cannot be undone.</b>`, 'Remove from database');
    if (!ok) return toast('Nothing was removed.', 'secondary');
    lock(runBtn, true, 'Removing…');
    try {
      const refs = [...picked.map(t => doc(db, 'tasks', t.id)), ...fileIds.map(id => doc(db, 'files', id))];
      for (let i = 0; i < refs.length; i += 400) {
        const b = writeBatch(db);
        refs.slice(i, i + 400).forEach(r => b.delete(r));
        await b.commit();
        runBtn.innerHTML = spin(`Removing ${Math.min(refs.length, i + 400)}/${refs.length}…`);
      }
      await setDoc(doc(db, 'settings', 'archiveLog'), { items: arrayUnion({ at: Date.now(), by: S.uid, byName: S.me.name, before: d, count: picked.length, files: fileIds.length }) }, { merge: true });
      picked.forEach(t => S.completed?.delete(t.id));
      toast(`✔ Archived: ${picked.length} task(s) removed from the database.`, 'success', 6000);
      renderBackup(c);
    } catch (err) { console.error(err); toast(esc(friendlyError(err)), 'danger', 7000); lock(runBtn, false); }
  };

  $('#arOpen').onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    try {
      const j = JSON.parse(await f.text());
      if (!Array.isArray(j.tasks)) throw new Error('bad');
      const files = new Map((j.files || []).map(x => [x.id, x]));
      $('#arView').innerHTML = `<div class="small text-muted mb-1">${esc(j.kind === 'archive' ? 'Archive (completed before ' + fmtDate(j.before) + ')' : 'Backup')} · ${j.tasks.length} tasks · ${files.size} attachments · by ${esc(j.by || '')}</div>
        <input class="form-control form-control-sm mb-2" id="arSearch" placeholder="Search task no, title, person…">
        <div id="arList" style="max-height:420px;overflow:auto"></div>`;
      const draw = q => {
        const list = j.tasks.filter(t => !q || [t.taskNo, t.title, t.assigneeName, t.assignerName].join(' ').toLowerCase().includes(q.toLowerCase()));
        $('#arList').innerHTML = list.slice(0, 300).map(t => {
          const fl = (t.history || []).flatMap(h => h.files || []).filter(x => files.has(x.id));
          return `<div class="border rounded p-2 mb-1"><b>${esc(t.taskNo)}</b> ${esc(t.title)}
            <div class="small text-muted">${esc(t.assignerName)} → ${esc(t.assigneeName)} · assigned ${fmtDate(t.createdDate)}${t.completedDate ? ' · completed ' + fmtDate(t.completedDate) : ''}</div>
            ${fl.map(x => `<a href="#" class="small me-2" data-fid="${esc(x.id)}"><i class="bi bi-paperclip"></i>${esc(x.name)}</a>`).join('')}</div>`;
        }).join('') || '<div class="text-muted small">No match</div>';
        $$('#arList [data-fid]').forEach(a => a.onclick = async ev => {
          ev.preventDefault();
          const x = files.get(a.dataset.fid);
          const blob = await (await fetch(x.data)).blob();
          window.open(URL.createObjectURL(blob), '_blank') || saveBlob(blob, x.name);
        });
      };
      draw('');
      $('#arSearch').oninput = ev => draw(ev.target.value.trim());
    } catch (err) { $('#arView').innerHTML = '<div class="text-danger small">This is not a backup/archive file from this app.</div>'; }
  };
}


// ---------------------------------------------------------------- dossier: my daily work
const dosOff = () => S.dos.settings.offDay ?? 'Fri';
const markId = (uid, date) => `${uid}_${date}`;
function watchDossierDay() {
  const d = todayStr();
  if (S.dos.markDate === d && S.dos.unsubMark) return;
  S.dos.unsubMark?.();
  S.dos.markDate = d; S.dos.mark = null;
  S.dos.unsubMark = onSnapshot(doc(db, 'dossier_marks', markId(S.uid, d)), snap => {
    S.dos.mark = snap.exists() ? snap.data() : { items: {} };
    renderNav(); if (currentPage() === 'dossier') refreshPage();
  }, e => { console.warn('dossier day', e.code); S.dos.markDate = ''; S.dos.unsubMark = null; setTimeout(() => S.uid && watchDossierDay(), 5000); });
  S.unsubs.push(() => S.dos.unsubMark?.());
}
// a new day while the app is open: load the new day's work
setInterval(() => { if (S.uid && S.dos.markDate && S.dos.markDate !== todayStr()) { watchDossierDay(); renderNav(); if (currentPage() === 'dossier') renderPage(true); } }, 60000);
const sortItems = list => list.sort((a, b) => (RECURRENCES.indexOf(a.recurrence) - RECURRENCES.indexOf(b.recurrence)) || (a.depart || '').localeCompare(b.depart || '') || (a.sort ?? 0) - (b.sort ?? 0) || a.task.localeCompare(b.task));
function dossierToday() { const d = todayStr(); return sortItems([...S.dos.items.values()].filter(i => dossierDue(i, d, dosOff()))); }
function isDoneToday(i, m = S.dos.mark?.items || {}) { return i.recurrence === 'Daily' ? !!m[i.id]?.done : !!i.done?.[todayStr()]; }
function dossierDelayed() {
  const t = todayStr();
  return [...S.dos.items.values()].flatMap(i => dossierPending(i, t, dosOff()).map(p => ({ item: i, ...p }))).sort((a, b) => a.due.localeCompare(b.due));
}
function dossierLeft() { return dossierToday().filter(i => !isDoneToday(i)).length + dossierDelayed().length; }
const linkOk = u => /^https?:\/\//i.test(u || '');

function dosCounts() {
  const due = dossierToday(), m = S.dos.mark?.items || {};
  const done = due.filter(i => isDoneToday(i, m)).length;
  return { due: due.length, done, left: due.length - done, late: dossierDelayed().length, pct: due.length ? Math.round(done * 100 / due.length) : 0 };
}
function dosStats() {
  const k = dosCounts(), set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  set('dsDue', k.due); set('dsDone', k.done); set('dsLeft', k.left); set('dsLate', k.late); set('dsPct', k.pct + '%');
  const bar = $('#dsBar'); if (bar) bar.style.width = k.pct + '%';
  $('#dsLeft')?.classList.toggle('text-danger', k.left > 0);
}
function renderDossier(c) {
  const d = todayStr();
  const due = dossierToday();
  const late = dossierDelayed();
  const m = S.dos.mark?.items || {};
  const k = dosCounts();
  const all = sortItems([...S.dos.items.values()].filter(i => i.active !== false));
  const tm = x => new Date(x).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const row = (i, dueDate, lateDays) => {
    const daily = i.recurrence === 'Daily';
    const x = daily ? (m[i.id] || {}) : (i.done?.[dueDate] || {});
    const rem = daily ? x.remarks : (x.remarks ?? m[`${i.id}@${dueDate}`]?.remarks);
    const isDone = daily ? !!x.done : !!i.done?.[dueDate];
    return `<div class="dos-row ${isDone ? 'done' : ''} ${lateDays ? 'late' : ''}" data-id="${i.id}" data-due="${dueDate}">
      <input type="checkbox" class="form-check-input dos-cb" ${isDone ? 'checked' : ''} aria-label="Done">
      <div class="dos-main">
        <div class="dos-task">${esc(i.task)}</div>
        <div class="dos-meta">${i.depart ? `<span>${esc(i.depart)}</span>` : ''}${!daily ? `<span class="chip warn">${esc(i.recurrence)}</span>` : ''}
          ${lateDays ? `<span>due ${fmtDate(dueDate)}</span><b class="text-danger">${lateDays} day${lateDays > 1 ? 's' : ''} late</b>` : ''}
          ${linkOk(i.sop) ? `<a href="${esc(i.sop)}" target="_blank" rel="noopener"><i class="bi bi-file-earmark-text"></i> SOP</a>` : ''}
          <span class="dos-time">${isDone && x.at ? '✔ ' + tm(x.at) : ''}</span></div>
      </div>
      <input class="form-control form-control-sm dos-rem" placeholder="Remark…" value="${esc(rem || '')}" maxlength="300">
    </div>`;
  };
  c.innerHTML = `
    <div class="dos-head">
      <div><h4 class="mb-0">My Dossier</h4><div class="text-muted small">${fmtDate(d)} · ${weekday(d)}${dosOff() === weekday(d) ? ' (weekly off)' : ''}</div></div>
      <div class="dos-kpis">
        <div><b id="dsDue">${k.due}</b><span>Today</span></div>
        <div><b id="dsDone" class="text-success">${k.done}</b><span>Done</span></div>
        <div><b id="dsLeft" class="${k.left ? 'text-danger' : ''}">${k.left}</b><span>Left</span></div>
        <div><b id="dsLate" class="${k.late ? 'text-danger' : ''}">${k.late}</b><span>Delayed</span></div>
        <div><b id="dsPct">${k.pct}%</b><span>Progress</span></div>
      </div>
    </div>
    <div class="progress mb-3" style="height:6px"><div class="progress-bar bg-success" id="dsBar" style="width:${k.pct}%"></div></div>
    ${late.length ? `<div class="dos-box late-box"><div class="dos-box-h text-danger"><i class="bi bi-exclamation-triangle"></i> Delayed — not done on the due date (${late.length})</div>
      <div class="dos-list">${late.map(p => row(p.item, p.due, p.late)).join('')}</div></div>` : ''}
    <div class="dos-box"><div class="dos-box-h">Today's work <span class="text-muted fw-normal">(${due.length})</span></div>
      <div class="dos-list">${due.length ? due.map(i => row(i, d, 0)).join('') : `<div class="empty"><i class="bi bi-cup-hot"></i>No dossier work for today.</div>`}</div></div>
    <details class="mt-3"><summary class="small text-muted">All my dossier work (${all.length})</summary>
      ${table(['Work', 'Department', 'Recurrence', 'When'], all.map(i => [i.task, i.depart || '-', i.recurrence, dossierWhen(i)]), { name: 'my-dossier' })}
    </details>`;
  const markRef = doc(db, 'dossier_marks', markId(S.uid, d));
  const logMark = (key, val) => setDoc(markRef, { uid: S.uid, userName: S.me.name, date: d, updatedAt: serverTimestamp(), items: { [key]: val } }, { merge: true });
  const save = async (el, tick) => {
    const id = el.dataset.id, dueDate = el.dataset.due, it = S.dos.items.get(id);
    const remarks = el.querySelector('.dos-rem').value.trim();
    const checked = el.querySelector('input[type=checkbox]').checked;
    try {
      if (it.recurrence === 'Daily') {
        const cur = m[id] || {};
        await logMark(id, { done: checked, remarks, task: it.task, recurrence: it.recurrence, at: tick ? (checked ? Date.now() : null) : cur.at || null });
      } else if (tick || checked) {
        const lateDays = Math.max(0, daysBetween(dueDate, d));
        await updateDoc(doc(db, 'dossier_items', id), { [`done.${dueDate}`]: checked ? { at: it.done?.[dueDate]?.at && !tick ? it.done[dueDate].at : Date.now(), doneDate: d, late: lateDays, remarks, by: S.me.name } : deleteField() });
        await logMark(`${id}@${dueDate}`, { done: checked, remarks, task: it.task, recurrence: it.recurrence, due: dueDate, late: lateDays, at: checked ? Date.now() : null });
      } else {
        await logMark(`${id}@${dueDate}`, { done: false, remarks, task: it.task, recurrence: it.recurrence, due: dueDate, at: null });
      }
    } catch (e) { console.error(e); toast(esc(friendlyError(e)), 'danger'); }
  };
  $$('.dos-list .dos-row').forEach(el => {
    el.querySelector('input[type=checkbox]').onchange = e => { el.classList.toggle('done', e.target.checked); save(el, true); };
    el.querySelector('.dos-rem').onchange = () => save(el, false);
  });
}

// ---------------------------------------------------------------- dossier: setup, report, settings (admin)
async function loadDossierAll(force = false) {
  if (S.dos.all && !force) return S.dos.all;
  const snap = await getDocs(collection(db, 'dossier_items'));
  S.dos.all = snap.docs.map(d => ({ id: d.id, ...d.data() }));
  return S.dos.all;
}
const activeUsers = () => [...S.users.values()].filter(u => u.active !== false).sort((a, b) => a.name.localeCompare(b.name));

function renderDossierAdmin(c) {
  const tab = S.dos.tab;
  c.innerHTML = `
    <div class="page-head"><div><h4>Dossier Setup</h4>
      <div class="text-muted small">Set each person's fixed work once (daily, weekly, fortnightly, monthly…). Every day they see only that day's work and tick it.</div></div></div>
    <ul class="nav nav-pills mb-3 gap-1">
      ${[['report', 'Daily report'], ['items', 'Work list'], ['settings', 'Settings']].map(([k, l]) => `<li class="nav-item"><a class="nav-link ${k === tab ? 'active' : ''}" href="#" data-tab="${k}">${l}</a></li>`).join('')}
    </ul>
    <div id="dosBody"><div class="text-muted small">Loading…</div></div>`;
  $$('[data-tab]').forEach(a => a.onclick = e => { e.preventDefault(); S.dos.tab = a.dataset.tab; renderDossierAdmin(c); });
  ({ report: dosReport, items: dosItems, settings: dosSettings })[tab]($('#dosBody')).catch(e => { console.error(e); $('#dosBody').innerHTML = `<div class="text-danger">${esc(friendlyError(e))}</div>`; });
}

// report for a date range: per person due / done, and the detail
async function dossierRange(from, to) {
  const [items, marksSnap] = await Promise.all([loadDossierAll(true),
    getDocs(query(collection(db, 'dossier_marks'), where('date', '>=', from), where('date', '<=', to)))]);
  const marks = new Map(marksSnap.docs.map(d => [d.id, d.data()]));
  const off = dosOff();
  const rows = []; // detail
  for (let d = from; d <= to; d = addDays(d, 1)) {
    for (const it of items) {
      if ((it.startDate && d < it.startDate) || !dossierDue(it, d, off)) continue;
      const x = (it.recurrence === 'Daily' ? marks.get(markId(it.uid, d))?.items?.[it.id] : it.done?.[d]) || {};
      const done = it.recurrence === 'Daily' ? !!x.done : !!it.done?.[d];
      rows.push({ date: d, uid: it.uid, user: S.users.get(it.uid)?.name || it.userName || '?', depart: it.depart || '', task: it.task, recurrence: it.recurrence,
        done, at: x.at, late: done && it.recurrence !== 'Daily' ? x.late || 0 : 0, doneDate: x.doneDate || '', remarks: x.remarks || marks.get(markId(it.uid, d))?.items?.[`${it.id}@${d}`]?.remarks || '' });
    }
  }
  const per = new Map();
  rows.forEach(r => { const p = per.get(r.uid) || { user: r.user, dept: S.users.get(r.uid)?.department || '', due: 0, done: 0 }; p.due++; if (r.done) p.done++; per.set(r.uid, p); });
  const t = todayStr();
  const delayed = items.flatMap(it => dossierPending(it, t, off).map(p => ({ user: S.users.get(it.uid)?.name || it.userName || '?', task: it.task, recurrence: it.recurrence, due: p.due, late: p.late })))
    .sort((a, b) => b.late - a.late);
  return { rows, delayed, per: [...per.values()].sort((a, b) => a.user.localeCompare(b.user)) };
}

async function dosReport(box) {
  const t = todayStr();
  const R = S.dos.r ||= { from: t, to: t, group: 'person', who: '', status: 'all' };
  const presets = [['Today', t, t], ['Yesterday', addDays(t, -1), addDays(t, -1)], ['This week', weekStart(t), t],
    ['Last week', addDays(weekStart(t), -7), addDays(weekStart(t), -1)], ['This month', monthStart(t), t],
    ['Last month', monthStart(addDays(monthStart(t), -1)), addDays(monthStart(t), -1)]];
  box.innerHTML = `<div class="d-flex flex-wrap gap-1 mb-2 no-print">${presets.map(([l, f, e], k) => `<button class="btn btn-sm ${R.from === f && R.to === e ? 'btn-primary' : 'btn-outline-primary'} no-busy" data-pre="${k}">${l}</button>`).join('')}</div>
    <div class="d-flex flex-wrap gap-2 align-items-end mb-3 no-print">
      <div><label class="form-label small mb-0">From</label><input type="date" class="form-control" id="drFrom" value="${R.from}" max="${t}"></div>
      <div><label class="form-label small mb-0">To</label><input type="date" class="form-control" id="drTo" value="${R.to}" max="${t}"></div>
      <div><label class="form-label small mb-0">Performance by</label><select class="form-select" id="drGroup">
        ${[['person', 'Person (total)'], ['week', 'Week'], ['month', 'Month'], ['day', 'Day']].map(([v, l]) => `<option value="${v}" ${R.group === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
      <div><label class="form-label small mb-0">Person</label><select class="form-select" id="drWho"><option value="">Everyone</option>
        ${activeUsers().map(u => `<option value="${u.id}" ${R.who === u.id ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}</select></div>
      <div><label class="form-label small mb-0">Show work</label><select class="form-select" id="drStatus">
        ${[['all', 'Done + Not done'], ['done', 'Done (TRUE) only'], ['not', 'Not done (FALSE) only']].map(([v, l]) => `<option value="${v}" ${R.status === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
      <button class="btn btn-primary no-busy" id="drGo">Show</button>
      <button class="btn btn-success no-busy" id="drXls"><i class="bi bi-file-earmark-excel"></i> Excel</button>
      <button class="btn btn-danger no-busy" id="drPdf"><i class="bi bi-file-earmark-pdf"></i> PDF</button>
    </div><div id="drOut"><div class="text-muted small">Loading…</div></div>`;
  let view = null;
  const pc = (a, b) => (b ? Math.round(a * 100 / b) : 0);
  const periodOf = d => R.group === 'week' ? weekStart(d) : R.group === 'month' ? d.slice(0, 7) : R.group === 'day' ? d : '';
  const periodLabel = k => R.group === 'week' ? `Week ${fmtDate(k)} – ${fmtDate(addDays(k, 6))}` : R.group === 'month' ? `${MONTHS[Number(k.slice(5, 7)) - 1]} ${k.slice(0, 4)}` : R.group === 'day' ? `${fmtDate(k)} (${weekday(k)})` : '';
  const statusTxt = r => r.done ? (r.late ? `Done ${r.late} day(s) late` : 'Done') : 'Not done';
  const build = async () => {
    const data = await dossierRange(R.from, R.to);
    const rows = data.rows.filter(r => !R.who || r.uid === R.who);
    const perf = new Map();
    rows.forEach(r => {
      const k = periodOf(r.date) + '|' + r.uid;
      const p = perf.get(k) || { period: periodOf(r.date), user: r.user, dept: S.users.get(r.uid)?.department || '', due: 0, done: 0, onTime: 0, late: 0, lateDays: 0 };
      p.due++; if (r.done) { p.done++; if (r.late) { p.late++; p.lateDays += r.late; } else p.onTime++; }
      perf.set(k, p);
    });
    const perfRows = [...perf.values()].sort((a, b) => a.period.localeCompare(b.period) || a.user.localeCompare(b.user));
    const detail = rows.filter(r => R.status === 'all' || (R.status === 'done' ? r.done : !r.done));
    const delayed = data.delayed.filter(r => !R.who || r.user === S.users.get(R.who)?.name);
    return { perfRows, detail, delayed, tot: perfRows.reduce((a, p) => ({ due: a.due + p.due, done: a.done + p.done, late: a.late + p.late }), { due: 0, done: 0, late: 0 }) };
  };
  const title = () => `Dossier report: ${fmtDate(R.from)}${R.to !== R.from ? ' to ' + fmtDate(R.to) : ''}${R.who ? ' · ' + (S.users.get(R.who)?.name || '') : ''}`;
  const perfHead = () => [...(R.group !== 'person' ? [{ week: 'Week', month: 'Month', day: 'Day' }[R.group]] : []), 'Person', 'Department', 'Work due', 'Done', 'Not done', 'Done on time', 'Done late', 'Done %'];
  const perfVals = p => [...(R.group !== 'person' ? [periodLabel(p.period)] : []), p.user, p.dept || '-', p.due, p.done, p.due - p.done, p.onTime, p.late, pc(p.done, p.due)];
  const draw = async () => {
    Object.assign(R, { from: $('#drFrom').value || t, to: $('#drTo').value || t, group: $('#drGroup').value, who: $('#drWho').value, status: $('#drStatus').value });
    if (R.to < R.from) [R.from, R.to] = [R.to, R.from];
    $('#drOut').innerHTML = '<div class="text-muted small">Loading…</div>';
    view = await build();
    const { perfRows, detail, delayed, tot } = view;
    const chip = p => ({ html: `<span class="chip ${p >= 90 ? 'ok' : p >= 60 ? 'warn' : 'bad'}">${p}%</span>`, text: p + '%' });
    const H = perfHead(); const ncols = H.length;
    $('#drOut').innerHTML = `
      <div class="stats">
        <div class="stat"><div class="n">${tot.due}</div><div class="l">Work due</div></div>
        <div class="stat"><div class="n text-success">${tot.done}</div><div class="l">Done (TRUE)</div></div>
        <div class="stat"><div class="n text-danger">${tot.due - tot.done}</div><div class="l">Not done (FALSE)</div></div>
        <div class="stat"><div class="n">${pc(tot.done, tot.due)}%</div><div class="l">Performance</div></div>
        <div class="stat"><div class="n ${delayed.length ? 'text-danger' : ''}">${delayed.length}</div><div class="l">Delayed now</div></div>
      </div>
      <h6>Performance${R.group !== 'person' ? ' by ' + R.group : ''}</h6>
      ${table(H, perfRows.map(p => { const v = perfVals(p); v[ncols - 1] = chip(v[ncols - 1]); return v; }),
        { nums: H.map((_, i) => i).slice(ncols - 6), foot: [...(R.group !== 'person' ? [''] : []), 'Total', '', tot.due, tot.done, tot.due - tot.done, '', tot.late, pc(tot.done, tot.due) + '%'], name: 'dossier-performance' })}
      <h6 class="mt-3 text-danger">Delayed now — weekly / monthly work still not done (${delayed.length})</h6>
      ${table(['Person', 'Work', 'Recurrence', 'Due date', 'Days late'], delayed.map(r => [r.user, r.task, r.recurrence, fmtDate(r.due), { html: `<b class="text-danger">${r.late}</b>`, text: r.late }]), { nums: [4], name: 'dossier-delayed' })}
      <h6 class="mt-3">Work detail — ${{ all: 'Done + Not done', done: 'Done (TRUE) only', not: 'Not done (FALSE) only' }[R.status]} (${detail.length})</h6>
      ${table(['Date', 'Person', 'Work', 'Recurrence', 'Status', 'Remarks'], detail.map(r => [fmtDate(r.date), r.user, r.task, r.recurrence,
        { html: r.done ? (r.late ? `<span class="chip warn">✔ ${statusTxt(r)}</span>` : `<span class="chip ok">✔ Done${r.at ? ' ' + new Date(r.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''}</span>`) : '<span class="chip bad">✖ Not done</span>', text: statusTxt(r) },
        r.remarks || '']), { name: 'dossier-detail' })}`;
    $$('[data-pre]').forEach(b => b.className = `btn btn-sm ${presets[b.dataset.pre][1] === R.from && presets[b.dataset.pre][2] === R.to ? 'btn-primary' : 'btn-outline-primary'} no-busy`);
  };
  const go = () => draw().catch(e => { console.error(e); toast(esc(friendlyError(e)), 'danger'); });
  $$('[data-pre]').forEach(b => b.onclick = () => { const [, f, e] = presets[b.dataset.pre]; $('#drFrom').value = f; $('#drTo').value = e; go(); });
  $('#drGo').onclick = go;
  ['#drGroup', '#drWho', '#drStatus'].forEach(id => $(id).onchange = go);
  $('#drXls').onclick = async () => {
    if (!view) return;
    const XLSX = await ensureXLSX();
    const wb = XLSX.utils.book_new();
    const H = perfHead();
    const perf = view.perfRows.map(p => Object.fromEntries(perfVals(p).map((v, i) => [H[i], i === H.length - 1 ? v + '%' : v])));
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(perf.length ? perf : [{ Person: 'No data' }]), 'Performance');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(view.detail.length ? view.detail.map(r => ({ Date: fmtDate(r.date), Person: r.user, Department: r.depart, Work: r.task, Recurrence: r.recurrence, Status: r.done ? 'TRUE' : 'FALSE', Detail: statusTxt(r), 'Done at': r.at ? new Date(r.at).toLocaleTimeString() : '', Remarks: r.remarks })) : [{ Date: 'No data' }]), 'Detail');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(view.delayed.length ? view.delayed.map(r => ({ Person: r.user, Work: r.task, Recurrence: r.recurrence, 'Due date': fmtDate(r.due), 'Days late': r.late })) : [{ Person: 'No delayed work' }]), 'Delayed');
    XLSX.writeFile(wb, `Dossier-${R.from}${R.to !== R.from ? '_to_' + R.to : ''}.xlsx`);
  };
  $('#drPdf').onclick = () => {
    if (!view) return;
    const w = window.open('', '_blank');
    if (!w) return toast('Please allow pop-ups for this site, then click PDF again.', 'warning', 6000);
    const H = perfHead();
    const tbl = (head, rows, cls = []) => `<table><thead><tr>${head.map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.length ? rows.map(r => `<tr>${r.map((v, i) => `<td class="${cls[i] || ''}">${v}</td>`).join('')}</tr>`).join('') : `<tr><td colspan="${head.length}">No data</td></tr>`}</tbody></table>`;
    const { tot } = view;
    w.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(title())}</title><style>
      body{font-family:Segoe UI,Arial,sans-serif;font-size:12px;color:#1f2937;margin:18px}
      h1{font-size:18px;color:#1f4e8c;margin:0 0 2px} h2{font-size:14px;color:#1f4e8c;margin:16px 0 6px}
      .sub{color:#666;margin-bottom:10px} .kpi{display:flex;gap:10px;margin:8px 0 4px} .kpi div{border:1px solid #d8dee9;border-radius:6px;padding:6px 10px} .kpi b{font-size:16px;display:block}
      table{border-collapse:collapse;width:100%;margin-bottom:6px} th{background:#1f4e8c;color:#fff;text-align:left} th,td{border:1px solid #d8dee9;padding:4px 6px;vertical-align:top}
      tr{page-break-inside:avoid} .ok{color:#1f9d55;font-weight:600} .bad{color:#c53030;font-weight:600} .warn{color:#b7791f;font-weight:600}
      @page{size:A4;margin:12mm} .noprint{margin-bottom:10px} @media print{.noprint{display:none}}
    </style></head><body>
      <div class="noprint"><button onclick="window.print()">Save as PDF / Print</button></div>
      <h1>${esc(title())}</h1><div class="sub">Printed ${esc(new Date().toLocaleString('en-GB'))} by ${esc(S.me.name)}</div>
      <div class="kpi"><div>Work due<b>${tot.due}</b></div><div>Done (TRUE)<b class="ok">${tot.done}</b></div><div>Not done (FALSE)<b class="bad">${tot.due - tot.done}</b></div><div>Performance<b>${pc(tot.done, tot.due)}%</b></div><div>Delayed now<b class="bad">${view.delayed.length}</b></div></div>
      <h2>Performance${R.group !== 'person' ? ' by ' + R.group : ''}</h2>
      ${tbl(H, view.perfRows.map(p => perfVals(p).map((v, i) => i === H.length - 1 ? `<span class="${v >= 90 ? 'ok' : v >= 60 ? 'warn' : 'bad'}">${v}%</span>` : esc(v))))}
      <h2>Delayed now — weekly / monthly work still not done (${view.delayed.length})</h2>
      ${tbl(['Person', 'Work', 'Recurrence', 'Due date', 'Days late'], view.delayed.map(r => [esc(r.user), esc(r.task), esc(r.recurrence), fmtDate(r.due), `<span class="bad">${r.late}</span>`]))}
      <h2>Work detail — ${{ all: 'Done + Not done', done: 'Done (TRUE) only', not: 'Not done (FALSE) only' }[R.status]} (${view.detail.length})</h2>
      ${tbl(['Date', 'Person', 'Work', 'Recurrence', 'Status', 'Remarks'], view.detail.map(r => [fmtDate(r.date), esc(r.user), esc(r.task), esc(r.recurrence),
        `<span class="${r.done ? (r.late ? 'warn' : 'ok') : 'bad'}">${r.done ? '✔ ' : '✖ '}${esc(statusTxt(r))}</span>`, esc(r.remarks)]))}
      <script>setTimeout(function(){window.print()},400)<\/script></body></html>`);
    w.document.close();
  };
  await draw();
}

const ITEM_COLS = ['Username', 'Department', 'Work', 'Recurrence', 'Day (Weekly)', 'Date', 'Date 2 (Fortnightly)', 'Start month (Quarterly / Half-yearly / Yearly)', 'SOP link', 'Active'];
function itemToRow(i) {
  const u = S.users.get(i.uid);
  return [u?.username || i.userName || '', i.depart || '', i.task, i.recurrence, i.day || '', i.date || '', i.date2 || '', i.month ? MONTHS[i.month - 1] : '', i.sop || '', i.active === false ? 'No' : 'Yes'];
}
function itemForm(i = {}) {
  const rec = i.recurrence || 'Daily';
  return `<form id="dosForm">
    <div class="row g-2">
      <div class="col-md-6"><label class="form-label small mb-0">Person</label>
        <select class="form-select" name="uid" required>${activeUsers().map(u => `<option value="${u.id}" ${u.id === (i.uid || S.dos.user) ? 'selected' : ''}>${esc(u.name)} (${esc(u.username)})</option>`).join('')}</select></div>
      <div class="col-md-6"><label class="form-label small mb-0">Department (optional)</label><input class="form-control" name="depart" value="${esc(i.depart || '')}" maxlength="60"></div>
      <div class="col-12"><label class="form-label small mb-0">Work</label><textarea class="form-control" name="task" rows="2" required maxlength="500">${esc(i.task || '')}</textarea></div>
      <div class="col-md-4"><label class="form-label small mb-0">Recurrence</label>
        <select class="form-select" name="recurrence" id="dosRec">${RECURRENCES.map(r => `<option ${r === rec ? 'selected' : ''}>${r}</option>`).join('')}</select></div>
      <div class="col-md-4 rec-f rec-Weekly"><label class="form-label small mb-0">Day</label>
        <select class="form-select" name="day">${DAYS.map(d => `<option ${d === (i.day || 'Mon') ? 'selected' : ''}>${d}</option>`).join('')}</select></div>
      <div class="col-md-4 rec-f rec-Fortnightly rec-Monthly rec-Quarterly rec-Half-yearly rec-Yearly"><label class="form-label small mb-0">Date (1-31)</label>
        <input class="form-control" type="number" min="1" max="31" name="date" value="${i.date || 1}"></div>
      <div class="col-md-4 rec-f rec-Fortnightly"><label class="form-label small mb-0">2nd date (1-31)</label>
        <input class="form-control" type="number" min="1" max="31" name="date2" value="${i.date2 || 16}"></div>
      <div class="col-md-4 rec-f rec-Quarterly rec-Half-yearly rec-Yearly"><label class="form-label small mb-0">Start month</label>
        <select class="form-select" name="month">${MONTHS.map((mm, k) => `<option value="${k + 1}" ${k + 1 === (i.month || 1) ? 'selected' : ''}>${mm}</option>`).join('')}</select></div>
      <div class="col-12"><label class="form-label small mb-0">SOP / check list link (optional)</label><input class="form-control" name="sop" value="${esc(i.sop || '')}" placeholder="https://…"></div>
      <div class="col-12"><div class="form-check"><input class="form-check-input" type="checkbox" name="active" id="dosAct" ${i.active === false ? '' : 'checked'}><label class="form-check-label" for="dosAct">Active</label></div></div>
    </div>
    <div class="small text-muted mt-2">If a date falls on the weekly off day, the work shows one day earlier. Dates 29-31 move to the last day in short months.</div>
    <button class="btn btn-primary w-100 mt-3" type="submit">Save</button></form>`;
}
function cleanItem(f) {
  const r = f.recurrence;
  const o = { uid: f.uid, userName: S.users.get(f.uid)?.name || '', depart: f.depart || '', task: f.task, recurrence: r, sop: f.sop || '', active: !!f.active,
    day: null, date: null, date2: null, month: null };
  if (r === 'Weekly') o.day = f.day;
  if (r !== 'Daily' && r !== 'Weekly') o.date = Math.min(31, Math.max(1, Number(f.date) || 1));
  if (r === 'Fortnightly') o.date2 = Math.min(31, Math.max(1, Number(f.date2) || 16));
  if (['Quarterly', 'Half-yearly', 'Yearly'].includes(r)) o.month = Number(f.month) || 1;
  return o;
}
function openItemForm(i, after) {
  openModal(i?.id ? 'Edit dossier work' : 'Add dossier work', itemForm(i || {}), 'modal-lg');
  const sync = () => { const r = $('#dosRec').value; $$('#dosForm .rec-f').forEach(el => show(el, el.classList.contains('rec-' + r))); };
  $('#dosRec').onchange = sync; sync();
  $('#dosForm').onsubmit = async e => {
    e.preventDefault();
    const data = cleanItem(readForm(e.target));
    await busy(e.target.querySelector('[type=submit]'), async () => {
      if (i?.id) await updateDoc(doc(db, 'dossier_items', i.id), { ...data, updatedAt: serverTimestamp() });
      else await addDoc(collection(db, 'dossier_items'), { ...data, done: {}, startDate: todayStr(), sort: Date.now(), createdAt: serverTimestamp(), createdBy: S.uid });
    }).then(() => { S.dos.user = data.uid; closeModal(); after(); }).catch(() => {});
  };
}

async function dosItems(box) {
  const items = await loadDossierAll();
  const users = activeUsers();
  const counts = new Map(); items.forEach(i => counts.set(i.uid, (counts.get(i.uid) || 0) + 1));
  if (!S.dos.user) S.dos.user = items[0]?.uid || users[0]?.id || '';
  const mine = sortItems(items.filter(i => i.uid === S.dos.user));
  const today = todayStr();
  box.innerHTML = `<div class="d-flex flex-wrap gap-2 align-items-end mb-3">
      <div><label class="form-label small mb-0">Person</label>
        <select class="form-select" id="diUser">${users.map(u => `<option value="${u.id}" ${u.id === S.dos.user ? 'selected' : ''}>${esc(u.name)} (${counts.get(u.id) || 0})</option>`).join('')}</select></div>
      <button class="btn btn-primary no-busy" id="diAdd"><i class="bi bi-plus-lg"></i> Add work</button>
      <button class="btn btn-outline-secondary no-busy" id="diCopy"><i class="bi bi-copy"></i> Copy from another person</button>
      <div class="ms-auto d-flex gap-2 flex-wrap">
        <button class="btn btn-outline-success no-busy" id="diExport"><i class="bi bi-file-earmark-excel"></i> Export / template</button>
        <label class="btn btn-success no-busy mb-0"><i class="bi bi-upload"></i> Import Excel<input type="file" id="diImport" accept=".xlsx,.xls,.csv" hidden></label>
      </div></div>
    ${mine.length ? `<div class="table-wrap"><table class="table table-hover tbl-cards"><thead><tr><th>Work</th><th>Department</th><th>Recurrence</th><th>When</th><th>Today?</th><th></th></tr></thead><tbody>
      ${mine.map(i => `<tr class="${i.active === false ? 'text-muted' : ''}">
        <td data-label="Work">${esc(i.task)}${linkOk(i.sop) ? ` <a href="${esc(i.sop)}" target="_blank" rel="noopener"><i class="bi bi-link-45deg"></i></a>` : ''}</td>
        <td data-label="Department">${esc(i.depart || '-')}</td><td data-label="Recurrence">${esc(i.recurrence)}</td>
        <td data-label="When">${esc(dossierWhen(i))}${i.active === false ? ' <span class="chip grey">Off</span>' : ''}</td>
        <td data-label="Today?">${dossierDue(i, today, dosOff()) ? '<span class="chip ok">Yes</span>' : '-'}</td>
        <td data-label=""><div class="btn-group btn-group-sm"><button class="btn btn-outline-primary no-busy" data-e="${i.id}"><i class="bi bi-pencil"></i></button>
          <button class="btn btn-outline-danger no-busy" data-d="${i.id}"><i class="bi bi-trash"></i></button></div></td></tr>`).join('')}
      </tbody></table></div>` : '<div class="empty"><i class="bi bi-journal-plus"></i>No dossier work for this person yet. Click "Add work" or import from Excel.</div>'}`;
  const again = () => dosItems(box).catch(e => toast(esc(friendlyError(e)), 'danger'));
  const reload = async () => { await loadDossierAll(true); again(); };
  $('#diUser').onchange = e => { S.dos.user = e.target.value; again(); };
  $('#diAdd').onclick = () => openItemForm({ uid: S.dos.user }, reload);
  $$('[data-e]').forEach(b => b.onclick = () => openItemForm(items.find(i => i.id === b.dataset.e), reload));
  $$('[data-d]').forEach(b => b.onclick = async () => {
    const i = items.find(x => x.id === b.dataset.d);
    if (!(await askConfirm(`Remove "<b>${esc(i.task)}</b>" from this person's dossier? (Old daily reports stay.)`, 'Remove'))) return;
    try { await deleteDoc(doc(db, 'dossier_items', i.id)); reload(); } catch (e) { toast(esc(friendlyError(e)), 'danger'); }
  });
  $('#diCopy').onclick = () => {
    openModal('Copy dossier work', `<form id="cpForm"><label class="form-label small mb-0">Copy all work of</label>
      <select class="form-select mb-2" name="from">${users.filter(u => counts.get(u.id)).map(u => `<option value="${u.id}">${esc(u.name)} (${counts.get(u.id)})</option>`).join('')}</select>
      <div class="small text-muted mb-2">to <b>${esc(S.users.get(S.dos.user)?.name || '')}</b>. Work they already have is skipped.</div>
      <button class="btn btn-primary w-100" type="submit">Copy</button></form>`, 'modal-md');
    $('#cpForm').onsubmit = async e => {
      e.preventDefault();
      const from = readForm(e.target).from; const to = S.dos.user;
      const have = new Set(items.filter(i => i.uid === to).map(i => i.task.trim().toLowerCase() + '|' + i.recurrence));
      const src = items.filter(i => i.uid === from && !have.has(i.task.trim().toLowerCase() + '|' + i.recurrence));
      await busy(e.target.querySelector('[type=submit]'), async () => {
        for (let k = 0; k < src.length; k += 400) {
          const b = writeBatch(db);
          src.slice(k, k + 400).forEach(({ id, ...i }) => b.set(doc(collection(db, 'dossier_items')), { ...i, done: {}, startDate: todayStr(), uid: to, userName: S.users.get(to)?.name || '', createdAt: serverTimestamp(), createdBy: S.uid }));
          await b.commit();
        }
      }, `✔ ${src.length} copied`).then(() => { closeModal(); reload(); }).catch(() => {});
    };
  };
  $('#diExport').onclick = async () => {
    const XLSX = await ensureXLSX();
    const all = sortItems([...items]).sort((a, b) => (S.users.get(a.uid)?.name || '').localeCompare(S.users.get(b.uid)?.name || ''));
    const rows = all.length ? all.map(itemToRow) : [['ali', 'Accounts', 'Example: Bank reconciliation', 'Daily', '', '', '', '', '', 'Yes']];
    const ws = XLSX.utils.aoa_to_sheet([ITEM_COLS, ...rows]);
    ws['!cols'] = ITEM_COLS.map((h, k) => ({ wch: k === 2 ? 50 : Math.max(12, h.length + 2) }));
    const help = XLSX.utils.aoa_to_sheet([['How to fill'], ['Username: login username of the person (see Users & Access).'],
      ['Recurrence: ' + RECURRENCES.join(', ')], ['Day (Weekly): ' + DAYS.join(', ')], ['Date: 1-31 (Fortnightly, Monthly, Quarterly, Half-yearly, Yearly)'],
      ['Date 2: second date for Fortnightly (default 16)'], ['Start month: Jan-Dec for Quarterly / Half-yearly / Yearly'], ['Active: Yes / No'],
      ['Import adds new rows only. A row with the same person + work + recurrence that already exists is skipped.']]);
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Dossier'); XLSX.utils.book_append_sheet(wb, help, 'Help');
    XLSX.writeFile(wb, `Dossier-work-list-${todayStr()}.xlsx`);
  };
  $('#diImport').onchange = async e => {
    const file = e.target.files[0]; e.target.value = ''; if (!file) return;
    try {
      const XLSX = await ensureXLSX();
      const wb = XLSX.read(await file.arrayBuffer());
      const aoa = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: '' });
      const hi = aoa.findIndex(r => r.some(v => /^username$/i.test(String(v).trim())) && r.some(v => /^work$/i.test(String(v).trim())));
      if (hi < 0) throw new Error('Header row with "Username" and "Work" not found. Use the Export / template file.');
      const H = aoa[hi].map(v => String(v).trim().toLowerCase());
      const col = name => H.findIndex(h => h.startsWith(name));
      const ci = { u: col('username'), dep: col('department'), w: col('work'), r: col('recurrence'), day: col('day'), d: H.findIndex(h => h === 'date'), d2: col('date 2'), m: col('start month'), sop: col('sop'), a: col('active') };
      const byUser = new Map([...S.users.values()].map(u => [String(u.username_lc || u.username || '').toLowerCase(), u]));
      const have = new Set(items.map(i => i.uid + '|' + i.task.trim().toLowerCase() + '|' + i.recurrence));
      const ok = [], bad = []; let dup = 0;
      aoa.slice(hi + 1).forEach((r, k) => {
        const g = j => (j >= 0 ? String(r[j] ?? '').trim() : '');
        if (!g(ci.u) && !g(ci.w)) return;
        const line = hi + k + 2;
        const u = byUser.get(g(ci.u).toLowerCase());
        const rec = RECURRENCES.find(x => x.toLowerCase() === g(ci.r).toLowerCase().replace('half yearly', 'half-yearly'));
        const day = DAYS.find(x => x.toLowerCase() === g(ci.day).slice(0, 3).toLowerCase());
        const mi = MONTHS.findIndex(x => x.toLowerCase() === g(ci.m).slice(0, 3).toLowerCase());
        if (!u) return bad.push(`Row ${line}: username "${g(ci.u)}" not found`);
        if (!g(ci.w)) return bad.push(`Row ${line}: work is empty`);
        if (!rec) return bad.push(`Row ${line}: recurrence "${g(ci.r)}" is not valid`);
        if (rec === 'Weekly' && !day) return bad.push(`Row ${line}: Weekly needs a day (Mon, Tue…)`);
        const item = cleanItem({ uid: u.id, depart: g(ci.dep), task: g(ci.w), recurrence: rec, day, date: g(ci.d) || 1, date2: g(ci.d2) || 16, month: mi + 1 || 1, sop: g(ci.sop), active: !/^(no|n|false|0)$/i.test(g(ci.a)) });
        const key = u.id + '|' + item.task.toLowerCase() + '|' + rec;
        if (have.has(key)) { dup++; return; }
        have.add(key); ok.push(item);
      });
      const go = await askConfirm(`<b>${ok.length}</b> new work row(s) will be added.${dup ? `<br>${dup} already exist (skipped).` : ''}
        ${bad.length ? `<br><br><b class="text-danger">${bad.length} row(s) have problems and will be skipped:</b><div class="small" style="max-height:200px;overflow:auto">${bad.map(esc).join('<br>')}</div>` : ''}`, `Add ${ok.length}`);
      if (!go || !ok.length) return;
      for (let k = 0; k < ok.length; k += 400) {
        const b = writeBatch(db);
        ok.slice(k, k + 400).forEach((i, n) => b.set(doc(collection(db, 'dossier_items')), { ...i, done: {}, startDate: todayStr(), sort: k + n, createdAt: serverTimestamp(), createdBy: S.uid }));
        await b.commit();
      }
      toast(`✔ ${ok.length} work row(s) added.`, 'success');
      reload();
    } catch (err) { console.error(err); toast(esc(err.code ? friendlyError(err) : err.message), 'danger', 8000); }
  };
}

async function dosSettings(box) {
  box.innerHTML = `<div class="action-box bg-white" style="max-width:520px"><form id="dsForm">
      <label class="form-label mb-0"><b>Weekly off day</b></label>
      <div class="small text-muted mb-1">Daily work does not show on this day. Weekly/monthly work that falls on it shows one day earlier.</div>
      <select class="form-select mb-3" name="offDay" style="max-width:200px">${[['', 'None'], ...DAYS.map(d => [d, d])].map(([v, l]) => `<option value="${v}" ${v === dosOff() ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <button class="btn btn-primary" type="submit">Save settings</button>
    </form></div>`;
  $('#dsForm').onsubmit = async e => {
    e.preventDefault();
    const f = readForm(e.target);
    await busy(e.target.querySelector('[type=submit]'), () => setDoc(doc(db, 'settings', 'dossier'), { offDay: f.offDay, updatedAt: serverTimestamp(), updatedBy: S.me.name }, { merge: true })).catch(() => {});
  };
}


// ---------------------------------------------------------------- cash book (cashier + accounts officer)
// cash_state/main = { opening, openingDate, balance }   (running cash balance)
// cash_entries: type 'opening' | 'in' | 'adjust' (cashier / super admin)  and  type 'out' (payment):
//   requested (officer) -> paid (cashier confirms, balance goes down) -> completed (officer adds ERP JV no.)
//   requested -> cancelled (officer) / rejected (cashier)
const hasCash = () => !!(S.perms.cashier || S.perms.cashOfficer || S.perms.cashReports);
const money = n => 'Rs ' + Math.round(Number(n) || 0).toLocaleString('en-PK');
const CASH_TYPE = { opening: 'Opening balance', in: 'Cash in', out: 'Payment', adjust: 'Adjustment' };
const signed = e => (e.type === 'out' ? -1 : 1) * (Number(e.amount) || 0);
function startCash() {
  S.cash = { state: undefined, open: new Map(), today: [], todayDate: '', unsubToday: null, tab: S.cash?.tab || '', sub: S.cash?.sub || 'pending', mine: S.cash?.mine ?? false, r: S.cash?.r };
  if (!hasCash()) return;
  const redraw = () => { renderNav(); if (currentPage() === 'cash') refreshPage(); };
  S.unsubs.push(onSnapshot(doc(db, 'cash_state', 'main'), d => { S.cash.state = d.exists() ? d.data() : null; redraw(); }, e => console.warn('cash state', e.code)));
  S.unsubs.push(onSnapshot(query(collection(db, 'cash_entries'), where('status', 'in', ['requested', 'paid'])), snap => {
    S.cash.open.clear(); snap.forEach(d => S.cash.open.set(d.id, { id: d.id, ...d.data() })); redraw();
  }, e => console.warn('cash open', e.code)));
  watchCashToday();
  S.unsubs.push(() => S.cash.unsubToday?.());
}
function watchCashToday() {
  const t = todayStr();
  if (S.cash.todayDate === t) return;
  S.cash.unsubToday?.();
  S.cash.todayDate = t; S.cash.today = [];
  S.cash.unsubToday = onSnapshot(query(collection(db, 'cash_entries'), where('cashDate', '==', t)), snap => {
    S.cash.today = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (a.cashAt || 0) - (b.cashAt || 0));
    if (currentPage() === 'cash') refreshPage();
  }, e => console.warn('cash today', e.code));
}
function cashCount() {
  let n = 0;
  for (const e of S.cash?.open?.values() || []) {
    if (S.perms.cashier && e.status === 'requested') n++;
    else if (S.perms.cashOfficer && e.status === 'paid' && (e.requestedBy === S.uid || S.me.role === 'superadmin')) n++;
  }
  return n;
}
async function cashNotify(toUids, text) {
  await Promise.all([...new Set(toUids)].filter(u => u && u !== S.uid).map(toUid => addDoc(collection(db, 'notifications'), {
    toUid, fromUid: S.uid, fromName: S.me.name, taskId: '', taskNo: 'Cash', taskTitle: 'Cash Book', link: '#cash', type: 'cash', text: String(text).slice(0, 300), at: serverTimestamp(),
  }).catch(e => console.warn('notify', e))));
}
const cashierUids = () => [...S.users.values()].filter(u => u.active !== false && effectivePerms(u).cashier).map(u => u.id);
const timeOf = ms => (ms ? new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '');
function amountInput(name = 'amount') { return `<input class="form-control" type="number" name="${name}" min="1" step="1" required inputmode="numeric" placeholder="Amount (Rs)">`; }

function renderCash(c) {
  watchCashToday();
  const keep = {};
  $$('#cashBody form').forEach(f => [...f.elements].forEach(el => { if (el.name && el.value) keep[`${f.id}|${f.dataset.id || ''}|${el.name}`] = el.value; }));
  const st = S.cash.state;
  const tabs = [['cashier', 'Cashier', S.perms.cashier], ['officer', 'Payments (Accounts)', S.perms.cashOfficer],
    ['report', 'Reports', S.perms.cashReports], ['settings', 'Settings', S.me.role === 'superadmin']].filter(x => x[2]);
  if (!tabs.some(x => x[0] === S.cash.tab)) S.cash.tab = tabs[0]?.[0];
  const open = [...S.cash.open.values()];
  const reqTotal = open.filter(e => e.status === 'requested').reduce((a, e) => a + e.amount, 0);
  const jvTotal = open.filter(e => e.status === 'paid').reduce((a, e) => a + e.amount, 0);
  const tIn = S.cash.today.filter(e => e.type !== 'out' && e.type !== 'opening').reduce((a, e) => a + signed(e), 0);
  const tOut = S.cash.today.filter(e => e.type === 'out').reduce((a, e) => a + e.amount, 0);
  c.innerHTML = `
    <div class="page-head"><div><h4>Cash Book</h4><div class="text-muted small">Accounts sends payments → Cashier pays & confirms (cash balance goes down) → Accounts adds the ERP JV number → Completed.</div></div></div>
    ${['report', 'settings'].includes(S.cash.tab) ? '' : `<div class="stats">
      <div class="stat ok"><div class="v">${st === undefined ? '…' : st ? money(st.balance) : 'Not set'}</div><div class="l">Cash balance now</div></div>
      <div class="stat"><div class="v text-success">${money(tIn)}</div><div class="l">Cash in today</div></div>
      <div class="stat"><div class="v text-danger">${money(tOut)}</div><div class="l">Paid out today</div></div>
      <div class="stat warn"><div class="v">${money(reqTotal)}</div><div class="l">Waiting for cashier (${open.filter(e => e.status === 'requested').length})</div></div>
      <div class="stat warn"><div class="v">${money(jvTotal)}</div><div class="l">Paid, waiting for JV (${open.filter(e => e.status === 'paid').length})</div></div>
    </div>`}
    ${tabs.length > 1 ? `<ul class="nav nav-tabs cash-tabs mb-3">${tabs.map(([k, l]) => `<li class="nav-item"><a class="nav-link ${k === S.cash.tab ? 'active' : ''}" href="#" data-ctab="${k}">${l}</a></li>`).join('')}</ul>` : ''}
    <div id="cashBody"></div>`;
  $$('[data-ctab]').forEach(a => a.onclick = e => { e.preventDefault(); S.cash.tab = a.dataset.ctab; renderCash(c); });
  const body = $('#cashBody');
  ({ cashier: cashierTab, officer: officerTab, report: cashReportTab, settings: cashSettingsTab })[S.cash.tab]?.(body, c);
  $$('#cashBody form').forEach(f => [...f.elements].forEach(el => { const v = keep[`${f.id}|${f.dataset.id || ''}|${el.name}`]; if (el.name && v) el.value = v; }));
}

function cashTable(head, rows, { nums = [], name = 'cash', foot = null } = {}) { return table(head, rows, { nums, name, foot }); }

function cashierTab(box, c) {
  const st = S.cash.state;
  if (st === null) {
    box.innerHTML = `<div class="action-box bg-white" style="max-width:480px"><h6><i class="bi bi-safe"></i> Set opening cash balance</h6>
      <p class="small text-muted">Enter the cash in hand right now. This is done only once; after this the balance moves with every cash in and payment.</p>
      <form id="openForm">${amountInput()}<button class="btn btn-primary w-100 mt-2" type="submit">Save opening balance</button></form></div>`;
    $('#openForm').onsubmit = async e => {
      e.preventDefault();
      const amt = Math.round(Number(readForm(e.target).amount));
      if (!(amt >= 0)) return;
      await busy(e.target.querySelector('[type=submit]'), () => runTransaction(db, async tx => {
        const ref = doc(db, 'cash_state', 'main');
        if ((await tx.get(ref)).exists()) throw new Error('Opening balance is already set.');
        const t = todayStr();
        tx.set(ref, { opening: amt, openingDate: t, balance: amt, setBy: S.uid, setByName: S.me.name, updatedAt: serverTimestamp() });
        tx.set(doc(collection(db, 'cash_entries')), { type: 'opening', status: 'done', amount: amt, party: '', purpose: 'Opening balance', cashDate: t, cashAt: Date.now(), by: S.uid, byName: S.me.name, createdAt: serverTimestamp() });
      })).catch(() => {});
    };
    return;
  }
  const reqs = [...S.cash.open.values()].filter(e => e.status === 'requested').sort((a, b) => (a.requestedAt || 0) - (b.requestedAt || 0));
  const today = S.cash.today;
  box.innerHTML = `<div class="row g-3">
    <div class="col-lg-8"><div class="action-box bg-white">
      <h6><i class="bi bi-hourglass-split text-warning"></i> Payments to make (${reqs.length})</h6>
      <div class="small text-muted mb-2">Pay the person, then click <b>Confirm paid</b>. The amount is taken out of the cash balance.</div>
      ${reqs.length ? cashTable(['No', 'Requested', 'Pay to', 'Amount', 'Purpose', 'Sent by', ''], reqs.map(e => [e.no, fmtDate(e.requestedDate) + ' ' + timeOf(e.requestedAt), { html: `<b>${esc(e.party)}</b>`, text: e.party },
        { html: `<b>${money(e.amount)}</b>`, text: e.amount }, e.purpose || '-', e.requestedByName,
        { html: `<div class="btn-group btn-group-sm"><button class="btn btn-success no-busy" data-pay="${e.id}"><i class="bi bi-check2-circle"></i> Confirm paid</button><button class="btn btn-outline-danger no-busy" data-rej="${e.id}">Reject</button></div>`, text: '' }]), { nums: [3], name: 'to-pay' })
        : '<div class="empty"><i class="bi bi-check2-all"></i>No payments waiting.</div>'}
    </div></div>
    <div class="col-lg-4"><div class="action-box bg-white">
      <h6><i class="bi bi-box-arrow-in-down text-success"></i> Cash in</h6>
      <form id="cinForm">${amountInput()}
        <input class="form-control mt-2" name="party" placeholder="Received from (e.g. Bank, Sales counter)" required maxlength="80">
        <input class="form-control mt-2" name="purpose" placeholder="Remarks (optional)" maxlength="200">
        <button class="btn btn-success w-100 mt-2" type="submit">Add cash in</button></form>
    </div></div>
    <div class="col-12"><div class="action-box bg-white">
      <h6><i class="bi bi-journal-text"></i> Today's cash book · ${fmtDate(todayStr())}</h6>
      ${cashTable(['Time', 'Type', 'No', 'From / Pay to', 'Details', 'In', 'Out', 'By'], today.map(e => [timeOf(e.cashAt), CASH_TYPE[e.type] || e.type, e.no || '', e.party || '', e.purpose || '',
        e.type === 'out' ? '' : money(signed(e)), e.type === 'out' ? money(e.amount) : '', e.type === 'out' ? e.paidByName : e.byName]),
        { nums: [5, 6], name: 'cash-today', foot: ['', 'Total', '', '', '', money(today.filter(e => e.type !== 'out').reduce((a, e) => a + signed(e), 0)), money(today.filter(e => e.type === 'out').reduce((a, e) => a + e.amount, 0)), ''] })}
    </div></div></div>`;
  $('#cinForm').onsubmit = async e => {
    e.preventDefault();
    const f = readForm(e.target); const amt = Math.round(Number(f.amount));
    if (!(amt > 0)) return;
    await busy(e.target.querySelector('[type=submit]'), () => runTransaction(db, async tx => {
      const ref = doc(db, 'cash_state', 'main'); const s = await tx.get(ref);
      if (!s.exists()) throw new Error('Set the opening balance first.');
      tx.update(ref, { balance: (s.data().balance || 0) + amt, updatedAt: serverTimestamp() });
      tx.set(doc(collection(db, 'cash_entries')), { type: 'in', status: 'done', amount: amt, party: f.party, purpose: f.purpose || '', cashDate: todayStr(), cashAt: Date.now(), by: S.uid, byName: S.me.name, createdAt: serverTimestamp() });
    }), '✔ Added').then(() => e.target.reset()).catch(() => {});
  };
  $$('[data-pay]').forEach(b => b.onclick = async () => {
    const en = S.cash.open.get(b.dataset.pay); if (!en) return;
    if (!(await askConfirm(`Confirm you have paid <b>${money(en.amount)}</b> to <b>${esc(en.party)}</b>?<br><span class="small text-muted">${esc(en.no)} · ${esc(en.purpose || '')}</span>`, 'Yes, paid'))) return;
    try {
      await runTransaction(db, async tx => {
        const ref = doc(db, 'cash_state', 'main'), eref = doc(db, 'cash_entries', en.id);
        const [s, cur] = [await tx.get(ref), await tx.get(eref)];
        if (cur.data()?.status !== 'requested') throw new Error('This payment was already handled.');
        const bal = s.data()?.balance || 0;
        if (bal < en.amount) throw new Error(`Not enough cash. Balance is ${money(bal)}.`);
        tx.update(ref, { balance: bal - en.amount, updatedAt: serverTimestamp() });
        tx.update(eref, { status: 'paid', paidBy: S.uid, paidByName: S.me.name, paidAt: Date.now(), paidDate: todayStr(), cashDate: todayStr(), cashAt: Date.now() });
      });
      toast(`✔ Paid ${money(en.amount)} to ${esc(en.party)}`, 'success');
      cashNotify([en.requestedBy], `Paid ${money(en.amount)} to ${en.party} (${en.no}). Please add the ERP JV number.`);
    } catch (err) { if (err.code) console.error(err); toast(esc(err.code ? friendlyError(err) : err.message), 'danger', 7000); }
  });
  $$('[data-rej]').forEach(b => b.onclick = () => {
    const en = S.cash.open.get(b.dataset.rej); if (!en) return;
    openModal(`Reject ${esc(en.no)}`, `<form id="rejForm"><div class="mb-2">${esc(en.party)} · ${money(en.amount)}</div>
      <input class="form-control" name="reason" placeholder="Reason" required maxlength="200"><button class="btn btn-danger w-100 mt-2" type="submit">Reject payment</button></form>`, 'modal-md');
    $('#rejForm').onsubmit = async e => {
      e.preventDefault(); const reason = readForm(e.target).reason;
      await busy(e.target.querySelector('[type=submit]'), () => updateDoc(doc(db, 'cash_entries', en.id), { status: 'rejected', rejectedBy: S.uid, rejectedByName: S.me.name, rejectedAt: Date.now(), reason }))
        .then(() => { closeModal(); cashNotify([en.requestedBy], `Payment ${en.no} to ${en.party} (${money(en.amount)}) was rejected: ${reason}`); }).catch(() => {});
    };
  });
}

async function officerTab(box) {
  const seeAll = S.perms.cashReports || S.me.role === 'superadmin';
  const sub = S.cash.sub;
  const mineOnly = seeAll ? S.cash.mine : true;
  const pending = [...S.cash.open.values()].filter(e => !mineOnly || e.requestedBy === S.uid).sort((a, b) => (a.requestedAt || 0) - (b.requestedAt || 0));
  const payees = [...new Set([...S.cash.open.values()].map(e => e.party))];
  box.innerHTML = `<div class="row g-3">
    <div class="col-lg-4"><div class="action-box bg-white">
      <h6><i class="bi bi-send text-primary"></i> New payment for cashier</h6>
      <form id="payForm">
        <input class="form-control" name="party" placeholder="Pay to (name)" required maxlength="80" list="payeeList"><datalist id="payeeList">${payees.map(p => `<option value="${esc(p)}">`).join('')}</datalist>
        <div class="mt-2">${amountInput()}</div>
        <input class="form-control mt-2" name="purpose" placeholder="Purpose / remarks" maxlength="200">
        <button class="btn btn-primary w-100 mt-2" type="submit">Send to cashier</button></form>
    </div></div>
    <div class="col-lg-8"><div class="action-box bg-white">
      <div class="d-flex flex-wrap gap-2 align-items-center mb-2">
        <ul class="nav nav-pills gap-1"><li class="nav-item"><a class="nav-link ${sub === 'pending' ? 'active' : ''}" href="#" data-sub="pending">Pending (${pending.length})</a></li>
          <li class="nav-item"><a class="nav-link ${sub === 'completed' ? 'active' : ''}" href="#" data-sub="completed">Completed</a></li></ul>
        ${seeAll ? `<div class="form-check ms-auto"><input class="form-check-input" type="checkbox" id="mineOnly" ${S.cash.mine ? 'checked' : ''}><label class="form-check-label small" for="mineOnly">Only payments I sent</label></div>` : ''}
      </div>
      <div id="offList"></div>
    </div></div></div>`;
  $$('[data-sub]').forEach(a => a.onclick = e => { e.preventDefault(); S.cash.sub = a.dataset.sub; officerTab(box); });
  $('#mineOnly')?.addEventListener('change', e => { S.cash.mine = e.target.checked; officerTab(box); });
  $('#payForm').onsubmit = async e => {
    e.preventDefault();
    const f = readForm(e.target); const amt = Math.round(Number(f.amount));
    if (!(amt > 0)) return;
    let no = '';
    await busy(e.target.querySelector('[type=submit]'), () => runTransaction(db, async tx => {
      const cref = doc(db, 'counters', 'cash'); const cs = await tx.get(cref);
      const n = (cs.exists() ? cs.data().n || 0 : 0) + 1; no = `P-${String(n).padStart(4, '0')}`;
      tx.set(cref, { n }, { merge: true });
      tx.set(doc(collection(db, 'cash_entries')), { type: 'out', status: 'requested', no, amount: amt, party: f.party, purpose: f.purpose || '',
        requestedBy: S.uid, requestedByName: S.me.name, requestedAt: Date.now(), requestedDate: todayStr(), createdAt: serverTimestamp() });
    }), '✔ Sent').then(() => { e.target.reset(); cashNotify(cashierUids(), `Please pay ${money(amt)} to ${f.party} (${no}). ${f.purpose || ''}`); }).catch(() => {});
  };
  const list = $('#offList');
  if (sub === 'pending') {
    list.innerHTML = pending.length ? cashTable(['No', 'Requested', 'Pay to', 'Amount', 'Purpose', 'By', 'Status', 'Action'], pending.map(e => [e.no, fmtDate(e.requestedDate),
      { html: `<b>${esc(e.party)}</b>`, text: e.party }, { html: `<b>${money(e.amount)}</b>`, text: e.amount }, e.purpose || '-', e.requestedByName,
      { html: e.status === 'requested' ? '<span class="chip warn">Waiting for cashier</span>' : `<span class="chip ok">Paid ${fmtDate(e.paidDate)} ${timeOf(e.paidAt)}</span><div class="small text-muted">by ${esc(e.paidByName || '')}</div>`, text: e.status },
      { html: e.status === 'paid' ? `<form class="d-flex gap-1 jvForm" data-id="${e.id}"><input class="form-control form-control-sm" name="jv" placeholder="ERP JV no." required maxlength="40" style="min-width:110px"><button class="btn btn-sm btn-primary no-busy" type="submit">Complete</button></form>`
        : (e.requestedBy === S.uid || S.me.role === 'superadmin') ? `<button class="btn btn-sm btn-outline-danger no-busy" data-cancel="${e.id}">Cancel</button>` : '', text: '' }]), { nums: [3], name: 'payments-pending' })
      : '<div class="empty"><i class="bi bi-check2-all"></i>Nothing pending.</div>';
    $$('.jvForm', list).forEach(fm => fm.onsubmit = async ev => {
      ev.preventDefault();
      const jv = readForm(fm).jv;
      await busy(fm.querySelector('button'), () => updateDoc(doc(db, 'cash_entries', fm.dataset.id), { status: 'completed', jv, jvBy: S.uid, jvByName: S.me.name, jvAt: Date.now(), completedDate: todayStr() }), '✔').catch(() => {});
    });
    $$('[data-cancel]', list).forEach(b => b.onclick = async () => {
      const en = S.cash.open.get(b.dataset.cancel);
      if (!(await askConfirm(`Cancel payment <b>${esc(en.no)}</b> to ${esc(en.party)} (${money(en.amount)})?`, 'Cancel payment'))) return;
      try { await updateDoc(doc(db, 'cash_entries', en.id), { status: 'cancelled', cancelledBy: S.uid, cancelledByName: S.me.name, cancelledAt: Date.now() }); }
      catch (err) { toast(esc(friendlyError(err)), 'danger'); }
    });
  } else {
    const t = todayStr();
    S.cash.cf ||= monthStart(t); S.cash.ct ||= t;
    list.innerHTML = `<div class="d-flex flex-wrap gap-2 align-items-end mb-2">
        <div><label class="form-label small mb-0">Completed from</label><input type="date" class="form-control form-control-sm" id="cfFrom" value="${S.cash.cf}"></div>
        <div><label class="form-label small mb-0">To</label><input type="date" class="form-control form-control-sm" id="cfTo" value="${S.cash.ct}"></div>
        <input class="form-control form-control-sm" id="cfQ" placeholder="Search name / JV / no." style="max-width:220px">
      </div><div id="cfOut" class="text-muted small">Loading…</div>`;
    const load = async () => {
      S.cash.cf = $('#cfFrom').value || t; S.cash.ct = $('#cfTo').value || t;
      const snap = await getDocs(query(collection(db, 'cash_entries'), where('completedDate', '>=', S.cash.cf)));
      const inRange = snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(e => e.completedDate <= S.cash.ct);
      const all = inRange.filter(e => !mineOnly || e.requestedBy === S.uid).sort((a, b) => (b.jvAt || 0) - (a.jvAt || 0));
      const hidden = inRange.length - all.length;
      const draw = () => {
        const q = $('#cfQ').value.trim().toLowerCase();
        const rows = all.filter(e => !q || [e.no, e.party, e.jv, e.purpose].join(' ').toLowerCase().includes(q));
        $('#cfOut').innerHTML = (hidden ? `<div class="cr-alert warn small py-1 mb-2"><i class="bi bi-eye-slash"></i> ${hidden} completed payment${hidden > 1 ? 's' : ''} sent by other officers ${hidden > 1 ? 'are' : 'is'} hidden. Untick "Only payments I sent" to see ${hidden > 1 ? 'them' : 'it'}.</div>` : '')
          + cashTable(['No', 'Pay to', 'Amount', 'Purpose', 'Sent by', 'Paid on', 'Cashier', 'JV no.', 'JV by', 'Completed'], rows.map(e => [e.no, e.party, money(e.amount), e.purpose || '-', e.requestedByName || '',
          fmtDate(e.paidDate), e.paidByName || '', { html: `<b>${esc(e.jv)}</b>`, text: e.jv }, e.jvByName || '', fmtDate(e.completedDate)]),
          { nums: [2], name: 'payments-completed', foot: ['', 'Total', money(rows.reduce((a, e) => a + e.amount, 0)), '', '', '', '', '', '', ''] });
      };
      $('#cfQ').oninput = draw; draw();
    };
    $('#cfFrom').onchange = $('#cfTo').onchange = () => load().catch(err => toast(esc(friendlyError(err)), 'danger'));
    load().catch(err => { console.error(err); $('#cfOut').textContent = friendlyError(err); });
  }
}

async function cashReportTab(box) {
  const t = todayStr();
  const R = S.cash.r ||= { from: t, to: t };
  const presets = [['Today', t, t], ['Yesterday', addDays(t, -1), addDays(t, -1)], ['This week', weekStart(t), t], ['This month', monthStart(t), t],
    ['Last month', monthStart(addDays(monthStart(t), -1)), addDays(monthStart(t), -1)]];
  box.innerHTML = `<div class="cr-bar">
      <div class="btn-group btn-group-sm flex-wrap" role="group">${presets.map(([l, f, e], k) => `<button class="btn ${R.from === f && R.to === e ? 'btn-primary' : 'btn-outline-primary'} no-busy" data-cp="${k}">${l}</button>`).join('')}</div>
      <div class="cr-dates"><label>From</label><input type="date" class="form-control form-control-sm" id="crFrom" value="${R.from}" max="${t}">
        <label>To</label><input type="date" class="form-control form-control-sm" id="crTo" value="${R.to}" max="${t}">
        <button class="btn btn-sm btn-primary no-busy" id="crGo">Show</button></div>
      <div class="cr-exp"><button class="btn btn-sm btn-outline-success no-busy" id="crXls"><i class="bi bi-file-earmark-excel"></i> Excel</button>
        <button class="btn btn-sm btn-outline-danger no-busy" id="crPdf"><i class="bi bi-file-earmark-pdf"></i> PDF</button></div>
    </div><div id="crOut" class="text-muted small">Loading…</div>`;
  let V = null;
  const load = async () => {
    R.from = $('#crFrom').value || t; R.to = $('#crTo').value || t; if (R.to < R.from) [R.from, R.to] = [R.to, R.from];
    const [snap, st] = await Promise.all([getDocs(query(collection(db, 'cash_entries'), where('cashDate', '>=', R.from))), getDoc(doc(db, 'cash_state', 'main'))]);
    const moves = snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(e => e.type !== 'out' || ['paid', 'completed'].includes(e.status));
    const bal = st.exists() ? st.data().balance || 0 : 0;
    const after = moves.filter(e => e.cashDate > R.to).reduce((a, e) => a + signed(e), 0);
    const inRange = moves.filter(e => e.cashDate <= R.to).sort((a, b) => a.cashDate.localeCompare(b.cashDate) || (a.cashAt || 0) - (b.cashAt || 0));
    const closing = bal - after;
    // the one-time 'opening' entry is part of the opening balance, not cash in
    const net = inRange.filter(e => e.type !== 'opening').reduce((a, e) => a + signed(e), 0);
    const opening = closing - net;
    const cin = inRange.filter(e => e.type !== 'out' && e.type !== 'opening').reduce((a, e) => a + signed(e), 0);
    const out = inRange.filter(e => e.type === 'out');
    const cout = out.reduce((a, e) => a + e.amount, 0);
    const days = []; let run = opening;
    for (let d = R.from; d <= R.to; d = addDays(d, 1)) {
      const ds = inRange.filter(e => e.cashDate === d);
      const i = ds.filter(e => e.type !== 'out' && e.type !== 'opening').reduce((a, e) => a + signed(e), 0), o = ds.filter(e => e.type === 'out').reduce((a, e) => a + e.amount, 0);
      if (ds.length) days.push({ d, open: run, i, o, close: run + i - o, n: ds.filter(e => e.type === 'out').length });
      run += i - o;
    }
    const byParty = new Map();
    out.forEach(e => { const p = byParty.get(e.party) || { party: e.party, n: 0, amt: 0, noJv: 0 }; p.n++; p.amt += e.amount; if (e.status !== 'completed') p.noJv++; byParty.set(e.party, p); });
    const parties = [...byParty.values()].sort((a, b) => b.amt - a.amt);
    const noJv = out.filter(e => e.status !== 'completed');
    V = { opening, cin, cout, closing, days, parties, inRange, noJv };
    const period = R.from === R.to ? fmtDate(R.from) : `${fmtDate(R.from)} to ${fmtDate(R.to)}`;
    const noJvAmt = noJv.reduce((x, e) => x + e.amount, 0);
    const box2 = (title, sub, inner, cls = '') => `<div class="cr-card ${cls}"><div class="cr-card-h"><b>${title}</b><span>${sub}</span></div>${inner}</div>`;
    const empty = txt => `<div class="cr-empty"><i class="bi bi-inbox"></i> ${txt}</div>`;
    const tbl = (cols, head, rows, foot) => `<table class="cr-tbl"><colgroup>${cols.map(w => `<col style="width:${w}%">`).join('')}</colgroup>
      <thead><tr>${head.map(([h, n]) => `<th class="${n ? 'num' : ''}">${h}</th>`).join('')}</tr></thead>
      <tbody>${rows.map(r => `<tr>${r.map((v, i) => `<td class="${head[i][1] ? 'num' : ''}" data-label="${head[i][0]}">${v}</td>`).join('')}</tr>`).join('')}</tbody>
      ${foot ? `<tfoot><tr>${foot.map((v, i) => `<td class="${head[i][1] ? 'num' : ''}" data-label="${head[i][0]}">${v}</td>`).join('')}</tr></tfoot>` : ''}</table>`;
    const typeChip = e => `<span class="cr-type t-${e.type}">${CASH_TYPE[e.type] || esc(e.type)}</span>`;
    const amtCell = (v, cls) => (v ? `<span class="${cls}">${money(v)}</span>` : '<span class="text-muted">-</span>');
    $('#crOut').innerHTML = `
      <div class="cr-period"><i class="bi bi-calendar3"></i> ${period}</div>
      <div class="cr-flow">
        <div class="cr-f"><span>Opening balance</span><b>${money(opening)}</b><small>start of ${fmtDate(R.from)}</small></div>
        <div class="cr-op">+</div>
        <div class="cr-f in"><span>Cash in</span><b>${money(cin)}</b><small>${inRange.filter(e => e.type === 'in').length} entries</small></div>
        <div class="cr-op">−</div>
        <div class="cr-f out"><span>Paid out</span><b>${money(cout)}</b><small>${out.length} payments</small></div>
        <div class="cr-op">=</div>
        <div class="cr-f close"><span>Closing balance</span><b>${money(closing)}</b><small>end of ${fmtDate(R.to)}</small></div>
      </div>
      ${noJv.length ? `<div class="cr-alert warn"><i class="bi bi-exclamation-triangle-fill"></i> <b>${noJv.length} payment${noJv.length > 1 ? 's' : ''} (${money(noJvAmt)})</b> paid but ERP JV number is still missing.</div>`
        : out.length ? `<div class="cr-alert ok"><i class="bi bi-check-circle-fill"></i> All ${out.length} payments have a JV number.</div>` : ''}
      <div class="cr-grid">
        ${box2('Daily summary', `${days.length} day${days.length === 1 ? '' : 's'}`, days.length ? tbl([20, 18, 17, 17, 11, 17], [['Date'], ['Opening', 1], ['Cash in', 1], ['Paid out', 1], ['Count', 1], ['Closing', 1]],
          days.map(x => [`<span class="text-nowrap">${fmtDate(x.d)} <span class="text-muted">${weekday(x.d)}</span></span>`, money(x.open), amtCell(x.i, 'c-in'), amtCell(x.o, 'c-out'), x.n || '-', `<b>${money(x.close)}</b>`]),
          days.length > 1 ? ['<b>Total</b>', money(opening), amtCell(cin, 'c-in'), amtCell(cout, 'c-out'), out.length, `<b>${money(closing)}</b>`] : null) : empty('No cash movement in this period.'))}
        ${box2('Payments by person', `${parties.length} ${parties.length === 1 ? 'person' : 'people'}`, parties.length ? tbl([42, 16, 26, 16], [['Paid to'], ['Count', 1], ['Amount', 1], ['No JV', 1]],
          parties.map(p => [esc(p.party), p.n, `<b>${money(p.amt)}</b>`, p.noJv ? `<span class="cr-type t-warn">${p.noJv}</span>` : '<span class="text-muted">-</span>']),
          ['<b>Total</b>', out.length, `<b>${money(cout)}</b>`, noJv.length || '-']) : empty('No payments in this period.'))}
      </div>
      ${box2('All entries', `${inRange.length} entr${inRange.length === 1 ? 'y' : 'ies'}`, inRange.length ? tbl([12, 11, 7, 13, 18, 10, 10, 9, 10], [['Date / time'], ['Type'], ['No'], ['From / Pay to'], ['Details'], ['In', 1], ['Out', 1], ['JV no.'], ['By']],
        inRange.map(e => [`<span class="text-nowrap">${fmtDate(e.cashDate)}</span><div class="small text-muted">${timeOf(e.cashAt)}</div>`, typeChip(e), esc(e.no || ''), esc(e.party || ''), `<span class="cr-wrap">${esc(e.purpose || '')}</span>`,
          e.type === 'out' ? '' : amtCell(signed(e), signed(e) < 0 ? 'c-out' : 'c-in'), e.type === 'out' ? amtCell(e.amount, 'c-out') : '',
          e.type === 'out' ? (e.jv ? `<span class="text-nowrap">${esc(e.jv)}</span>` : '<span class="cr-type t-warn">missing</span>') : '',
          `<span class="small">${esc(e.type === 'out' ? `${e.requestedByName || ''} → ${e.paidByName || ''}` : e.byName || '')}</span>`])) : empty('No entries in this period.'), 'full')}`;
  };
  const go = () => load().catch(e => { console.error(e); toast(esc(friendlyError(e)), 'danger'); });
  $$('[data-cp]').forEach(b => b.onclick = () => { const [, f, e] = presets[b.dataset.cp]; R.from = f; R.to = e; cashReportTab(box); });
  $('#crGo').onclick = go;
  $('#crFrom').onchange = $('#crTo').onchange = () => { $$('[data-cp]').forEach(b => b.className = b.className.replace('btn-primary', 'btn-outline-primary')); go(); };
  $('#crXls').onclick = async () => {
    if (!V) return;
    const XLSX = await ensureXLSX(); const wb = XLSX.utils.book_new();
    const add = (n, rows) => XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows.length ? rows : [{ Info: 'No data' }]), n);
    add('Summary', [{ From: fmtDate(R.from), To: fmtDate(R.to), Opening: V.opening, 'Cash in': V.cin, 'Paid out': V.cout, Closing: V.closing, 'JV missing': V.noJv.length }]);
    add('By person', V.parties.map(p => ({ 'Paid to': p.party, Payments: p.n, Amount: p.amt, 'JV missing': p.noJv })));
    add('Daily', V.days.map(x => ({ Date: fmtDate(x.d), Opening: x.open, 'Cash in': x.i, 'Paid out': x.o, Payments: x.n, Closing: x.close })));
    add('Entries', V.inRange.map(e => ({ Date: fmtDate(e.cashDate), Time: timeOf(e.cashAt), Type: CASH_TYPE[e.type] || e.type, No: e.no || '', 'From / Pay to': e.party || '', Details: e.purpose || '',
      In: e.type === 'out' ? '' : signed(e), Out: e.type === 'out' ? e.amount : '', 'JV no.': e.jv || '', 'Requested by': e.requestedByName || '', 'Cashier': e.paidByName || e.byName || '' })));
    XLSX.writeFile(wb, `Cash-${R.from}${R.to !== R.from ? '_to_' + R.to : ''}.xlsx`);
  };
  $('#crPdf').onclick = () => {
    if (!V) return;
    printDoc(`Cash report: ${fmtDate(R.from)}${R.to !== R.from ? ' to ' + fmtDate(R.to) : ''}`, [
      ['kpi', [['Opening', money(V.opening)], ['Cash in', money(V.cin)], ['Paid out', money(V.cout)], ['Closing', money(V.closing)], ['JV missing', V.noJv.length]]],
      ['Payments by person', ['Paid to', 'Payments', 'Total amount', 'JV missing'], V.parties.map(p => [p.party, p.n, money(p.amt), p.noJv || '-'])],
      ['Daily summary', ['Date', 'Opening', 'Cash in', 'Paid out', 'Payments', 'Closing'], V.days.map(x => [fmtDate(x.d), money(x.open), money(x.i), money(x.o), x.n, money(x.close)])],
      ['All entries', ['Date', 'Time', 'Type', 'No', 'From / Pay to', 'Details', 'In', 'Out', 'JV no.'], V.inRange.map(e => [fmtDate(e.cashDate), timeOf(e.cashAt), CASH_TYPE[e.type] || e.type, e.no || '', e.party || '', e.purpose || '',
        e.type === 'out' ? '' : money(signed(e)), e.type === 'out' ? money(e.amount) : '', e.type === 'out' ? e.jv || 'missing' : ''])],
    ]);
  };
  await go();
}

// simple printable page (Save as PDF)
function printDoc(title, sections) {
  const w = window.open('', '_blank');
  if (!w) return toast('Please allow pop-ups for this site, then try again.', 'warning', 6000);
  const tbl = (head, rows) => `<table><thead><tr>${head.map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.length ? rows.map(r => `<tr>${r.map(v => `<td>${esc(v)}</td>`).join('')}</tr>`).join('') : `<tr><td colspan="${head.length}">No data</td></tr>`}</tbody></table>`;
  w.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>
    body{font-family:Segoe UI,Arial,sans-serif;font-size:12px;color:#1f2937;margin:18px} h1{font-size:18px;color:#1f4e8c;margin:0 0 2px} h2{font-size:14px;color:#1f4e8c;margin:16px 0 6px}
    .sub{color:#666;margin-bottom:10px} .kpi{display:flex;flex-wrap:wrap;gap:10px;margin:8px 0} .kpi div{border:1px solid #d8dee9;border-radius:6px;padding:6px 10px} .kpi b{font-size:15px;display:block}
    table{border-collapse:collapse;width:100%} th{background:#1f4e8c;color:#fff;text-align:left} th,td{border:1px solid #d8dee9;padding:4px 6px;vertical-align:top} tr{page-break-inside:avoid}
    @page{size:A4;margin:12mm} @media print{.noprint{display:none}}</style></head><body>
    <div class="noprint" style="margin-bottom:10px"><button onclick="window.print()">Save as PDF / Print</button></div>
    <h1>${esc(title)}</h1><div class="sub">Printed ${esc(new Date().toLocaleString('en-GB'))} by ${esc(S.me.name)}</div>
    ${sections.map(s => s[0] === 'kpi' ? `<div class="kpi">${s[1].map(([l, v]) => `<div>${esc(l)}<b>${esc(v)}</b></div>`).join('')}</div>` : `<h2>${esc(s[0])}</h2>${tbl(s[1], s[2])}`).join('')}
    <script>setTimeout(function(){window.print()},400)<\/script></body></html>`);
  w.document.close();
}

function cashSettingsTab(box) {
  const st = S.cash.state;
  const who = k => [...S.users.values()].filter(u => u.active !== false && effectivePerms(u)[k]).map(u => esc(u.name)).join(', ') || '<span class="text-muted">nobody yet</span>';
  box.innerHTML = `<div class="row g-3"><div class="col-lg-6"><div class="action-box bg-white">
      <h6><i class="bi bi-people"></i> Who has access</h6>
      <div class="small mb-1"><b>Cashier:</b> ${who('cashier')}</div>
      <div class="small mb-1"><b>Accounts officer (sends payments, adds JV):</b> ${who('cashOfficer')}</div>
      <div class="small mb-2"><b>Cash reports:</b> ${who('cashReports')}</div>
      <div class="small text-muted">Change access in <a href="#users">Users &amp; Access</a>: edit a user and tick Cashier / Accounts officer / Cash reports (or choose the role "Cashier" or "Accounts Officer").</div>
    </div></div>
    <div class="col-lg-6"><div class="action-box bg-white">
      <h6><i class="bi bi-sliders"></i> Opening & adjustment</h6>
      <div class="small mb-2">${st ? `Opening balance <b>${money(st.opening)}</b> set on ${fmtDate(st.openingDate)}. Balance now <b>${money(st.balance)}</b>.` : 'Opening balance is not set yet (the cashier sets it once).'}</div>
      ${st ? `<form id="adjForm"><div class="small text-muted mb-1">Correct the balance after a cash count. Use a minus amount to reduce. It is saved as an "Adjustment" entry.</div>
        <input class="form-control" type="number" name="amount" step="1" required placeholder="+ / - amount">
        <input class="form-control mt-2" name="purpose" required maxlength="200" placeholder="Reason">
        <button class="btn btn-outline-primary w-100 mt-2" type="submit">Save adjustment</button></form>` : ''}
    </div></div></div>`;
  $('#adjForm')?.addEventListener('submit', async e => {
    e.preventDefault();
    const f = readForm(e.target); const amt = Math.round(Number(f.amount));
    if (!amt) return;
    await busy(e.target.querySelector('[type=submit]'), () => runTransaction(db, async tx => {
      const ref = doc(db, 'cash_state', 'main'); const s = await tx.get(ref);
      tx.update(ref, { balance: (s.data().balance || 0) + amt, updatedAt: serverTimestamp() });
      tx.set(doc(collection(db, 'cash_entries')), { type: 'adjust', status: 'done', amount: amt, party: '', purpose: f.purpose, cashDate: todayStr(), cashAt: Date.now(), by: S.uid, byName: S.me.name, createdAt: serverTimestamp() });
    })).then(() => e.target.reset()).catch(() => {});
  });
}
