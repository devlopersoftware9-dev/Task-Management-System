# Task Management System

Multi-user task assign + follow-up system. Free chalta hai: **GitHub Pages** (website) + **Firebase Spark** (login + database). Mobile aur desktop dono par.

## Kya kya hai

| Feature | Tafseel |
|---|---|
| Roles | **Super Admin** (users banata hai, access deta hai, sab dekhta hai) · **Admin / Assigner** (task deta hai, apne diye hue tasks + reports) · **Assignee** (sirf apne tasks) |
| Access | Har user ke liye alag: "Task assign kar sakta hai", "Reports dekh sakta hai", "Sab users ke tasks dekh sakta hai" |
| Task dena | Title, tafseel, due date, priority. Aik se zyada log select karein to har aik ko alag task (T-0001, T-0002…) |
| Inbox | Assignee ko naya task + notification (bell, toast, phone/PC alert) |
| Update | Assignee bar bar **nayi due date + remarks** save karta hai. Har update record (history) mein mehfooz rehti hai, assigner ko notification jati hai |
| Done | Remarks ke sath Done → task **Completed** tab mein. Main window par sirf pending |
| Hisaab | Pending din, overdue din, kitne din mein done hua, due date kitni dafa badli, on time ya late |
| Assigner | Remark bhej sakta hai, edit, assignee badal sakta hai, delete, done task ko **Reopen** |
| Reports | Assignee-wise, Assigner-wise, Pending (ageing 0-3/4-7/8-15/16-30/30+ din), Overdue, Weekly (+ pichle 8 hafte), Monthly (+ pichle 12 mahine), Completed list, Aik shakhs ki report. Department filter, Excel (CSV) aur Print/PDF |
| Users | Naya user, role/access badalna, account band karna, kisi ke sab pending tasks dusre ko transfer |

## Pehli dafa setup (aik dafa, ~15 minute)

### 1. Firebase project (free)
1. <https://console.firebase.google.com> par jayein → **Add project** → naam (misal `task-management`) → Google Analytics **off** → Create.
2. Left menu **Build → Authentication → Get started → Email/Password → Enable → Save**.
3. **Build → Firestore Database → Create database** → location **asia-south1 (Mumbai)** → **Start in production mode** → Create.
4. Firestore mein **Rules** tab → sab text mita kar is repo ki [`firestore.rules`](firestore.rules) file ka pura text paste karein → **Publish**.
5. ⚙️ **Project settings → General → Your apps → Web (`</>`)** → naam likhein → Register. Jo `firebaseConfig` nazar aaye usay copy karein.

### 2. Config paste karein
[`docs/js/firebase-config.js`](docs/js/firebase-config.js) kholein (GitHub par ✏️ Edit) aur `PASTE_…` wali values ki jagah apni config ki values daal kar **Commit** karein.
(Yeh web config secret nahi hoti; hifazat rules se hoti hai.)

### 3. Website on karein (GitHub Pages)
Repo → **Settings → Pages** → Source: **Deploy from a branch** → Branch **main**, folder **/docs** → Save.
2-3 minute baad link milega: `https://devlopersoftware9-dev.github.io/Task-Management-System/`

Firebase → Authentication → **Settings → Authorized domains → Add domain** → `devlopersoftware9-dev.github.io`.

### 4. Pehla Super Admin
Link kholein. Pehli dafa **"Super Admin banayein"** wala form aata hai: naam, username, password likhein. Yeh form sirf aik dafa aata hai, phir hamesha login screen.

### 5. Users banayein
Super Admin → **Users & Access → Naya User**: naam, username, password, department, role, access. Username/password user ko de dein.

## Rozana kaam

- **Assigner**: *Maine Diye Tasks → Naya Task*. Card par click → pura record, remark bhejein, edit, done/reopen.
- **Assignee**: *Mera Inbox* → task kholein → **nayi due date + remarks → Update save karein**. Kaam khatam → remarks likh kar **Task Done**.
- **Notifications**: 🔔 par click. "Phone/PC alert on karein" dabayein taake app khula/background mein ho to alert aaye.
- **Mobile par app ki tarah**: Chrome menu → *Add to Home screen*.

## Zaroori baatein
- Password bhool jaye: user khud *Profile* se password badal sakta hai. Agar bilkul bhool gaya to Super Admin naya username bana kar purane user ke pending tasks **Transfer** kar de aur purana account band kar de (ya Firebase Console → Authentication se password reset).
- Free limit (Spark): rozana 50,000 reads / 20,000 writes, 1 GB data — 50-100 users ke liye kaafi.
- Phone par alert tab aata hai jab app browser/home-screen mein khula ho ya background mein ho. Bilkul band app par push ke liye paid (Blaze) server chahiye, is liye shamil nahi.
- Naya version deploy karne ke baad `?v=` number `index.html`/`app.js` mein barhayein taake purani file cache se na aaye.

## Developer notes
- Static SPA: `docs/index.html`, `docs/js/app.js` (UI + Firebase), `docs/js/logic.js` (pure hisaab, Node se test), `docs/css/style.css`, `docs/sw.js` (sirf notifications).
- Firestore: `users`, `tasks` (history array andar), `notifications` (parhne par delete), `counters/tasks`, `settings/setup`.
- Local test: Firebase emulator (`auth`, `firestore`) chala kar `http://localhost:PORT/?emulator=1` kholein.
