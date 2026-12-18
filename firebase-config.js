// ─────────────────────────────────────────────────────────────
// 1) Colle ici la configuration "Web app" de ton projet Firebase
//    (Console Firebase > Paramètres du projet > Vos applications).
//    Tant que apiKey vaut "REMPLACE_MOI", le site tourne en MODE DÉMO.
//    Ces clés ne sont pas secrètes : la sécurité vient de firestore.rules.
// ─────────────────────────────────────────────────────────────
export const FIREBASE_CONFIG = {
  apiKey: "AIzaSyAJXUJMc99-LilLHHRL0-jlHoBM_oO8kE8",
  authDomain: "tournois-entre-amis-cab4e.firebaseapp.com",
  projectId: "tournois-entre-amis-cab4e",
  storageBucket: "tournois-entre-amis-cab4e.firebasestorage.app",
  messagingSenderId: "889719530343",
  appId: "1:889719530343:web:ca27aa7902a3ff017ec5c2"
};

// ─────────────────────────────────────────────────────────────
// 2) Email(s) des organisateurs : ils voient l'onglet Admin
//    (créer les jeux, écrire les règles, corriger n'importe quel score).
//    Mets les MÊMES emails dans firestore.rules.
// ─────────────────────────────────────────────────────────────
export const ADMIN_EMAILS = [
  "kevinfava94.kf@gmail.com"
];
