// ⚠️ Firebase Console > Project settings > General > "Your apps" (Web) se config copy kar ke yahan paste karein.
// Yeh web config secret nahi hota; asal hifazat firestore.rules se hoti hai.
export const firebaseConfig = {
  apiKey: "AIzaSyAB7VOu7FRUVPKl4YVt0kRgFNbNnz41HPY",
  authDomain: "task-management-system-bfe25.firebaseapp.com",
  projectId: "task-management-system-bfe25",
  storageBucket: "task-management-system-bfe25.firebasestorage.app",
  messagingSenderId: "57690574926",
  appId: "1:57690574926:web:f196147a197f9ac076b31f"
};

// Usernames is domain ke fake emails ban jate hain: ali -> ali@tms-users.app
export const EMAIL_DOMAIN = "tms-users.app";

export const APP_TITLE = "Task Management System";
