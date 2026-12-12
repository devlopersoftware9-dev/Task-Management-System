// ⚠️ Firebase Console > Project settings > General > "Your apps" (Web) se config copy kar ke yahan paste karein.
// Yeh web config secret nahi hota; asal hifazat firestore.rules se hoti hai.
export const firebaseConfig = {
  apiKey: "PASTE_API_KEY",
  authDomain: "PASTE_PROJECT_ID.firebaseapp.com",
  projectId: "PASTE_PROJECT_ID",
  storageBucket: "PASTE_PROJECT_ID.appspot.com",
  messagingSenderId: "PASTE_SENDER_ID",
  appId: "PASTE_APP_ID"
};

// Usernames is domain ke fake emails ban jate hain: ali -> ali@tms-users.app
export const EMAIL_DOMAIN = "tms-users.app";

export const APP_TITLE = "Task Management System";
