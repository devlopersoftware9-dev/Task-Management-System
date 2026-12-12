import { initializeApp, deleteApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import {
  getAuth, connectAuthEmulator, signInWithEmailAndPassword, createUserWithEmailAndPassword, signOut, onAuthStateChanged,
  updatePassword, EmailAuthProvider, reauthenticateWithCredential,
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';
import {
  initializeFirestore, connectFirestoreEmulator, memoryLocalCache, persistentLocalCache, persistentMultipleTabManager,
  doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, addDoc, collection, query, where, onSnapshot,
  serverTimestamp, writeBatch, runTransaction, arrayUnion, increment,
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';
import { firebaseConfig, EMAIL_DOMAIN, APP_TITLE } from './firebase-config.js?v=2';
import {
  ROLES, PERM_LABELS, effectivePerms, todayStr, dateStr, fmtDate, addDays, daysBetween, slug,
  taskMetrics, groupReport, trend, lastWeeks, lastMonths, pendingAgeing, AGE_BUCKETS, toCSV, searchMatch,
  weekStart, weekEnd, monthStart, monthEnd,
} from './logic.js?v=2';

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

function askConfirm(html, yes = 'Haan') {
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
  if (c.includes('invalid-credential') || c.includes('wrong-password') || c.includes('user-not-found')) return 'Username ya password ghalat hai.';
  if (c.includes('email-already-in-use')) return 'Yeh username pehle se mojood hai.';
  if (c.includes('weak-password')) return 'Password kam az kam 6 characters ka ho.';
  if (c.includes('permission-denied')) return 'Aap ko is kaam ki ijazat nahi hai.';
  if (c.includes('too-many-requests')) return 'Bohat dafa koshish hui, thori der baad try karein.';
  if (c.includes('unavailable') || c.includes('network')) return 'Internet connection check karein.';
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
      showLogin(snap.exists() ? 'Aap ka account band hai. Super Admin se rabta karein.' : 'Aap ka profile nahi mila. Super Admin se rabta karein.');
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

  S.unsubs.push(onSnapshot(query(collection(db, 'notifications'), where('toUid', '==', S.uid)), snap => {
    S.notifs = snap.docs.map(d => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (b.at?.toMillis?.() || Date.now()) - (a.at?.toMillis?.() || Date.now()));
    if (!S.firstNotif) {
      snap.docChanges().filter(c => c.type === 'added' && !c.doc.metadata.hasPendingWrites).forEach(c => alertNotif(c.doc.data()));
    }
    S.firstNotif = false;
    renderNotifs();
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
  toast(p === 'granted' ? 'Alerts on ho gaye. App khula ho (ya background mein) to alert aayega.' : 'Alerts ki ijazat nahi mili.', p === 'granted' ? 'success' : 'warning');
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
    <div class="notif unread" data-id="${n.id}" data-task="${esc(n.taskId)}">
      <div><b>${esc(n.fromName)}</b> · <span class="text-muted small">${esc(n.taskNo || '')}</span></div>
      <div>${esc(n.text)}</div>
      <div class="w">${esc(n.taskTitle)} · ${n.at?.toDate ? n.at.toDate().toLocaleString() : ''}</div>
    </div>`).join('') : '<div class="empty m-3"><i class="bi bi-bell-slash"></i>Koi nayi notification nahi</div>';
  $$('#notifList .notif').forEach(el => el.onclick = () => {
    deleteDoc(doc(db, 'notifications', el.dataset.id)).catch(console.error);
    bootstrap.Offcanvas.getOrCreateInstance('#notifPanel').hide();
    if (el.dataset.task) openTask(el.dataset.task);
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
  inbox: { label: 'Mera Inbox', short: 'Inbox', icon: 'inbox', ok: () => true, count: () => S.inbox.size },
  assigned: { label: 'Maine Diye Tasks', short: 'Diye', icon: 'send', ok: () => S.perms.assign || S.assigned.size > 0, count: () => S.assigned.size },
  all: { label: 'Sab Pending Tasks', short: 'Sab', icon: 'list-task', ok: () => S.perms.viewAll, count: () => S.allPending.size },
  completed: { label: 'Completed', short: 'Done', icon: 'check2-circle', ok: () => true },
  reports: { label: 'Reports', short: 'Reports', icon: 'bar-chart-line', ok: () => S.perms.reports },
  users: { label: 'Users & Access', short: 'Users', icon: 'people', ok: () => S.me?.role === 'superadmin' },
  profile: { label: 'Profile', short: 'Profile', icon: 'person', ok: () => true, hidden: true },
};
const currentPage = () => { const p = location.hash.replace('#', '').split('/')[0]; return PAGES[p]?.ok() ? p : 'inbox'; };

function renderNav() {
  if (!S.me) return;
  const cur = currentPage();
  const items = Object.entries(PAGES).filter(([, p]) => p.ok() && !p.hidden);
  const badge = p => { const n = p.count?.(); return n ? `<span class="badge rounded-pill bg-danger">${n}</span>` : ''; };
  $('#sidebar').innerHTML = items.map(([k, p]) => `<a href="#${k}" class="${k === cur ? 'active' : ''}"><i class="bi bi-${p.icon}"></i>${p.label}${badge(p)}</a>`).join('')
    + `<a href="#profile" class="${cur === 'profile' ? 'active' : ''}"><i class="bi bi-person"></i>Profile</a>`;
  const bItems = items.length < 5 ? [...items, ['profile', PAGES.profile]] : items.slice(0, 5);
  $('#bottomnav').innerHTML = bItems.map(([k, p]) => `<a href="#${k}" class="${k === cur ? 'active' : ''}"><i class="bi bi-${p.icon}"></i>${p.short}${badge(p)}</a>`).join('');
}

window.addEventListener('hashchange', route);
function route() { if (!S.me) return; renderNav(); renderPage(true); window.scrollTo(0, 0); }
let refreshTimer = null;
function refreshPage() { clearTimeout(refreshTimer); refreshTimer = setTimeout(() => renderPage(false), 80); }

function renderPage(fresh) {
  const p = currentPage();
  const c = $('#content');
  // keep typing focus/scroll when live data refreshes
  if (!fresh && ['reports', 'profile', 'completed'].includes(p)) return;
  if (!fresh && p === 'users' && $('#modal').classList.contains('show')) return;
  const y = window.scrollY;
  ({ inbox: () => renderTaskPage(c, 'inbox'), assigned: () => renderTaskPage(c, 'assigned'), all: () => renderTaskPage(c, 'all'),
    completed: () => renderCompleted(c), reports: () => renderReports(c), users: () => renderUsers(c), profile: () => renderProfile(c) })[p]();
  if (!fresh) window.scrollTo(0, y);
}

// ---------------------------------------------------------------- task lists
function taskCard(t) {
  const m = taskMetrics(t);
  const done = t.status === 'done';
  const [pl, pc] = PRIORITY[t.priority] || PRIORITY.normal;
  const chips = [];
  if (done) {
    chips.push(`<span class="chip ok">${m.daysTaken} din mein done</span>`);
    chips.push(m.onTimeFirst ? '<span class="chip ok">On time</span>' : `<span class="chip bad">${m.lateDays} din late</span>`);
  } else {
    chips.push(`<span class="chip">${m.pendingDays} din se pending</span>`);
    if (m.isOverdue) chips.push(`<span class="chip bad">${m.overdueDays} din overdue</span>`);
    else if ((t.currentDue || t.initialDue) === todayStr()) chips.push('<span class="chip warn">Aaj due</span>');
    if (!m.updates) chips.push('<span class="chip warn">Abhi koi update nahi</span>');
  }
  if (m.updates) chips.push(`<span class="chip grey">${m.updates} updates</span>`);
  if (m.dueChanges) chips.push(`<span class="chip grey">Due date ${m.dueChanges}x badli</span>`);
  return `<div class="task-card ${done ? 'done' : m.isOverdue ? 'overdue' : ''}" data-id="${t.id}">
    <div class="d-flex justify-content-between align-items-center"><span class="no">${esc(t.taskNo || '')}</span>${t.priority && t.priority !== 'normal' ? `<span class="chip ${pc}">${pl}</span>` : ''}</div>
    <div class="t">${esc(t.title)}</div>
    <div class="meta">
      <span>Assigner: <b>${esc(t.assignerName)}</b></span><span>Assignee: <b>${esc(t.assigneeName)}</b></span>
      <span>Diya: <b>${fmtDate(t.createdDate)}</b></span>
      ${done ? `<span>Done: <b>${fmtDate(t.completedDate)}</b></span>` : `<span>Due: <b>${fmtDate(t.currentDue || t.initialDue)}</b></span>`}
    </div>
    <div class="chips">${chips.join('')}</div>
    ${t.lastRemarks ? `<div class="remark"><i class="bi bi-chat-left-text"></i> ${esc(t.lastRemarks)}</div>` : ''}
  </div>`;
}

function bindCards(root) { $$('.task-card', root).forEach(el => el.onclick = () => openTask(el.dataset.id)); }

function personOptions(selected = '', { onlyActive = false } = {}) {
  return [...S.users.values()].filter(u => !onlyActive || u.active !== false).sort((a, b) => a.name.localeCompare(b.name))
    .map(u => `<option value="${u.id}" ${u.id === selected ? 'selected' : ''}>${esc(u.name)}${u.department ? ' · ' + esc(u.department) : ''}${u.active === false ? ' (band)' : ''}</option>`).join('');
}

function renderTaskPage(c, kind) {
  const src = { inbox: S.inbox, assigned: S.assigned, all: S.allPending }[kind];
  const f = S.filters[kind] ||= { q: '', person: '', show: '', sort: 'pending' };
  const title = PAGES[kind].label;
  const personField = kind === 'inbox' ? 'assignerUid' : kind === 'assigned' ? 'assigneeUid' : 'assigneeUid';
  const personLabel = kind === 'inbox' ? 'Sab assigners' : 'Sab assignees';
  const today = todayStr();
  let list = [...src.values()];
  const all = list;
  list = list.filter(t => searchMatch(t, f.q) && (!f.person || t[personField] === f.person || (kind === 'all' && t.assignerUid === f.person)));
  const due = t => t.currentDue || t.initialDue || '9999';
  if (f.show === 'overdue') list = list.filter(t => due(t) < today);
  if (f.show === 'today') list = list.filter(t => due(t) === today);
  if (f.show === 'week') list = list.filter(t => due(t) >= today && due(t) <= addDays(today, 7));
  if (f.show === 'noupdate') list = list.filter(t => !(t.updatesCount > 0));
  const sorters = {
    pending: (a, b) => a.createdDate.localeCompare(b.createdDate),
    due: (a, b) => due(a).localeCompare(due(b)),
    new: (a, b) => b.createdDate.localeCompare(a.createdDate) || (b.taskNo || '').localeCompare(a.taskNo || ''),
    updated: (a, b) => (b.lastUpdateAt?.toMillis?.() || 0) - (a.lastUpdateAt?.toMillis?.() || 0),
  };
  list.sort(sorters[f.sort] || sorters.pending);
  const people = [...new Set(all.map(t => t[personField]))];
  const overdue = all.filter(t => due(t) < today).length;
  const dueToday = all.filter(t => due(t) === today).length;
  const noUpd = all.filter(t => !(t.updatesCount > 0)).length;

  const hadFocus = document.activeElement?.id === 'fq';
  c.innerHTML = `
    <div class="page-head"><h4>${title}</h4>
      ${S.perms.assign ? '<button class="btn btn-primary no-busy" id="newTaskBtn"><i class="bi bi-plus-lg"></i> Naya Task</button>' : ''}</div>
    <div class="stats">
      <div class="stat"><div class="v">${all.length}</div><div class="l">Pending</div></div>
      <div class="stat bad"><div class="v">${overdue}</div><div class="l">Overdue</div></div>
      <div class="stat warn"><div class="v">${dueToday}</div><div class="l">Aaj due</div></div>
      <div class="stat"><div class="v">${noUpd}</div><div class="l">Koi update nahi</div></div>
    </div>
    <div class="filters">
      <input class="form-control" id="fq" placeholder="Search…" value="${esc(f.q)}">
      <select class="form-select" id="fperson"><option value="">${personLabel}</option>${people.map(id => {
        const u = S.users.get(id); const name = u?.name || all.find(t => t[personField] === id)?.[kind === 'inbox' ? 'assignerName' : 'assigneeName'] || id;
        return `<option value="${id}" ${id === f.person ? 'selected' : ''}>${esc(name)}</option>`; }).join('')}</select>
      <select class="form-select" id="fshow">
        <option value="">Sab dikhayein</option><option value="overdue">Sirf overdue</option><option value="today">Aaj due</option>
        <option value="week">Agle 7 din mein due</option><option value="noupdate">Jin par update nahi aaya</option></select>
      <select class="form-select" id="fsort">
        <option value="pending">Sab se purane pehle</option><option value="due">Due date ke hisaab se</option>
        <option value="new">Naye pehle</option><option value="updated">Latest update pehle</option></select>
    </div>
    ${list.length ? `<div class="task-list">${list.map(taskCard).join('')}</div>`
      : `<div class="empty"><i class="bi bi-emoji-smile"></i>${all.length ? 'Is filter mein koi task nahi' : 'Koi pending task nahi'}</div>`}`;
  $('#fshow').value = f.show; $('#fsort').value = f.sort;
  const fq = $('#fq');
  fq.oninput = () => { f.q = fq.value; renderTaskPage(c, kind); };
  if (hadFocus) { fq.focus(); fq.setSelectionRange(fq.value.length, fq.value.length); }
  $('#fperson').onchange = e => { f.person = e.target.value; renderTaskPage(c, kind); };
  $('#fshow').onchange = e => { f.show = e.target.value; renderTaskPage(c, kind); };
  $('#fsort').onchange = e => { f.sort = e.target.value; renderTaskPage(c, kind); };
  $('#newTaskBtn')?.addEventListener('click', () => openTaskForm());
  bindCards(c);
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
        <div class="stat"><div class="v">${ms.length ? avg : '-'}</div><div class="l">Average din</div></div>
        <div class="stat ok"><div class="v">${list.length ? Math.round(onTime / list.length * 100) : 0}%</div><div class="l">On time (pehli due date)</div></div>
      </div>
      ${list.length ? `<div class="task-list">${list.map(taskCard).join('')}</div>` : '<div class="empty"><i class="bi bi-inbox"></i>Is muddat mein koi completed task nahi</div>'}`;
    bindCards($('#cList'));
    if (!$('#cperson').dataset.filled) {
      $('#cperson').innerHTML = '<option value="">Sab log</option>' + [...people].sort((a, b) => String(a[1]).localeCompare(String(b[1])))
        .map(([id, n]) => `<option value="${id}" ${id === f.person ? 'selected' : ''}>${esc(n)}</option>`).join('');
      $('#cperson').dataset.filled = 1;
    }
  };
  c.innerHTML = `
    <div class="page-head"><h4>Completed Tasks</h4><button class="btn btn-outline-secondary btn-sm no-busy" id="cRefresh"><i class="bi bi-arrow-clockwise"></i> Refresh</button></div>
    <div class="filters">
      <input class="form-control" id="cq" placeholder="Search…" value="${esc(f.q)}">
      <select class="form-select" id="cperson"></select>
      <input type="date" class="form-control" id="cfrom" value="${f.from}" title="Se">
      <input type="date" class="form-control" id="cto" value="${f.to}" title="Tak">
    </div><div id="cList"></div>`;
  $('#cq').oninput = e => { f.q = e.target.value; draw(); };
  $('#cperson').onchange = e => { f.person = e.target.value; draw(); };
  $('#cfrom').onchange = e => { f.from = e.target.value; draw(); };
  $('#cto').onchange = e => { f.to = e.target.value; draw(); };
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

function openTaskForm(t = null) {
  const edit = !!t;
  const users = [...S.users.values()].filter(u => u.active !== false).sort((a, b) => a.name.localeCompare(b.name));
  const html = `
    <form id="taskForm">
      <div class="mb-2"><label class="form-label">Task ka title *</label><input class="form-control" name="title" required maxlength="200" value="${esc(t?.title)}"></div>
      <div class="mb-2"><label class="form-label">Tafseel</label><textarea class="form-control" name="description" rows="3" maxlength="3000">${esc(t?.description)}</textarea></div>
      <div class="row g-2 mb-2">
        <div class="col-6"><label class="form-label">Due date *</label><input type="date" class="form-control" name="due" required min="${edit ? '' : todayStr()}" value="${t ? (t.currentDue || t.initialDue) : addDays(todayStr(), 3)}"></div>
        <div class="col-6"><label class="form-label">Priority</label><select class="form-select" name="priority">
          ${Object.entries(PRIORITY).map(([k, [l]]) => `<option value="${k}" ${t?.priority === k ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
      </div>
      ${edit ? `<div class="mb-3"><label class="form-label">Assignee</label><select class="form-select" name="assignee">${personOptions(t.assigneeUid, { onlyActive: true })}</select></div>`
      : `<label class="form-label">Kis ko dena hai? * <span class="text-muted small">(aik se zyada select kar sakte hain — har aik ko alag task jayega)</span></label>
      <input class="form-control form-control-sm mb-1" placeholder="Naam search karein…" id="asSearch">
      <div class="border rounded p-2 mb-3" style="max-height:220px;overflow:auto" id="asList">
        ${users.map(u => `<div class="form-check" data-n="${esc((u.name + ' ' + (u.department || '')).toLowerCase())}">
          <input class="form-check-input" type="checkbox" name="assignees" value="${u.id}" id="as_${u.id}">
          <label class="form-check-label" for="as_${u.id}">${esc(u.name)} <span class="text-muted small">${esc(u.department || '')} ${esc(u.designation || '')}</span></label></div>`).join('')}
      </div>`}
      <button class="btn btn-primary w-100" type="submit">${edit ? 'Changes save karein' : 'Task assign karein'}</button>
    </form>`;
  openModal(edit ? `Edit ${esc(t.taskNo)}` : '<i class="bi bi-plus-circle"></i> Naya Task', html);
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
      if (!f.assignees?.length) { toast('Kam az kam aik assignee select karein', 'warning'); return; }
      await busy(btn, () => createTasks(f)).then(n => { closeModal(); toast(`${n} task assign ho gaye ✔`, 'success'); }).catch(() => {});
    }
  };
}

async function createTasks(f) {
  const now = Date.now();
  const today = todayStr();
  const counter = doc(db, 'counters', 'tasks');
  const created = await runTransaction(db, async tx => {
    const c = await tx.get(counter);
    let n = c.exists() ? c.data().n || 0 : 0;
    const out = [];
    for (const uid of f.assignees) {
      const u = S.users.get(uid);
      n++;
      const ref = doc(collection(db, 'tasks'));
      const data = {
        taskNo: `T-${String(n).padStart(4, '0')}`, title: f.title, description: f.description || '', priority: f.priority || 'normal',
        assignerUid: S.uid, assignerName: S.me.name, assigneeUid: uid, assigneeName: u?.name || '', assigneeDept: u?.department || '',
        status: 'pending', createdAt: serverTimestamp(), createdDate: today, initialDue: f.due, currentDue: f.due,
        updatesCount: 0, lastRemarks: '', lastUpdateAt: null, lastUpdateBy: '', completedDate: null, daysTaken: null,
        history: [{ type: 'created', by: S.uid, byName: S.me.name, at: now, dueDate: f.due, remarks: f.description || '' }],
      };
      tx.set(ref, data);
      out.push({ id: ref.id, ...data });
    }
    tx.set(counter, { n }, { merge: true });
    return out;
  });
  await Promise.all(created.map(t => notify(t.assigneeUid, t, 'assigned', `Aap ko naya task mila: "${t.title}" (due ${fmtDate(t.initialDue)})`)));
  return created.length;
}

async function saveEdit(t, f) {
  const changes = [];
  const upd = {};
  if (f.title !== t.title) { upd.title = f.title; changes.push('title'); }
  if ((f.description || '') !== (t.description || '')) { upd.description = f.description; changes.push('tafseel'); }
  if (f.priority !== (t.priority || 'normal')) { upd.priority = f.priority; changes.push(`priority: ${PRIORITY[f.priority][0]}`); }
  const curDue = t.currentDue || t.initialDue;
  if (f.due !== curDue) { upd.currentDue = f.due; changes.push(`due date: ${fmtDate(f.due)}`); }
  let newAssignee = null;
  if (f.assignee && f.assignee !== t.assigneeUid) {
    const u = S.users.get(f.assignee);
    newAssignee = u;
    Object.assign(upd, { assigneeUid: u.id, assigneeName: u.name, assigneeDept: u.department || '' });
    changes.push(`assignee: ${t.assigneeName} → ${u.name}`);
  }
  if (!changes.length) return;
  upd.history = arrayUnion({ type: 'edit', by: S.uid, byName: S.me.name, at: Date.now(), dueDate: f.due, prevDue: curDue, remarks: 'Task edit: ' + changes.join(', ') });
  await updateDoc(doc(db, 'tasks', t.id), upd);
  const nt = { ...t, ...upd };
  if (newAssignee) {
    await notify(newAssignee.id, nt, 'assigned', `Aap ko task diya gaya: "${nt.title}" (due ${fmtDate(f.due)})`);
    await notify(t.assigneeUid, nt, 'edit', `Task "${t.title}" ab ${newAssignee.name} ko de diya gaya`);
  } else await notify(t.assigneeUid, nt, 'edit', `Task mein tabdeeli: ${changes.join(', ')}`);
}

// ---------------------------------------------------------------- task detail
let taskUnsub = null;
let curTask = null;
$('#modal').addEventListener('hidden.bs.modal', () => { taskUnsub?.(); taskUnsub = null; curTask = null; });
const rerenderTask = () => { if (curTask && taskUnsub) renderTaskDetail(curTask); };

function openTask(id) {
  taskUnsub?.();
  openModal('Task', '<div class="text-center p-4"><div class="spinner-border text-primary"></div></div>');
  let first = true;
  taskUnsub = onSnapshot(doc(db, 'tasks', id), snap => {
    if (!snap.exists()) { $('#modalBody').innerHTML = '<div class="alert alert-warning">Yeh task delete ho chuka hai.</div>'; return; }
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
  return { created: 'Task assign kiya', update: 'Update', done: 'Task DONE kiya', reopen: 'Task dobara khola', comment: 'Remark', edit: 'Edit', transfer: 'Transfer' }[h.type] || h.type;
}

function renderTaskDetail(t) {
  const m = taskMetrics(t);
  const done = t.status === 'done';
  const isAssignee = t.assigneeUid === S.uid;
  const isAssigner = t.assignerUid === S.uid || S.me.role === 'superadmin';
  const [pl, pc] = PRIORITY[t.priority] || PRIORITY.normal;
  const due = t.currentDue || t.initialDue;
  $('#modalTitle').innerHTML = `<span class="text-muted small">${esc(t.taskNo)}</span> ${esc(t.title)}`;
  const hist = [...t.history].sort((a, b) => (b.at || 0) - (a.at || 0));
  $('#modalBody').innerHTML = `
    <div id="liveNote" class="alert alert-info py-1 small d-none">Is task par nayi update aayi hai — save ke baad nazar aayegi.</div>
    ${t.description ? `<p style="white-space:pre-wrap">${esc(t.description)}</p>` : ''}
    <div class="info-grid">
      <div><small>Status</small><span class="${done ? 'text-success' : m.isOverdue ? 'text-danger' : ''}">${done ? 'Completed' : m.isOverdue ? 'Overdue' : 'Pending'}</span></div>
      <div><small>Assigner</small><span>${esc(t.assignerName)}</span></div>
      <div><small>Assignee</small><span>${esc(t.assigneeName)}</span></div>
      <div><small>Priority</small><span class="chip ${pc}">${pl}</span></div>
      <div><small>Diya gaya</small><span>${fmtDate(t.createdDate)}</span></div>
      <div><small>Pehli due date</small><span>${fmtDate(t.initialDue)}</span></div>
      <div><small>Mojooda due date</small><span>${fmtDate(due)}</span></div>
      ${done ? `<div><small>Done ki tareekh</small><span>${fmtDate(t.completedDate)}</span></div>
        <div><small>Kitne din lage</small><span>${m.daysTaken} din</span></div>
        <div><small>On time?</small><span class="${m.onTimeFirst ? 'text-success' : 'text-danger'}">${m.onTimeFirst ? 'Haan' : m.lateDays + ' din late'}</span></div>`
      : `<div><small>Pending din</small><span>${m.pendingDays} din</span></div>
        <div><small>Overdue</small><span class="${m.isOverdue ? 'text-danger' : ''}">${m.overdueDays} din</span></div>`}
      <div><small>Updates / due date badli</small><span>${m.updates} / ${m.dueChanges}x</span></div>
    </div>

    ${!done && isAssignee ? `
    <div class="action-box">
      <div class="fw-semibold mb-2"><i class="bi bi-pencil-square"></i> Apni update dein</div>
      <form id="updForm">
        <div class="row g-2">
          <div class="col-sm-4"><label class="form-label">Nayi due date</label><input type="date" class="form-control" name="due" value="${due}" required></div>
          <div class="col-sm-8"><label class="form-label">Remarks *</label><textarea class="form-control" name="remarks" rows="2" required maxlength="2000" placeholder="Kaam kahan tak pohncha?"></textarea></div>
        </div>
        <div class="d-flex flex-wrap gap-2 mt-2">
          <button class="btn btn-primary flex-fill" type="submit"><i class="bi bi-save"></i> Update save karein</button>
          <button class="btn btn-success flex-fill" type="button" id="doneBtn"><i class="bi bi-check2-circle"></i> Task Done</button>
        </div>
      </form>
    </div>` : ''}

    ${isAssigner && !isAssignee && !done ? `
    <div class="action-box">
      <div class="fw-semibold mb-2"><i class="bi bi-chat-dots"></i> Assignee ko remark bhejein</div>
      <form id="cmtForm"><textarea class="form-control mb-2" name="remarks" rows="2" required maxlength="2000"></textarea>
        <div class="d-flex flex-wrap gap-2"><button class="btn btn-outline-primary flex-fill" type="submit">Remark bhejein</button>
        <button class="btn btn-outline-success flex-fill" type="button" id="doneBtn2"><i class="bi bi-check2-circle"></i> Main khud Done mark karun</button></div></form>
    </div>` : ''}

    ${isAssigner && done ? `
    <div class="action-box">
      <form id="reopenForm"><label class="form-label">Kaam theek nahi hua? Wajah likh kar dobara kholein</label>
        <textarea class="form-control mb-2" name="remarks" rows="2" required maxlength="2000"></textarea>
        <div class="row g-2 align-items-end"><div class="col-6"><label class="form-label">Nayi due date</label><input type="date" class="form-control" name="due" value="${addDays(todayStr(), 2)}" required></div>
        <div class="col-6"><button class="btn btn-warning w-100" type="submit"><i class="bi bi-arrow-counterclockwise"></i> Reopen</button></div></div></form>
    </div>` : ''}

    <div class="d-flex justify-content-between align-items-center mb-2">
      <h6 class="mb-0"><i class="bi bi-clock-history"></i> Pura record (${hist.length})</h6>
      ${isAssigner ? `<div class="btn-group btn-group-sm">
        <button class="btn btn-outline-secondary no-busy" id="editBtn"><i class="bi bi-pencil"></i> Edit</button>
        <button class="btn btn-outline-danger no-busy" id="delBtn"><i class="bi bi-trash"></i></button></div>` : ''}
    </div>
    <div class="timeline">
      ${hist.map(h => `<div class="tl-item ${h.type}">
        <div class="h"><b>${histLabel(h)}</b> · ${esc(h.byName)} · ${h.at ? new Date(h.at).toLocaleString() : ''}
          ${h.dueDate && (h.type !== 'update' || h.dueDate !== h.prevDue) && h.type !== 'comment' && h.type !== 'done'
            ? ` · <span class="chip ${h.prevDue && h.dueDate !== h.prevDue ? 'warn' : 'grey'}">Due: ${h.prevDue && h.dueDate !== h.prevDue ? fmtDate(h.prevDue) + ' → ' : ''}${fmtDate(h.dueDate)}</span>` : ''}</div>
        ${h.remarks ? `<div class="b">${esc(h.remarks)}</div>` : ''}
      </div>`).join('')}
    </div>`;

  $('#updForm')?.addEventListener('submit', async e => {
    e.preventDefault();
    const f = readForm(e.target);
    await busy(e.target.querySelector('button[type=submit]'), () => assigneeUpdate(t, f.due, f.remarks)).then(() => { e.target.reset(); setTimeout(rerenderTask, 1000); }).catch(() => {});
  });
  const doneHandler = async btn => {
    const remarks = ($('#updForm [name=remarks]') || $('#cmtForm [name=remarks]'))?.value.trim();
    if (!remarks) { toast('Done karne se pehle remarks likhein (kya kaam hua)', 'warning'); return; }
    if (!(await askConfirm(`Kya "<b>${esc(t.title)}</b>" mukammal ho gaya? Yeh Completed tab mein chala jayega.`, 'Haan, Done'))) return;
    await busy(btn, () => markDone(t, remarks), '✔ Done').catch(() => {});
  };
  $('#doneBtn')?.addEventListener('click', e => doneHandler(e.currentTarget));
  $('#doneBtn2')?.addEventListener('click', e => doneHandler(e.currentTarget));
  $('#cmtForm')?.addEventListener('submit', async e => {
    e.preventDefault();
    const f = readForm(e.target);
    await busy(e.target.querySelector('button[type=submit]'), () => addComment(t, f.remarks), '✔ Bhej diya').then(() => { e.target.reset(); setTimeout(rerenderTask, 1000); }).catch(() => {});
  });
  $('#reopenForm')?.addEventListener('submit', async e => {
    e.preventDefault();
    const f = readForm(e.target);
    await busy(e.target.querySelector('button[type=submit]'), () => reopenTask(t, f.remarks, f.due)).catch(() => {});
  });
  $('#editBtn')?.addEventListener('click', () => openTaskForm(t));
  $('#delBtn')?.addEventListener('click', async () => {
    if (!(await askConfirm(`Task "<b>${esc(t.title)}</b>" aur iska pura record hamesha ke liye delete ho jayega. Pakka?`, 'Delete'))) return;
    try { await deleteDoc(doc(db, 'tasks', t.id)); closeModal(); toast('Task delete ho gaya', 'secondary'); S.completed?.delete(t.id); }
    catch (e) { toast(esc(friendlyError(e)), 'danger'); }
  });
}

async function assigneeUpdate(t, newDue, remarks) {
  const prevDue = t.currentDue || t.initialDue;
  await updateDoc(doc(db, 'tasks', t.id), {
    currentDue: newDue,
    history: arrayUnion({ type: 'update', by: S.uid, byName: S.me.name, at: Date.now(), dueDate: newDue, prevDue, remarks }),
    updatesCount: increment(1), lastUpdateAt: serverTimestamp(), lastUpdateBy: S.me.name, lastRemarks: remarks,
  });
  const dueTxt = newDue !== prevDue ? `Due date ${fmtDate(prevDue)} → ${fmtDate(newDue)}. ` : '';
  await notify(t.assignerUid, t, 'update', `${dueTxt}Remarks: ${remarks}`);
}

async function markDone(t, remarks) {
  const today = todayStr();
  await updateDoc(doc(db, 'tasks', t.id), {
    status: 'done', completedDate: today, completedAt: serverTimestamp(), daysTaken: Math.max(0, daysBetween(t.createdDate, today)),
    history: arrayUnion({ type: 'done', by: S.uid, byName: S.me.name, at: Date.now(), remarks }),
    lastUpdateAt: serverTimestamp(), lastUpdateBy: S.me.name, lastRemarks: remarks,
  });
  S.completed = null; S.reportTasks = null;
  const to = t.assigneeUid === S.uid ? t.assignerUid : t.assigneeUid;
  await notify(to, t, 'done', `Task DONE: "${t.title}" — ${remarks}`);
  closeModal();
  toast('Task Completed tab mein chala gaya ✔', 'success');
}

async function addComment(t, remarks) {
  await updateDoc(doc(db, 'tasks', t.id), {
    history: arrayUnion({ type: 'comment', by: S.uid, byName: S.me.name, at: Date.now(), remarks }),
    lastUpdateAt: serverTimestamp(), lastUpdateBy: S.me.name, lastRemarks: remarks,
  });
  await notify(t.assigneeUid, t, 'comment', `Remark: ${remarks}`);
}

async function reopenTask(t, remarks, due) {
  await updateDoc(doc(db, 'tasks', t.id), {
    status: 'pending', completedDate: null, completedAt: null, daysTaken: null, currentDue: due,
    history: arrayUnion({ type: 'reopen', by: S.uid, byName: S.me.name, at: Date.now(), dueDate: due, prevDue: t.currentDue || t.initialDue, remarks }),
    lastUpdateAt: serverTimestamp(), lastUpdateBy: S.me.name, lastRemarks: remarks,
  });
  S.completed?.delete(t.id); S.reportTasks = null;
  await notify(t.assigneeUid, t, 'reopen', `Task dobara khola gaya (due ${fmtDate(due)}): ${remarks}`);
  closeModal();
  toast('Task dobara pending mein aa gaya', 'warning');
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
    <tbody>${rows.length ? rows.map(r => `<tr>${r.map(td).join('')}</tr>`).join('') : `<tr><td colspan="${headers.length}" class="text-center text-muted" data-label="">Koi data nahi</td></tr>`}</tbody>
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
  weekly: 'Weekly', monthly: 'Monthly', completed: 'Completed list', person: 'Aik shakhs',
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
        <button class="btn btn-outline-secondary btn-sm no-busy" id="rRefresh" title="Data dobara load karein"><i class="bi bi-arrow-clockwise"></i></button>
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

  const deptSel = depts.length ? `<select class="form-select" id="rDept"><option value="">Sab departments</option>${depts.map(d => `<option ${d === R.dept ? 'selected' : ''}>${esc(d)}</option>`).join('')}</select>` : '';
  const rangeF = `<input type="date" class="form-control" id="rFrom" value="${R.from}" title="Se"><input type="date" class="form-control" id="rTo" value="${R.to}" title="Tak">
    <select class="form-select" id="rQuick"><option value="">Jaldi chunein…</option><option value="tw">Is hafte</option><option value="lw">Pichla hafta</option>
    <option value="tm">Is mahine</option><option value="lm">Pichla mahina</option><option value="ty">Is saal</option><option value="all">Shuru se ab tak</option></select>`;
  const fx = {
    assignee: rangeF + deptSel, assigner: rangeF + deptSel, completed: rangeF + deptSel,
    pending: deptSel, overdue: deptSel,
    weekly: `<input type="date" class="form-control" id="rWeek" value="${R.week}" title="Hafte ka koi din">` + deptSel,
    monthly: `<input type="month" class="form-control" id="rMonth" value="${R.month}">` + deptSel,
    person: `<select class="form-select" id="rPerson"><option value="">Shakhs chunein…</option>${personOptions(R.person)}</select>` + rangeF,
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
  const headers = [label, 'Naye diye', 'Completed', 'Pending', 'Overdue', 'On time %', 'Avg din (done)', 'Due date badli', 'Updates', 'Sab se purana pending (din)', 'Completion %'];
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
const TASK_HEADERS = ['No', 'Task', 'Assigner', 'Assignee', 'Department', 'Diya', 'Pehli due', 'Mojooda due', 'Done', 'Din (pending/laga)', 'Overdue/late din', 'Due badli', 'Updates', 'Akhri remarks'];
const TASK_NUMS = [9, 10, 11, 12];

function periodBlock(tasks, from, to, label, trendPeriods, trendLabel) {
  const a = groupReport(tasks, 'assignee', from, to);
  const tr = trend(tasks, trendPeriods);
  const tot = a.total;
  const trendTbl = `<h6 class="mt-3">${trendLabel}</h6>` + table(['Muddat', 'Naye diye', 'Completed', 'Akhir mein pending', 'Avg din', 'On time %'],
    tr.map(p => [p.label, p.created, p.completed, p.pendingEnd, (p.completed ? p.avgDays : '-'), p.completed ? p.onTimePct + '%' : '-']), { nums: [1, 2, 3, 4, 5], name: 'trend' });
  const mainTbl = groupTable(a, 'Assignee', label.replace(/\s+/g, '-'));
  // main table last so CSV exports it
  return statTiles([[tot.assigned, 'Naye diye'], [tot.completed, 'Completed', 'ok'], [tot.pending, 'Akhir mein pending'], [tot.overdue, 'Overdue', 'bad'],
    [tot.completed ? tot.onTimePct + '%' : '-', 'On time'], [tot.completed ? tot.avgDaysTaken : '-', 'Avg din']])
    + trendTbl.replace(/^/, '') + `<h6 class="mt-3">${label} — assignee-wise</h6>` + mainTbl;
}

function drawReport() {
  const R = S.report;
  const tasks = reportScope();
  const today = todayStr();
  const body = $('#rBody');
  let html = '';
  let title = REPORT_TABS[R.tab];
  const rangeTxt = `${R.from ? fmtDate(R.from) : 'Shuru'} se ${R.to ? fmtDate(R.to) : 'ab tak'}`;
  if (R.tab === 'assignee' || R.tab === 'assigner') {
    const rep = groupReport(tasks, R.tab, R.from, R.to);
    const t = rep.total;
    title += ` report · ${rangeTxt}`;
    html = statTiles([[t.assigned, 'Naye diye'], [t.completed, 'Completed', 'ok'], [t.pending, 'Pending (muddat ke akhir mein)'], [t.overdue, 'Overdue', 'bad'],
      [t.completed ? t.onTimePct + '%' : '-', 'On time'], [t.completed ? t.avgDaysTaken : '-', 'Avg din']])
      + groupTable(rep, R.tab === 'assignee' ? 'Assignee' : 'Assigner', `${R.tab}-wise`)
      + '<div class="small text-muted">Naye diye = is muddat mein diye gaye · Completed = is muddat mein done · Pending/Overdue = muddat ke akhri din ki halat · On time = pehli due date tak done.</div>';
  } else if (R.tab === 'pending' || R.tab === 'overdue') {
    let list = tasks.filter(t => t.status !== 'done');
    if (R.tab === 'overdue') list = list.filter(t => (t.currentDue || t.initialDue) < today);
    list.sort((a, b) => a.createdDate.localeCompare(b.createdDate));
    const age = pendingAgeing(list);
    title += ` tasks · ${fmtDate(today)}`;
    html = statTiles([[list.length, R.tab === 'overdue' ? 'Overdue' : 'Pending', R.tab === 'overdue' ? 'bad' : ''], ...AGE_BUCKETS.map(b => [age[b], b + ' purane', b.startsWith('30') ? 'bad' : ''])])
      + table(TASK_HEADERS, taskRows(list), { nums: TASK_NUMS, name: R.tab });
  } else if (R.tab === 'completed') {
    const list = tasks.filter(t => t.status === 'done' && (!R.from || t.completedDate >= R.from) && (!R.to || t.completedDate <= R.to))
      .sort((a, b) => b.completedDate.localeCompare(a.completedDate));
    title += ` · ${rangeTxt}`;
    html = table(TASK_HEADERS, taskRows(list), { nums: TASK_NUMS, name: 'completed' });
  } else if (R.tab === 'weekly') {
    const from = weekStart(R.week), to = weekEnd(R.week);
    title = `Weekly report · ${fmtDate(from)} – ${fmtDate(to)}`;
    html = periodBlock(tasks, from, to, 'Is hafte', lastWeeks(8, R.week), 'Pichle 8 hafte');
  } else if (R.tab === 'monthly') {
    const from = R.month + '-01', to = monthEnd(from);
    title = `Monthly report · ${R.month}`;
    html = periodBlock(tasks, from, to, 'Is mahine', lastMonths(12, from), 'Pichle 12 mahine');
  } else if (R.tab === 'person') {
    if (!R.person) { html = '<div class="empty"><i class="bi bi-person"></i>Upar se shakhs chunein</div>'; lastTable = null; }
    else {
      const u = S.users.get(R.person);
      const mine = S.reportTasks.filter(t => t.assigneeUid === R.person);
      const rep = groupReport(mine, 'assignee', R.from, R.to).total;
      const list = mine.filter(t => (t.status !== 'done') || ((!R.from || t.completedDate >= R.from) && (!R.to || t.completedDate <= R.to)))
        .sort((a, b) => (a.status === 'done') - (b.status === 'done') || a.createdDate.localeCompare(b.createdDate));
      title = `${u?.name || ''} · ${rangeTxt}`;
      html = statTiles([[rep.assigned, 'Naye mile'], [rep.completed, 'Completed', 'ok'], [rep.pending, 'Pending'], [rep.overdue, 'Overdue', 'bad'],
        [rep.completed ? rep.onTimePct + '%' : '-', 'On time'], [rep.completed ? rep.avgDaysTaken : '-', 'Avg din'], [rep.dueChanges, 'Due date badli']])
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
      <td data-label="Access">${Object.keys(PERM_LABELS).filter(k => p[k]).map(k => `<span class="chip">${{ assign: 'Assign', reports: 'Reports', viewAll: 'Sab dekhe' }[k]}</span>`).join(' ') || '<span class="chip grey">Sirf apne tasks</span>'}</td>
      <td data-label="Pending" class="num">${pendingOf(u.id)}</td>
      <td data-label="Status">${u.active === false ? '<span class="chip bad">Band</span>' : '<span class="chip ok">Active</span>'}</td>
      <td data-label=""><div class="btn-group btn-group-sm">
        <button class="btn btn-outline-primary no-busy" data-edit="${u.id}"><i class="bi bi-pencil"></i> Edit</button>
        <button class="btn btn-outline-secondary no-busy" data-transfer="${u.id}" title="Pending tasks kisi aur ko dein"><i class="bi bi-arrow-left-right"></i></button>
      </div></td></tr>`;
  }).join('');
  c.innerHTML = `
    <div class="page-head"><h4>Users & Access</h4><button class="btn btn-primary no-busy" id="addUserBtn"><i class="bi bi-person-plus"></i> Naya User</button></div>
    <div class="alert alert-light border small">
      <b>Roles:</b> <b>Super Admin</b> = sab kuch (users, access, sab tasks, reports). <b>Admin (Assigner)</b> = task de sakta hai, apne diye hue tasks aur reports dekhta hai.
      <b>Assignee</b> = sirf apne mile hue tasks par update/done. Har user ki access neeche Edit se kam/zyada ki ja sakti hai.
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
  openModal(edit ? `Edit: ${esc(u.name)}` : '<i class="bi bi-person-plus"></i> Naya User', `
    <form id="userForm">
      <div class="row g-2 mb-2">
        <div class="col-sm-6"><label class="form-label">Pura naam *</label><input class="form-control" name="name" required value="${esc(u?.name)}"></div>
        <div class="col-sm-6"><label class="form-label">Username *</label><input class="form-control" name="username" required autocapitalize="none" pattern="[A-Za-z0-9._\\- ]+" value="${esc(u?.username)}" ${edit ? 'disabled' : ''}>
          ${edit ? '' : '<div class="form-text">Login ke liye. Sirf English huroof/numbers.</div>'}</div>
        ${edit ? '' : '<div class="col-sm-6"><label class="form-label">Password * (kam az kam 6)</label><input class="form-control" name="password" required minlength="6"></div>'}
        <div class="col-sm-6"><label class="form-label">Department</label><input class="form-control" name="department" list="deptList" value="${esc(u?.department)}">
          <datalist id="deptList">${[...new Set([...S.users.values()].map(x => x.department).filter(Boolean))].map(d => `<option value="${esc(d)}">`).join('')}</datalist></div>
        <div class="col-sm-6"><label class="form-label">Designation / Ohda</label><input class="form-control" name="designation" value="${esc(u?.designation)}"></div>
        <div class="col-sm-6"><label class="form-label">Role *</label><select class="form-select" name="role" id="roleSel" ${isSelf ? 'disabled' : ''}>
          ${Object.entries(ROLES).map(([k, r]) => `<option value="${k}" ${k === role ? 'selected' : ''}>${r.label}</option>`).join('')}</select></div>
      </div>
      <label class="form-label">Access</label>
      <div class="border rounded p-2 mb-2" id="permBox">${permBoxes(role, u?.perms)}</div>
      ${edit && !isSelf ? `<div class="form-check form-switch mb-3"><input class="form-check-input" type="checkbox" name="active" id="activeSw" ${u.active !== false ? 'checked' : ''}>
        <label class="form-check-label" for="activeSw">Account active hai (band karne se yeh login nahi kar sakega)</label></div>` : ''}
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
      toast(edit ? 'User update ho gaya' : `User bana diya. Username: <b>${esc(f.username)}</b>`, 'success', 8000);
    } catch {}
  };
}

async function createUser(f, data) {
  const email = emailFor(f.username);
  if ([...S.users.values()].some(x => x.email === email)) throw Object.assign(new Error('Yeh username pehle se mojood hai.'), { code: 'email-already-in-use' });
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
      catch { throw Object.assign(new Error('Yeh username pehle se bana hua hai. Wohi password likhein jo pehle diya tha, ya naya username rakhein.'), { code: 'x' }); }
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
    <p>${esc(u.name)} ke paas <b>${pend.length}</b> pending tasks hain. Yeh sab kis ko dene hain? (Record mein transfer likha jayega.)</p>
    <form id="trForm"><select class="form-select mb-3" name="to" required><option value="">Chunein…</option>${personOptions('', { onlyActive: true })}</select>
    <button class="btn btn-primary w-100" type="submit" ${pend.length ? '' : 'disabled'}>Transfer karein</button></form>`, 'modal-md');
  $('#trForm').onsubmit = async e => {
    e.preventDefault();
    const to = S.users.get(readForm(e.target).to);
    if (!to || to.id === u.id) return toast('Kisi aur user ko chunein', 'warning');
    await busy(e.target.querySelector('button'), async () => {
      for (let i = 0; i < pend.length; i += 400) {
        const b = writeBatch(db);
        pend.slice(i, i + 400).forEach(t => b.update(doc(db, 'tasks', t.id), {
          assigneeUid: to.id, assigneeName: to.name, assigneeDept: to.department || '',
          history: arrayUnion({ type: 'transfer', by: S.uid, byName: S.me.name, at: Date.now(), remarks: `${u.name} se ${to.name} ko transfer` }),
        }));
        await b.commit();
      }
      await notify(to.id, { id: pend[0].id, taskNo: '', title: `${pend.length} tasks` }, 'assigned', `${u.name} ke ${pend.length} pending tasks aap ko de diye gaye`);
    }).then(() => { closeModal(); toast('Transfer ho gaya', 'success'); }).catch(() => {});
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
        <h6><i class="bi bi-key"></i> Password tabdeel karein</h6>
        <form id="pwForm">
          <input class="form-control mb-2" type="password" name="cur" placeholder="Mojooda password" required autocomplete="current-password">
          <input class="form-control mb-2" type="password" name="np" placeholder="Naya password (kam az kam 6)" minlength="6" required autocomplete="new-password">
          <button class="btn btn-primary w-100" type="submit">Password badlein</button>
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
    }, '✔ Badal gaya').then(() => e.target.reset()).catch(() => {});
  };
}
