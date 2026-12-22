import { FIREBASE_CONFIG, ADMIN_EMAILS } from './firebase-config.js';

const DEFAULT_CONFIG = { name: 'Tournoi entre amis', points: [10, 8, 6, 5, 4, 3, 2, 1] };
const FIREBASE_VERSION = '10.12.2';
// ?demo dans l'adresse force le mode démo (données fictives locales), pratique pour tester sans toucher à la vraie base
const forceDemo = new URLSearchParams(location.search).has('demo');
const isConfigured = !forceDemo && !!FIREBASE_CONFIG?.apiKey && !FIREBASE_CONFIG.apiKey.startsWith('REMPLACE');

const state = {
  backend: null,
  loaded: false,
  data: { config: null, games: [], players: {}, scores: [] },
  user: null,
  view: 'general',
  gameId: null,
};

/* ───────────────────────── Utilitaires ───────────────────────── */

const $ = (sel, root = document) => root.querySelector(sel);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const lc = s => String(s || '').trim().toLowerCase();
const fmt = n => Number(n).toLocaleString('fr-FR', { maximumFractionDigits: 3 });
const ordinal = n => (n === 1 ? '1er' : `${n}e`);
const medal = r => ({ 1: '🥇', 2: '🥈', 3: '🥉' }[r] || r);
const rankCls = r => (r >= 1 && r <= 3 ? `r${r}` : '');
const initials = name => String(name || '?').trim().split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase();
// Photo de profil : petite image stockée dans le profil (data URL), vérifiée avant affichage
const safePhoto = url => (typeof url === 'string' && /^data:image\/(jpeg|webp|png);base64,[A-Za-z0-9+/=]+$/.test(url) ? url : '');
function avatarHtml(uid, name, cls = '') {
  const photo = safePhoto(state.data.players[uid]?.photo);
  return `<span class="avatar ${cls}${photo ? ' has-photo' : ''}">${photo ? `<img src="${photo}" alt="" loading="lazy">` : esc(initials(name))}</span>`;
}
// Bouton « appareil photo » qui ouvre le sélecteur d'image pour un joueur
const photoPicker = (uid, label, cls = 'btn btn-ghost btn-sm') =>
  `<label class="${cls}" role="button" tabindex="0">${label}<input type="file" accept="image/*" data-photo-input data-uid="${esc(uid)}" hidden></label>`;
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const config = () => ({ ...DEFAULT_CONFIG, ...(state.data.config || {}) });
const sortedGames = () => [...state.data.games].sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.name.localeCompare(b.name));
const playerList = () => Object.values(state.data.players).sort((a, b) => a.name.localeCompare(b.name));
const me = () => (state.user ? state.data.players[state.user.uid] : null);
const isAdmin = () => !!state.user?.isAdmin;
/* ───────────────────────── Formats de jeu ─────────────────────────
   Le format décide de ce que chacun saisit, du calcul du score et des règles affichées. */
const FORMATS = {
  solo: { label: 'Chacun pour soi', icon: '🎯', hint: 'Chacun entre son score (points, kills, niveau…).' },
  chrono: { label: 'Contre-la-montre', icon: '⏱️', hint: 'Chacun entre son meilleur temps, le plus rapide gagne.' },
  br: { label: 'Battle royale', icon: '🪂', hint: 'Points de placement + points par élimination, sur une ou plusieurs parties.' },
  duel: { label: '1 contre 1', icon: '⚔️', hint: 'Chacun entre son bilan : victoires, nuls, défaites.' },
  team: { label: 'En équipes', icon: '👥', hint: 'Les équipes s’affrontent, tous les membres partagent le résultat.' },
};
const DEFAULT_BR_POINTS = [12, 9, 7, 5, 4, 3, 2, 1];
const MAX_TEAMS = 8;
const num = (v, d) => (v !== '' && v != null && Number.isFinite(Number(v)) ? Number(v) : d);

function gameMode(g) {
  if (FORMATS[g?.mode]) return g.mode;
  const f = lc(g?.format);
  if (/montre|chrono|temps/.test(f)) return 'chrono';
  if (/battle/.test(f)) return 'br';
  if (/\b1 ?(contre|v|vs) ?1\b|duel/.test(f)) return 'duel';
  if (/équipe|equipe|team|\d ?(v|vs|contre) ?\d/.test(f)) return 'team';
  return 'solo';
}
const isLow = g => { const m = gameMode(g); return m === 'chrono' || (m === 'solo' && g.scoring === 'low'); };
const unitOf = g => ({ chrono: 's', br: 'pts', duel: 'pts', team: 'pts' }[gameMode(g)] ?? (g.unit || ''));
const formatLabel = g => (gameMode(g) === 'team' && g.teamSize ? `${FORMATS.team.label} · ${g.teamSize}v${g.teamSize}` : FORMATS[gameMode(g)].label);
const brPoints = g => (Array.isArray(g.placePts) && g.placePts.length ? g.placePts.map(Number) : DEFAULT_BR_POINTS);
const brRounds = g => Math.min(6, Math.max(1, Math.round(num(g.rounds, 1))));
const wdlPts = g => ({ w: num(g.winPts, 3), d: num(g.drawPts, 1), l: num(g.lossPts, 0) });
const teamsOf = g => Object.entries(g.teams || {})
  .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))
  .map(([id, t]) => ({ id, key: `team-${id}`, name: t.name || 'Équipe', members: (t.members || []).filter(u => state.data.players[u]) }));
const teamOfPlayer = (g, uid) => teamsOf(g).find(t => t.members.includes(uid));
const scoringLabel = g => ({
  chrono: 'Le meilleur temps gagne', br: 'Le plus de points gagne', duel: 'Le plus de points gagne', team: 'L’équipe avec le plus de points gagne',
}[gameMode(g)] || (g.scoring === 'low' ? 'Le plus petit score gagne' : 'Le plus grand score gagne'));
const gameMeta = g => [g.platform && `🎮 ${esc(g.platform)}`, `${FORMATS[gameMode(g)].icon} ${esc(formatLabel(g))}`].filter(Boolean);

// Temps : 83.456 → « 1:23,456 » ; 48.2 → « 48,2 s »
function fmtTime(sec, withUnit = true) {
  const n = Number(sec);
  if (!Number.isFinite(n)) return '–';
  const s2 = v => v.toLocaleString('fr-FR', { minimumIntegerDigits: 2, maximumFractionDigits: 3 });
  if (n >= 3600) return `${Math.floor(n / 3600)}:${s2(Math.floor((n % 3600) / 60))}:${s2(n % 60)}`;
  if (n >= 60) return `${Math.floor(n / 60)}:${s2(n % 60)}`;
  return `${fmt(n)}${withUnit ? ' s' : ''}`;
}
function parseTime(raw) {
  const txt = String(raw ?? '').replace(/\s/g, '').replace(/,/g, '.');
  const parts = txt.split(':');
  if (!txt || parts.length > 3 || parts.some(x => x === '' || !Number.isFinite(Number(x)) || Number(x) < 0)) {
    throw new Error('Entre un temps valide, ex. 1:23,456 ou 48,2');
  }
  return parts.reduce((acc, x) => acc * 60 + Number(x), 0);
}

// Détail d'un résultat, nettoyé : une donnée mal formée est ignorée au lieu de bloquer la page
const count = v => (Number.isInteger(v) && v >= 0 ? v : 0);
function cleanDetail(g, s) {
  const d = s?.detail;
  const m = gameMode(g);
  if (!d || typeof d !== 'object') return {};
  if (m === 'br' && Array.isArray(d.games)) {
    const games = d.games.filter(x => Number.isInteger(x?.place) && x.place >= 1).slice(0, brRounds(g))
      .map(x => ({ place: x.place, kills: count(x.kills) }));
    return games.length ? { games } : {};
  }
  if ((m === 'duel' || m === 'team') && ('w' in d || 'd' in d || 'l' in d)) return { w: count(d.w), d: count(d.d), l: count(d.l) };
  return {};
}
// Résultat prêt à classer : le score est recalculé depuis le détail, pour suivre le barème actuel du jeu
function resolveScore(g, s) {
  const detail = cleanDetail(g, s);
  return { ...s, detail, score: Object.keys(detail).length ? scoreFromDetail(g, detail) : s.score };
}

// Score (en texte) et détail d'un résultat, selon le format
function scoreText(g, s) {
  const m = gameMode(g);
  if (m === 'chrono') return fmtTime(s.score);
  if (m === 'solo') return `${fmt(s.score)}${g.unit ? ` ${g.unit}` : ''}`;
  return `${fmt(s.score)} pts`;
}
function scoreDetail(g, s) {
  const d = s.detail || {};
  const m = gameMode(g);
  if (m === 'br' && Array.isArray(d.games)) {
    const kills = d.games.reduce((a, x) => a + (Number(x.kills) || 0), 0);
    return `${d.games.map(x => ordinal(x.place)).join(' · ')} · ${kills} élim.`;
  }
  if ((m === 'duel' || m === 'team') && ('w' in d || 'd' in d || 'l' in d)) return `${d.w || 0} V · ${d.d || 0} N · ${d.l || 0} D`;
  return '';
}
function scoreFromDetail(g, d) {
  const m = gameMode(g);
  if (m === 'br') {
    const pts = brPoints(g);
    const kp = num(g.killPts, 1);
    return d.games.reduce((a, x) => a + (pts[x.place - 1] || 0) + x.kills * kp, 0);
  }
  const p = wdlPts(g);
  return d.w * p.w + d.d * p.d + d.l * p.l;
}

/* Règles : mise en forme/* Règles : mise en forme légère pour les jeux vidéo.
   "## Titre" → section avec icône, "- élément" → liste, "Clé : valeur" en liste → clé en gras,
   "**texte**" → gras, "Score à entrer : …" → encadré. */
const RULE_ICONS = [
  [/format|mode|type/i, '🕹️'], [/param|réglage|config|option/i, '⚙️'], [/perso|véhicule|arme|deck|équipe/i, '🧑‍🚀'],
  [/déroul|partie|match|manche|round|course/i, '▶️'], [/interdit|triche|glitch|pénal|sanction/i, '🚫'],
  [/égalit|départag|tie/i, '⚖️'], [/score|résultat|preuve|capture/i, '🏁'], [/matériel|manette|plateforme|console|setup/i, '🎮'],
  [/astuce|conseil|info/i, '💡'],
];
const RULES_TEMPLATES = {
  solo: `## Format
- Mode : chacun pour soi, tout le monde joue la même épreuve
- Essais : 2, on garde le meilleur

## Paramètres de la partie
- Difficulté : normale
- Personnage : libre

## Interdits
- Pas de pause pendant une partie
- Pas de glitch ni de triche

## Égalité
- Un essai supplémentaire entre les ex aequo

Score à entrer : ton meilleur score (capture d'écran conseillée).`,
  chrono: `## Format
- Contre-la-montre sur la piste / le niveau du jour
- 10 minutes d'essais libres, seul le meilleur temps compte

## Paramètres de la partie
- Fantômes : activés
- Véhicule / personnage : libre

## Interdits
- Pas de raccourci hors-piste ni de glitch

## Égalité
- Un tour supplémentaire entre les ex aequo

Score à entrer : ton meilleur temps (ex. 1:23,456).`,
  br: `## Format
- Battle royale, tout le monde dans le même lobby
- Plusieurs parties, les points s'additionnent

## Paramètres de la partie
- Mode : solo
- Carte : au choix de l'organisateur

## Déroulement
- Chacun note sa place et ses éliminations à la fin de chaque partie
- Capture d'écran de fin de partie obligatoire

## Interdits
- Pas d'alliance entre joueurs (teaming)
- Pas de déconnexion volontaire

## Égalité
- Le plus d'éliminations départage, puis la meilleure place

Score à entrer : ta place et tes éliminations pour chaque partie.`,
  duel: `## Format
- 1 contre 1, chacun affronte tous les autres une fois
- Match en 2 manches gagnantes

## Paramètres de la partie
- Temps : 99 secondes
- Personnage : libre, changement autorisé entre les manches
- Stage : au choix du perdant

## Interdits
- Pas de pause pendant une manche
- Pas de manette « turbo »

## Égalité
- Le vainqueur du match entre les ex aequo l'emporte

Score à entrer : ton bilan (victoires, nuls, défaites).`,
  team: `## Format
- Matchs en équipes, chaque équipe affronte toutes les autres
- Les équipes sont fixées par l'organisateur

## Paramètres de la partie
- Durée : 5 minutes par match
- Mutateurs : aucun

## Déroulement
- Un seul membre de l'équipe entre le bilan, pour toute l'équipe
- En cas de déconnexion, le match est rejoué

## Interdits
- Pas de changement de joueur en cours de match

## Égalité
- But en or / manche décisive

Score à entrer : le bilan de ton équipe (victoires, nuls, défaites).`,
};

function renderRules(text) {
  const inline = t => esc(t).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
  const out = [];
  let list = null;
  const closeList = () => { if (list) { out.push(`<ul>${list.join('')}</ul>`); list = null; } };
  for (const raw of String(text || '').split('\n')) {
    const line = raw.trim();
    let m;
    if (!line) { closeList(); continue; }
    if ((m = line.match(/^#{1,3}\s*(.+)$/))) {
      closeList();
      const icon = (RULE_ICONS.find(([re]) => re.test(m[1])) || [null, '◆'])[1];
      out.push(`<h4><span class="ri">${icon}</span>${inline(m[1])}</h4>`);
    } else if ((m = line.match(/^score à (?:entrer|saisir|rentrer)\s*:\s*(.*)$/i))) {
      closeList();
      out.push(`<div class="rules-score"><b>🏁 Score à entrer</b><span>${inline(m[1].charAt(0).toUpperCase() + m[1].slice(1))}</span></div>`);
    } else if ((m = line.match(/^[-•*]\s+(.+)$/))) {
      const kv = m[1].match(/^([^:]{1,32}?)\s*:\s+(.+)$/);
      (list ||= []).push(`<li>${kv ? `<b>${inline(kv[1])} :</b> ${inline(kv[2])}` : inline(m[1])}</li>`);
    } else {
      closeList();
      out.push(`<p>${inline(line)}</p>`);
    }
  }
  closeList();
  return out.join('');
}
function scoreOf(gameId, uid) {
  const s = state.data.scores.find(x => x.gameId === gameId && x.uid === uid);
  const g = state.data.games.find(x => x.id === gameId);
  return s && g ? resolveScore(g, s) : s;
}

/* ───────────────────────── Classements ───────────────────────── */

function pointsFor(rank) {
  const table = config().points || [];
  return rank >= 1 && rank <= table.length ? Number(table[rank - 1]) || 0 : 0;
}

// Battle royale : à égalité de points, le plus d'éliminations puis la meilleure place
function brTiebreak(a, b) {
  const ga = a.detail.games, gb = b.detail.games;
  if (!ga || !gb) return 0;
  const kills = list => list.reduce((n, x) => n + x.kills, 0);
  const best = list => Math.min(...list.map(x => x.place));
  return kills(gb) - kills(ga) || best(ga) - best(gb);
}

// Classement d'un jeu : tri selon le sens du score, ex æquo = même place.
// En équipes, une ligne par équipe (uid = « team-<id> »).
function rankGame(game) {
  const players = state.data.players;
  const scores = state.data.scores.filter(s => s.gameId === game.id).map(s => resolveScore(game, s));
  const valid = s => s.score !== null && s.score !== '' && Number.isFinite(Number(s.score));
  let entries;
  if (gameMode(game) === 'team') {
    const teams = Object.fromEntries(teamsOf(game).filter(t => t.members.length).map(t => [t.key, t]));
    entries = scores.filter(s => valid(s) && teams[s.uid])
      .map(s => ({ uid: s.uid, team: teams[s.uid], name: teams[s.uid].name, score: Number(s.score), detail: s.detail }));
  } else {
    entries = scores.filter(s => valid(s) && players[s.uid])
      .map(s => ({ uid: s.uid, name: players[s.uid].name, score: Number(s.score), detail: s.detail }));
  }
  const dir = isLow(game) ? 1 : -1;
  const tiebreak = gameMode(game) === 'br' ? brTiebreak : () => 0;
  entries.sort((a, b) => dir * (a.score - b.score) || tiebreak(a, b) || a.name.localeCompare(b.name));
  entries.forEach((e, i) => {
    e.rank = i > 0 && entries[i - 1].score === e.score && tiebreak(entries[i - 1], e) === 0 ? entries[i - 1].rank : i + 1;
    e.points = pointsFor(e.rank);
  });
  return entries;
}

// Résultat par joueur : en équipes, chaque membre reçoit la place et les points de son équipe
function rankGamePlayers(game) {
  const entries = rankGame(game);
  if (gameMode(game) !== 'team') return entries;
  return entries.flatMap(e => e.team.members.map(u => ({ ...e, uid: u, name: state.data.players[u].name, teamName: e.name })));
}

// Battle royale : un résultat n'est complet que si toutes les parties sont saisies
const isComplete = (game, e) => gameMode(game) !== 'br' || !e.detail.games || e.detail.games.length >= brRounds(game);

// Avancement d'un jeu : joueurs (ou équipes) ayant un résultat complet (`started` = au moins un résultat)
function progressOf(game) {
  if (gameMode(game) === 'team') {
    const teams = teamsOf(game).filter(t => t.members.length);
    const done = rankGame(game).length;
    return { done, started: done > 0, total: teams.length, unit: 'équipes' };
  }
  const entries = rankGame(game);
  return {
    done: entries.filter(e => isComplete(game, e)).length, started: entries.length > 0, total: playerList().length,
    unit: gameMode(game) === 'br' && brRounds(game) > 1 ? 'scores complets' : 'scores',
  };
}

// Classement général : somme des points ; départage au nombre de 1res places, puis 2es, etc.
function rankGeneral() {
  const rows = {};
  for (const p of playerList()) rows[p.id] = { uid: p.id, name: p.name, points: 0, played: 0, perGame: {}, places: [] };
  for (const g of sortedGames()) {
    for (const e of rankGamePlayers(g)) {
      const r = rows[e.uid];
      if (!r) continue;
      r.points += e.points;
      r.played++;
      r.perGame[g.id] = e;
      r.places[e.rank] = (r.places[e.rank] || 0) + 1;
    }
  }
  const tiebreak = (a, b) => {
    const max = Math.max(a.places.length, b.places.length);
    for (let k = 1; k < max; k++) {
      const d = (b.places[k] || 0) - (a.places[k] || 0);
      if (d) return d;
    }
    return 0;
  };
  const list = Object.values(rows);
  // Les joueurs sans aucun score ne sont pas classés (rank = null) et passent en bas
  list.sort((a, b) => (b.played > 0) - (a.played > 0) || b.points - a.points || tiebreak(a, b) || a.name.localeCompare(b.name));
  let prev = null;
  list.forEach((r, i) => {
    if (!r.played) { r.rank = null; return; }
    r.rank = prev && prev.points === r.points && tiebreak(prev, r) === 0 ? prev.rank : i + 1;
    prev = r;
  });
  return list;
}

function gameStatus(game) {
  const { done, started, total } = progressOf(game);
  if (!started) return { label: 'À venir', cls: 'todo' };
  if (total && done >= total) return { label: 'Terminé', cls: 'done' };
  return { label: 'En cours', cls: 'live' };
}

/* ───────────────────────── Backends ───────────────────────── */

async function createFirebaseBackend() {
  const base = `https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}`;
  const [{ initializeApp }, A, F] = await Promise.all([
    import(`${base}/firebase-app.js`),
    import(`${base}/firebase-auth.js`),
    import(`${base}/firebase-firestore.js`),
  ]);
  const app = initializeApp(FIREBASE_CONFIG);
  const auth = A.getAuth(app);
  const db = F.getFirestore(app);
  const admins = ADMIN_EMAILS.map(lc);
  const data = { config: null, games: [], players: {}, scores: [] };

  const deleteWhere = async (field, value) => {
    const snap = await F.getDocs(F.query(F.collection(db, 'scores'), F.where(field, '==', value)));
    const batch = F.writeBatch(db);
    snap.docs.forEach(d => batch.delete(d.ref));
    await batch.commit();
  };

  return {
    mode: 'firebase',
    subscribe(cb) {
      // On n'affiche rien tant que les 4 sources n'ont pas répondu (sinon « Aucun joueur » apparaît à tort)
      const pending = new Set(['config', 'games', 'players', 'scores']);
      const emit = source => { pending.delete(source); if (!pending.size) cb({ ...data }); };
      const onErr = err => {
        console.error(err);
        toast(errMsg(err), 'error');
        if (pending.size) $('#view').innerHTML = empty('Impossible de charger le tournoi', 'Vérifie ta connexion puis recharge la page.');
      };
      F.onSnapshot(F.doc(db, 'config', 'tournament'), s => { data.config = s.exists() ? s.data() : null; emit('config'); }, onErr);
      F.onSnapshot(F.collection(db, 'games'), q => { data.games = q.docs.map(d => ({ id: d.id, ...d.data() })); emit('games'); }, onErr);
      F.onSnapshot(F.collection(db, 'players'), q => { data.players = Object.fromEntries(q.docs.map(d => [d.id, { id: d.id, ...d.data() }])); emit('players'); }, onErr);
      F.onSnapshot(F.collection(db, 'scores'), q => { data.scores = q.docs.map(d => ({ id: d.id, ...d.data() })); emit('scores'); }, onErr);
    },
    onAuth(cb) {
      // Admin = email listé ET vérifié, comme dans firestore.rules (qui lit l'état « vérifié » dans le jeton)
      let last = 0;
      A.onIdTokenChanged(auth, async u => {
        const n = ++last;
        if (!u) { cb(null); return; }
        const adminEmail = admins.includes(lc(u.email));
        let verified = false;
        if (adminEmail && u.emailVerified) {
          try {
            let token = await u.getIdTokenResult();
            if (!token.claims.email_verified) token = await u.getIdTokenResult(true);
            verified = !!token.claims.email_verified;
          } catch (err) { console.error(err); }
        }
        // Ignore une réponse dépassée (déconnexion ou jeton renouvelé entre-temps)
        if (n === last) cb({ uid: u.uid, email: u.email, isAdmin: adminEmail && verified, needsVerify: adminEmail && !verified });
      });
    },
    sendVerification: () => A.sendEmailVerification(auth.currentUser),
    async checkVerification() {
      await auth.currentUser.reload();
      if (!auth.currentUser.emailVerified) throw new Error('Email pas encore vérifié : clique d’abord sur le lien reçu.');
      await auth.currentUser.getIdToken(true); // relance onIdTokenChanged avec le nouveau statut
    },
    signIn: (email, password) => A.signInWithEmailAndPassword(auth, email, password),
    async signUp(name, email, password) {
      const cred = await A.createUserWithEmailAndPassword(auth, email, password);
      await F.setDoc(F.doc(db, 'players', cred.user.uid), { name, createdAt: Date.now() });
    },
    signOut: () => A.signOut(auth),
    resetPassword: email => A.sendPasswordResetEmail(auth, email),
    saveScore: (gameId, uid, score, extra = {}) => F.setDoc(F.doc(db, 'scores', `${gameId}_${uid}`), { gameId, uid, score, ...extra, updatedAt: Date.now() }),
    deleteScore: (gameId, uid) => F.deleteDoc(F.doc(db, 'scores', `${gameId}_${uid}`)),
    async saveGame({ id, ...game }) {
      if (id) await F.setDoc(F.doc(db, 'games', id), game);
      else await F.addDoc(F.collection(db, 'games'), game);
    },
    async deleteGame(id) {
      await deleteWhere('gameId', id);
      await F.deleteDoc(F.doc(db, 'games', id));
    },
    saveConfig: c => F.setDoc(F.doc(db, 'config', 'tournament'), c),
    savePlayer: (uid, p) => F.setDoc(F.doc(db, 'players', uid), p, { merge: true }),
    async deletePlayer(uid) {
      await deleteWhere('uid', uid);
      await F.deleteDoc(F.doc(db, 'players', uid));
    },
  };
}

// Mode démo : tout est stocké dans le navigateur (localStorage), tout le monde est admin.
function createLocalBackend() {
  const KEY = 'tournoi-demo-v2';
  const UKEY = 'tournoi-demo-user';
  let data = JSON.parse(localStorage.getItem(KEY) || 'null') || seedDemo();
  let uid = localStorage.getItem(UKEY);
  let listener = () => {};
  let authListener = () => {};
  const emit = () => listener(structuredClone(data));
  const save = () => { localStorage.setItem(KEY, JSON.stringify(data)); emit(); };
  const currentUser = () => (uid && data.accounts[uid] ? { uid, email: data.accounts[uid], isAdmin: true } : null);
  const setUser = id => {
    uid = id;
    if (id) localStorage.setItem(UKEY, id); else localStorage.removeItem(UKEY);
    authListener(currentUser());
  };

  return {
    mode: 'demo',
    subscribe(cb) { listener = cb; emit(); },
    onAuth(cb) { authListener = cb; cb(currentUser()); },
    async signIn(email) {
      const found = Object.entries(data.accounts).find(([, e]) => lc(e) === lc(email));
      if (!found) throw { code: 'auth/invalid-credential' };
      setUser(found[0]);
    },
    async signUp(name, email) {
      if (Object.values(data.accounts).some(e => lc(e) === lc(email))) throw { code: 'auth/email-already-in-use' };
      const id = newId();
      data.accounts[id] = email;
      data.players[id] = { id, name };
      save();
      setUser(id);
    },
    async signOut() { setUser(null); },
    async resetPassword() {},
    async saveScore(gameId, u, score, extra = {}) {
      const id = `${gameId}_${u}`;
      data.scores = data.scores.filter(s => s.id !== id);
      data.scores.push({ id, gameId, uid: u, score, ...extra, updatedAt: Date.now() });
      save();
    },
    async deleteScore(gameId, u) { data.scores = data.scores.filter(s => s.id !== `${gameId}_${u}`); save(); },
    async saveGame(g) {
      const id = g.id || newId();
      data.games = data.games.filter(x => x.id !== id);
      data.games.push({ ...g, id });
      save();
    },
    async deleteGame(id) {
      data.games = data.games.filter(x => x.id !== id);
      data.scores = data.scores.filter(s => s.gameId !== id);
      save();
    },
    async saveConfig(c) { data.config = { ...c }; save(); },
    async savePlayer(u, p) { data.players[u] = { ...(data.players[u] || {}), ...p, id: u }; save(); },
    async deletePlayer(u) {
      delete data.players[u];
      delete data.accounts[u];
      data.scores = data.scores.filter(s => s.uid !== u);
      save();
      if (u === uid) setUser(null);
    },
    async resetDemo() { data = seedDemo(); save(); setUser(null); },
  };
}

function seedDemo() {
  const names = ['Alex', 'Sam', 'Léa', 'Max', 'Inès'];
  const players = {};
  const accounts = {};
  names.forEach((name, i) => {
    const id = `p${i}`;
    players[id] = { id, name };
    accounts[id] = `${lc(name).normalize('NFD').replace(/[\u0300-\u036f]/g, '')}@demo.fr`;
  });
  const games = [
    { id: 'g1', order: 1, name: 'Mario Kart 8 Deluxe', emoji: '🏎️', mode: 'solo', format: 'Chacun pour soi', scoring: 'high', unit: 'pts', platform: 'Switch',
      rules: "## Format\n- Mode : Grand Prix 150cc, 4 courses\n- Tout le monde court en même temps\n\n## Paramètres de la partie\n- Objets : normaux\n- CPU : aucun\n- Pilote et kart : libres\n\n## Interdits\n- Pas de pause pendant une course\n\nScore à entrer : ton total de points à la fin du Grand Prix." },
    { id: 'g2', order: 2, name: 'Tetris 99', emoji: '🧱', mode: 'br', format: 'Battle royale', unit: 'pts', platform: 'Switch',
      rounds: 2, killPts: 1, placePts: DEFAULT_BR_POINTS,
      rules: RULES_TEMPLATES.br },
    { id: 'g3', order: 3, name: 'Street Fighter 6', emoji: '🥊', mode: 'duel', format: '1 contre 1', unit: 'pts', platform: 'PS5',
      winPts: 3, drawPts: 1, lossPts: 0, rules: RULES_TEMPLATES.duel },
    { id: 'g4', order: 4, name: 'Rocket League', emoji: '⚽', mode: 'team', format: 'En équipes', teamSize: 2, unit: 'pts', platform: 'PC / PS5',
      winPts: 3, drawPts: 1, lossPts: 0,
      teams: { t1: { name: 'Les Turbos', members: ['p0', 'p1'] }, t2: { name: 'Les Boosters', members: ['p2', 'p3'] } },
      rules: RULES_TEMPLATES.team },
    { id: 'g5', order: 5, name: 'Trackmania', emoji: '⏱️', mode: 'chrono', format: 'Contre-la-montre', scoring: 'low', unit: 's', platform: 'PC',
      rules: RULES_TEMPLATES.chrono },
  ];
  const scores = [];
  const add = (gameId, uid, score, extra = {}) => scores.push({ id: `${gameId}_${uid}`, gameId, uid, score, ...extra, updatedAt: Date.now() });
  Object.entries({ p0: 52, p1: 39, p2: 58, p3: 39, p4: 27 }).forEach(([u, v]) => add('g1', u, v));
  const brGame = games[1];
  Object.entries({
    p0: [{ place: 2, kills: 3 }, { place: 4, kills: 1 }],
    p1: [{ place: 1, kills: 5 }, { place: 3, kills: 2 }],
    p2: [{ place: 5, kills: 0 }, { place: 1, kills: 4 }],
    p4: [{ place: 3, kills: 1 }],
  }).forEach(([u, list]) => { const detail = { games: list }; add('g2', u, scoreFromDetail(brGame, detail), { detail }); });
  Object.entries({ p0: { w: 3, d: 0, l: 1 }, p1: { w: 2, d: 1, l: 1 }, p3: { w: 1, d: 0, l: 3 } })
    .forEach(([u, detail]) => add('g3', u, scoreFromDetail(games[2], detail), { detail }));
  add('g4', 'team-t1', scoreFromDetail(games[3], { w: 2, d: 1, l: 0 }), { detail: { w: 2, d: 1, l: 0 }, teamId: 't1' });
  return { config: { ...DEFAULT_CONFIG, name: 'Les Olympiades du week-end' }, games, players, scores, accounts };
}

/* ───────────────────────── Vues ───────────────────────── */

function empty(title, text = '', action = '') {
  return `<section class="card empty"><div class="empty-icon">🎲</div><h2>${title}</h2>${text ? `<p class="muted">${text}</p>` : ''}${action}</section>`;
}

function podium(list, sub) {
  const top = list.slice(0, 3);
  if (!top.length) return '';
  const slots = [[top[1], 2], [top[0], 1], [top[2], 3]];
  return `<div class="podium">${slots.map(([r, slot]) => (r ? `
    <div class="step ${rankCls(r.rank)} slot-${slot} ${(r.isMe ?? r.uid === state.user?.uid) ? 'is-me' : ''}">
      <div class="who">
        ${r.rank === 1 ? '<span class="crown">👑</span>' : ''}
        ${avatarHtml(r.uid, r.name)}
        <b>${esc(r.name)}</b>
        <small>${sub(r)}</small>
      </div>
      <div class="block"><span>${r.rank}</span></div>
    </div>` : '<div class="step empty-step"></div>')).join('')}</div>`;
}

function viewGeneral() {
  const games = sortedGames();
  const players = playerList();
  if (!players.length) {
    return empty('Aucun joueur pour le moment', 'Crée ton compte pour rejoindre le tournoi !',
      state.user ? '' : '<button class="btn btn-primary" data-action="login" data-mode="signup">Créer un compte</button>');
  }
  const rows = rankGeneral();
  const done = games.filter(g => gameStatus(g).cls === 'done').length;
  const pts = config().points;
  const ranked = rows.filter(r => r.rank);

  const stats = `
  <section class="stats">
    <div class="stat"><span>${players.length}</span>joueurs</div>
    <div class="stat"><span>${games.length}</span>jeux</div>
    <div class="stat"><span>${done}<em>/${games.length}</em></span>jeux terminés</div>
  </section>`;

  // Tant qu'aucun score n'est saisi, il n'y a pas de classement à afficher
  if (!ranked.length) {
    return `${stats}
    <section class="card empty">
      <div class="empty-icon">⏳</div>
      <h2>Le classement n’a pas encore commencé</h2>
      <p class="muted">Il apparaîtra dès que le premier score sera saisi.</p>
      ${games.length ? '<a class="btn btn-primary" href="#/jeux">Voir les jeux</a>' : ''}
    </section>`;
  }

  return `${stats}

  <section class="card podium-card"><h2 class="section-title">Le podium</h2>${podium(ranked, r => `${fmt(r.points)} pts`)}</section>

  <section class="card">
    <div class="card-head">
      <h2 class="section-title">Classement général</h2>
      <p class="muted small">Points par place : ${pts.map((p, i) => `<b>${ordinal(i + 1)}</b> ${p}`).join(' · ')}</p>
    </div>
    <div class="table-wrap">
      <table class="rank-table">
        <thead><tr>
          <th class="col-rank">#</th><th>Joueur</th>
          ${games.map(g => `<th class="col-game"><a href="#/jeux/${encodeURIComponent(g.id)}" title="${esc(g.name)}">${esc(g.emoji || '🎮')}<span>${esc(g.name)}</span></a></th>`).join('')}
          <th class="col-pts">Points</th>
        </tr></thead>
        <tbody>
          ${rows.map(r => `<tr class="${r.rank ? rankCls(r.rank) : 'unranked'} ${r.uid === state.user?.uid ? 'is-me' : ''}">
            <td class="col-rank"><span class="rank-badge ${rankCls(r.rank)}">${r.rank ? medal(r.rank) : '–'}</span></td>
            <td class="name">${esc(r.name)}${r.uid === state.user?.uid ? ' <em class="you">toi</em>' : ''}</td>
            ${games.map(g => {
              const e = r.perGame[g.id];
              return `<td class="col-game">${e ? `<span class="pos ${rankCls(e.rank)}" title="${esc(scoreText(g, e))}${e.teamName ? ` · ${esc(e.teamName)}` : ''} · ${e.points} pts">${ordinal(e.rank)}</span>` : '<span class="pos none">–</span>'}</td>`;
            }).join('')}
            <td class="col-pts">${r.rank ? `<b>${fmt(r.points)}</b>` : '<span class="muted">–</span>'}</td>
          </tr>`).join('')}
        </tbody>
      </table>
    </div>
  </section>`;
}

function viewPlayers() {
  const players = playerList();
  if (!players.length) {
    return empty('Aucun joueur pour le moment', 'Crée ton compte pour rejoindre le tournoi !',
      state.user ? '' : '<button class="btn btn-primary" data-action="login" data-mode="signup">Créer un compte</button>');
  }
  const games = sortedGames();
  const rows = rankGeneral();
  return `
  <div class="page-head"><h2>Les joueurs</h2><span class="count-pill">${players.length}</span></div>
  <section class="players-grid">${rows.map(r => {
    const p = state.data.players[r.uid];
    const isMe = r.uid === state.user?.uid;
    const medals = [1, 2, 3].map(k => (r.places[k] ? `<span class="medal-count">${medal(k)}<b>${r.places[k]}</b></span>` : '')).join('');
    return `<article class="card player-card ${rankCls(r.rank)} ${isMe ? 'is-me' : ''}">
      <header>
        ${avatarHtml(r.uid, r.name, 'big')}
        <div class="grow">
          <h3>${esc(r.name)}${isMe ? ' <em class="you">toi</em>' : ''}</h3>
          <p class="muted small">${p?.guest ? 'Invité · ' : ''}${r.rank ? `${ordinal(r.rank)} au classement général` : 'Pas encore classé'}</p>
        </div>
        ${r.rank && r.rank <= 3 ? `<span class="rank-badge big ${rankCls(r.rank)}">${medal(r.rank)}</span>` : ''}
      </header>
      <div class="player-stats">
        <div><b>${fmt(r.points)}</b><span>points</span></div>
        <div><b>${r.played}<em>/${games.length}</em></b><span>jeux joués</span></div>
        <div><b class="medals">${medals || '–'}</b><span>médailles</span></div>
      </div>
      ${games.length ? `<div class="player-games">${games.map(g => {
        const e = r.perGame[g.id];
        const tip = e ? `${g.name} · ${scoreText(g, e)}${e.teamName ? ` · ${e.teamName}` : ''}` : `${g.name} · pas encore joué`;
        return `<a href="#/jeux/${encodeURIComponent(g.id)}" class="pg ${e ? rankCls(e.rank) : 'none'}" title="${esc(tip)}"><span>${esc(g.emoji || '🎮')}</span>${e ? ordinal(e.rank) : '–'}</a>`;
      }).join('')}</div>` : ''}
    </article>`;
  }).join('')}</section>`;
}

function viewGames() {
  const games = sortedGames();
  if (!games.length) {
    return empty('Aucun jeu pour l’instant', 'L’organisateur doit ajouter les jeux du tournoi.',
      isAdmin() ? '<button class="btn btn-primary" data-action="edit-game">Ajouter un jeu</button>' : '');
  }
  return `<section class="games-grid">${games.map(g => {
    const entries = rankGame(g);
    const st = gameStatus(g);
    const pr = progressOf(g);
    const leader = entries[0];
    const mine = rankGamePlayers(g).find(e => e.uid === state.user?.uid);
    return `<a class="card game-card" href="#/jeux/${encodeURIComponent(g.id)}">
      <div class="game-card-top"><span class="emoji">${esc(g.emoji || '🎮')}</span><span class="chip ${st.cls}">${st.label}</span></div>
      <h3>${esc(g.name)}</h3>
      ${gameMeta(g).length ? `<p class="game-meta">${gameMeta(g).map(t => `<span>${t}</span>`).join('')}</p>` : ''}
      <p class="muted small">${scoringLabel(g)}</p>
      <div class="game-card-foot">
        <span>${leader ? `🥇 <b>${esc(leader.name)}</b> · ${esc(scoreText(g, leader))}` : '<span class="muted">Pas encore de score</span>'}</span>
        ${mine ? `<span class="pos ${rankCls(mine.rank)}">${ordinal(mine.rank)}</span>` : ''}
      </div>
      <div class="mini-progress"><i style="width:${pr.total ? Math.min(100, (pr.done / pr.total) * 100) : 0}%"></i></div>
      <small class="muted">${pr.done}/${pr.total} ${pr.unit}</small>
    </a>`;
  }).join('')}</section>`;
}

// Champs de saisie selon le format. `s` = résultat existant (ou null), `pfx` = préfixe d'id unique.
function scoreFields(g, s, pfx, label = 'Ton score') {
  const m = gameMode(g);
  const d = s?.detail || {};
  const numInput = (name, val, extra = '') => `<input id="${pfx}-${name}" name="${name}" type="number" inputmode="numeric" min="0" step="1" autocomplete="off" value="${esc(val ?? '')}" ${extra}>`;
  if (m === 'chrono') {
    return `<label class="field"><span>${label === 'Ton score' ? 'Ton meilleur temps' : label}</span>
      <div class="input-unit"><input id="${pfx}-score" name="score" type="text" inputmode="decimal" autocomplete="off" placeholder="ex. 1:23,456" value="${s ? esc(fmtTime(s.score, false)) : ''}" required><em>min:s</em></div></label>`;
  }
  if (m === 'br') {
    const games = Array.isArray(d.games) ? d.games : [];
    return `<div class="field"><span>${label === 'Ton score' ? 'Tes parties' : label}</span>
      <div class="br-rows">${Array.from({ length: brRounds(g) }, (_, i) => `
        <div class="br-row"><b>Partie ${i + 1}</b>
          <label><small>Place</small>${numInput(`place${i}`, games[i]?.place, `min="1" placeholder="ex. 3"${i === 0 ? ' required' : ''}`)}</label>
          <label><small>Élim.</small>${numInput(`kills${i}`, games[i]?.kills, 'placeholder="0"')}</label>
        </div>`).join('')}</div></div>`;
  }
  if (m === 'duel' || m === 'team') {
    return `<div class="field"><span>${label === 'Ton score' ? (m === 'team' ? 'Bilan de l’équipe' : 'Ton bilan') : label}</span>
      <div class="wdl">
        <label class="w"><small>Victoires</small>${numInput('w', d.w, 'placeholder="0"')}</label>
        <label class="d"><small>Nuls</small>${numInput('d', d.d, 'placeholder="0"')}</label>
        <label class="l"><small>Défaites</small>${numInput('l', d.l, 'placeholder="0"')}</label>
      </div></div>`;
  }
  return `<label class="field"><span>${label}</span>
    <div class="input-unit">
      <input id="${pfx}-score" name="score" type="text" inputmode="decimal" autocomplete="off" value="${s ? esc(String(s.score).replace('.', ',')) : ''}" placeholder="ex. 12" required>
      ${g.unit ? `<em>${esc(g.unit)}</em>` : ''}
    </div>
  </label>`;
}

// `key` = uid du joueur, ou « team-<id> » pour une équipe
function scoreForm(g, key, label) {
  const s = scoreOf(g.id, key);
  return `<form class="score-form" data-form="score" data-game="${esc(g.id)}">
    <input type="hidden" name="uid" value="${esc(key)}">
    ${scoreFields(g, s, `sc-${g.id}-${key}`, label)}
    ${s && scoreDetail(g, s) ? `<p class="muted small">Actuellement : <b>${esc(scoreText(g, s))}</b> · ${esc(scoreDetail(g, s))}</p>` : ''}
    <div class="row">
      <button class="btn btn-primary" type="submit">${s ? 'Mettre à jour' : 'Enregistrer'}</button>
      ${s ? `<button type="button" class="btn btn-ghost" data-action="delete-score" data-game="${esc(g.id)}" data-uid="${esc(key)}">Effacer</button>` : ''}
    </div>
  </form>`;
}

// Carte « Mon score » / « Mon équipe » selon le format
function myScoreBlock(g, uid) {
  if (gameMode(g) !== 'team') return scoreForm(g, uid);
  const t = teamOfPlayer(g, uid);
  if (!t) return '<p class="muted">Tu n’es dans aucune équipe pour ce jeu. L’organisateur doit t’en attribuer une.</p>';
  return `<p class="team-line">👥 <b>${esc(t.name)}</b> <span class="muted">· ${t.members.map(u => esc(state.data.players[u].name)).join(', ')}</span></p>
    ${scoreForm(g, t.key)}`;
}

// Explication automatique du comptage des points
function scoringExplain(g) {
  const m = gameMode(g);
  const p = wdlPts(g);
  const plural = n => (Math.abs(n) > 1 ? 's' : '');
  const wdl = `<li><b>Victoire</b> ${fmt(p.w)} pt${plural(p.w)} · <b>Nul</b> ${fmt(p.d)} pt${plural(p.d)} · <b>Défaite</b> ${fmt(p.l)} pt${plural(p.l)}</li>`;
  const lines = {
    solo: [`<li>Chacun entre son score${g.unit ? ` en <b>${esc(g.unit)}</b>` : ''}.</li>`, `<li>${isLow(g) ? 'Le plus <b>petit</b>' : 'Le plus <b>grand</b>'} score gagne.</li>`],
    chrono: ['<li>Chacun entre son <b>meilleur temps</b> (ex. 1:23,456).</li>', '<li>Le temps le plus <b>court</b> gagne.</li>'],
    br: [
      `<li><b>${brRounds(g)} partie${brRounds(g) > 1 ? 's' : ''}</b> : pour chacune, ta place et tes éliminations.</li>`,
      `<li><b>Placement</b> : ${brPoints(g).map((v, i) => `${ordinal(i + 1)} ${fmt(v)}`).join(' · ')} · au-delà 0</li>`,
      `<li><b>Élimination</b> : +${fmt(num(g.killPts, 1))} pt${plural(num(g.killPts, 1))} chacune.</li>`,
      '<li>Les points de toutes les parties s’additionnent, le plus gros total gagne.</li>',
      '<li><b>Égalité</b> : le plus d’éliminations, puis la meilleure place.</li>'],
    duel: ['<li>Chacun entre son bilan de matchs.</li>', wdl, '<li>Le plus de points gagne.</li>'],
    team: ['<li>Un membre entre le bilan de l’équipe.</li>', wdl, '<li>Tous les membres reçoivent la <b>place et les points</b> de leur équipe au classement général.</li>'],
  }[m];
  const pts = config().points;
  lines.push(`<li><b>Au général</b> : ${pts.slice(0, 4).map((v, i) => `${ordinal(i + 1)} ${fmt(v)} pts`).join(' · ')}${pts.length > 4 ? '…' : ''}</li>`);
  return `<div class="scoring-box"><h4><span class="ri">🧮</span>Comment on compte les points</h4><ul>${lines.join('')}</ul></div>`;
}

function viewGame(id) {
  const g = state.data.games.find(x => x.id === id);
  if (!g) return empty('Jeu introuvable', 'Il a peut-être été supprimé.', '<a class="btn btn-ghost" href="#/jeux">← Tous les jeux</a>');
  const mode = gameMode(g);
  const isTeam = mode === 'team';
  const entries = rankGame(g);
  const st = gameStatus(g);
  const teams = teamsOf(g);
  const myTeam = state.user && teamOfPlayer(g, state.user.uid);
  const isMine = e => (isTeam ? e.uid === myTeam?.key : e.uid === state.user?.uid);
  const waiting = isTeam
    ? teams.filter(t => t.members.length && !entries.some(e => e.uid === t.key)).map(t => t.name)
    : playerList().filter(p => !entries.some(e => e.uid === p.id && isComplete(g, e))).map(p => p.name);
  const noTeam = isTeam ? playerList().filter(p => !teamOfPlayer(g, p.id)).map(p => p.name) : [];

  let scoreCard;
  if (!state.user) {
    scoreCard = `<p class="muted">Connecte-toi pour entrer ton score.</p><button class="btn btn-primary" data-action="login">Se connecter</button>`;
  } else if (!me()) {
    scoreCard = `<p class="muted">Crée d’abord ton profil joueur.</p><a class="btn btn-primary" href="#/moi">Créer mon profil</a>`;
  } else {
    scoreCard = myScoreBlock(g, state.user.uid);
  }

  const targets = isTeam
    ? teams.filter(t => t.members.length).map(t => ({ key: t.key, name: t.name }))
    : playerList().map(p => ({ key: p.id, name: p.name }));
  const adminCard = isAdmin() ? `
    <section class="card">
      <h3>Saisie organisateur</h3>
      <p class="muted small">Entrer ou corriger le résultat ${isTeam ? 'de n’importe quelle équipe' : 'de n’importe quel joueur'}.</p>
      ${targets.length ? `<form class="score-form" data-form="score" data-game="${esc(g.id)}">
        <label class="field"><span>${isTeam ? 'Équipe' : 'Joueur'}</span>
          <select id="admin-player-${esc(g.id)}" name="uid">${targets.map(t => {
            const s = scoreOf(g.id, t.key);
            return `<option value="${esc(t.key)}">${esc(t.name)}${s ? ` (${esc(scoreText(g, s))})` : ''}</option>`;
          }).join('')}</select>
        </label>
        ${scoreFields(g, null, `admin-${g.id}`, 'Résultat')}
        <div class="row"><button class="btn btn-primary" type="submit">Enregistrer</button>
        <button type="button" class="btn btn-ghost" data-action="edit-game" data-id="${esc(g.id)}">Modifier le jeu</button></div>
      </form>` : `<p class="muted">${isTeam ? 'Aucune équipe : compose-les dans « Modifier le jeu ».' : 'Aucun joueur.'}</p>
        <button type="button" class="btn btn-ghost" data-action="edit-game" data-id="${esc(g.id)}">Modifier le jeu</button>`}
    </section>` : '';

  const teamsCard = isTeam ? `
    <section class="card">
      <h3>👥 Les équipes</h3>
      ${teams.length ? `<div class="team-list">${teams.map(t => `<div class="team-item ${t.key === myTeam?.key ? 'is-me' : ''}">
        <b>${esc(t.name)}</b>
        <div>${t.members.length ? t.members.map(u => `<span class="tag">${esc(state.data.players[u].name)}</span>`).join(' ') : '<span class="muted small">Aucun membre</span>'}</div>
      </div>`).join('')}</div>` : '<p class="muted">Les équipes n’ont pas encore été composées.</p>'}
      ${noTeam.length ? `<p class="waiting"><span class="muted">Sans équipe :</span> ${noTeam.map(n => `<span class="tag">${esc(n)}</span>`).join(' ')}</p>` : ''}
    </section>` : '';

  return `
  <a class="back" href="#/jeux">← Tous les jeux</a>
  <section class="game-hero card">
    <span class="emoji big">${esc(g.emoji || '🎮')}</span>
    <div>
      <h2>${esc(g.name)}</h2>
      <p class="muted">${FORMATS[mode].icon} ${esc(formatLabel(g))} · ${scoringLabel(g)}</p>
    </div>
    <span class="chip ${st.cls}">${st.label}</span>
  </section>

  <div class="game-layout">
    <div class="stack">
      ${entries.length ? `<section class="card podium-card">${podium(entries.map(e => ({ ...e, isMe: isMine(e) })), e => esc(scoreText(g, e)))}</section>` : ''}
      <section class="card">
        <h3 class="section-title">Classement du jeu</h3>
        ${entries.length ? `<div class="table-wrap"><table class="rank-table">
          <thead><tr><th class="col-rank">#</th><th>${isTeam ? 'Équipe' : 'Joueur'}</th><th class="num">Score</th><th class="num">Points</th></tr></thead>
          <tbody>${entries.map(e => `<tr class="${rankCls(e.rank)} ${isMine(e) ? 'is-me' : ''}">
            <td class="col-rank"><span class="rank-badge ${rankCls(e.rank)}">${medal(e.rank)}</span></td>
            <td class="name">${esc(e.name)}${isMine(e) ? ` <em class="you">${isTeam ? 'ton équipe' : 'toi'}</em>` : ''}${isTeam ? `<small class="sub">${e.team.members.map(u => esc(state.data.players[u].name)).join(', ')}</small>` : ''}</td>
            <td class="num">${esc(scoreText(g, e))}${scoreDetail(g, e) ? `<small class="sub">${esc(scoreDetail(g, e))}</small>` : ''}</td>
            <td class="num"><b>+${e.points}</b>${isTeam ? '<small class="sub">par joueur</small>' : ''}</td>
          </tr>`).join('')}</tbody></table></div>` : '<p class="muted">Aucun score pour le moment. Sois le premier !</p>'}
        ${waiting.length ? `<p class="waiting"><span class="muted">En attente :</span> ${waiting.map(n => `<span class="tag">${esc(n)}</span>`).join(' ')}</p>` : ''}
      </section>
      ${teamsCard}
    </div>
    <div class="stack">
      <section class="card highlight"><h3>${isTeam ? 'Mon équipe' : 'Mon score'}</h3>${scoreCard}</section>
      <section class="card rules-card">
        <h3>🎮 Règles du jeu</h3>
        <div class="rules-facts">
          ${g.platform ? `<div><small>Plateforme</small><b>${esc(g.platform)}</b></div>` : ''}
          <div><small>Format</small><b>${FORMATS[mode].icon} ${esc(formatLabel(g))}</b></div>
          <div><small>Victoire</small><b>${{ chrono: 'Meilleur temps', solo: isLow(g) ? 'Plus petit score' : 'Plus grand score' }[mode] || 'Plus de points'}</b></div>
          <div><small>Unité</small><b>${mode === 'chrono' ? 'temps' : esc(unitOf(g) || '–')}</b></div>
        </div>
        ${scoringExplain(g)}
        <div class="rules">${g.rules ? renderRules(g.rules) : '<p class="muted">Les règles n’ont pas encore été écrites.</p>'}</div>
      </section>
      ${adminCard}
    </div>
  </div>`;
}

function profileForm(name = '') {
  return `<form data-form="profile" class="stack">
    <label class="field"><span>Ton nom de joueur</span><input id="profile-name" name="name" required maxlength="30" value="${esc(name)}"></label>
    <button class="btn btn-primary" type="submit">Enregistrer</button>
  </form>`;
}

function viewMe() {
  const p = me();
  if (!p) return `<section class="card narrow"><h2>Bienvenue !</h2><p class="muted">Choisis le nom qui apparaîtra dans les classements.</p>${profileForm()}</section>`;
  const games = sortedGames();
  const general = rankGeneral().find(r => r.uid === p.id);
  return `
  <section class="card me-head">
    <label class="avatar-edit" title="Changer ma photo">
      ${avatarHtml(p.id, p.name, 'big')}
      <span class="avatar-cam" aria-hidden="true">📷</span>
      <input type="file" accept="image/*" data-photo-input data-uid="${esc(p.id)}" hidden>
    </label>
    <div class="grow">
      <h2>${esc(p.name)}</h2>
      <p class="muted">${general && general.played ? `<b class="pos ${rankCls(general.rank)}">${ordinal(general.rank)}</b> au général · ${fmt(general.points)} pts · ` : ''}${general?.played || 0}/${games.length} jeux joués</p>
    </div>
    <div class="row">
      ${photoPicker(p.id, '📷 Changer ma photo', 'btn btn-ghost')}
      ${safePhoto(p.photo) ? `<button class="btn btn-ghost" data-action="remove-photo" data-uid="${esc(p.id)}">Retirer la photo</button>` : ''}
      <button class="btn btn-ghost" data-action="rename-player" data-uid="${esc(p.id)}">Modifier mon nom</button>
    </div>
  </section>
  ${games.length ? `<section class="my-games">${games.map(g => {
    const e = rankGamePlayers(g).find(x => x.uid === p.id);
    return `<article class="card my-game">
      <header><span class="emoji">${esc(g.emoji || '🎮')}</span><div class="grow"><h3><a href="#/jeux/${encodeURIComponent(g.id)}">${esc(g.name)}</a></h3><p class="muted small">${FORMATS[gameMode(g)].icon} ${esc(formatLabel(g))} · ${scoringLabel(g)}</p></div>
      ${e ? `<span class="pos ${rankCls(e.rank)}">${ordinal(e.rank)}</span>` : ''}</header>
      ${myScoreBlock(g, p.id)}
    </article>`;
  }).join('')}</section>` : empty('Aucun jeu pour l’instant', 'Les jeux apparaîtront ici dès que l’organisateur les aura créés.')}`;
}

function viewAdmin() {
  const cfg = config();
  const games = sortedGames();
  const players = playerList();
  return `
  <section class="card">
    <h3 class="section-title">Le tournoi</h3>
    <form data-form="config" class="grid-2">
      <label class="field"><span>Nom du tournoi</span><input id="cfg-name" name="name" required maxlength="60" value="${esc(cfg.name)}"></label>
      <label class="field"><span>Points par place (1er, 2e, 3e…)</span><input id="cfg-points" name="points" required value="${esc(cfg.points.join(', '))}"></label>
      <div><button class="btn btn-primary" type="submit">Enregistrer</button></div>
    </form>
  </section>

  <section class="card">
    <div class="card-head"><h3 class="section-title">Jeux (${games.length})</h3><button class="btn btn-primary btn-sm" data-action="edit-game">+ Ajouter un jeu</button></div>
    ${games.map(g => `<div class="list-row">
      <span class="emoji">${esc(g.emoji || '🎮')}</span>
      <div class="grow"><b>${esc(g.name)}</b><br><small class="muted">${FORMATS[gameMode(g)].icon} ${esc(formatLabel(g))} · ${progressOf(g).done}/${progressOf(g).total} ${progressOf(g).unit}</small></div>
      <button class="btn btn-ghost btn-sm" data-action="edit-game" data-id="${esc(g.id)}">Modifier</button>
      <button class="btn btn-danger btn-sm" data-action="delete-game" data-id="${esc(g.id)}">Supprimer</button>
    </div>`).join('') || '<p class="muted">Aucun jeu.</p>'}
  </section>

  <section class="card">
    <div class="card-head"><h3 class="section-title">Joueurs (${players.length})</h3></div>
    <form data-form="guest" class="row add-guest">
      <input id="guest-name" name="name" placeholder="Ajouter un joueur sans compte (ex. Mamie)" maxlength="30" required>
      <button class="btn btn-primary btn-sm" type="submit">Ajouter</button>
    </form>
    ${players.map(p => `<div class="list-row">
      ${avatarHtml(p.id, p.name)}
      <div class="grow"><b>${esc(p.name)}</b> ${p.guest ? '<span class="tag">invité</span>' : ''}</div>
      ${photoPicker(p.id, '📷 Photo')}
      <button class="btn btn-ghost btn-sm" data-action="rename-player" data-uid="${esc(p.id)}">Renommer</button>
      <button class="btn btn-danger btn-sm" data-action="delete-player" data-uid="${esc(p.id)}">Supprimer</button>
    </div>`).join('') || '<p class="muted">Aucun joueur.</p>'}
  </section>`;
}

/* ───────────────────────── Rendu ───────────────────────── */

function renderUser() {
  $('#verify-banner').hidden = !state.user?.needsVerify;
  const el = $('#user-area');
  if (!state.user) {
    el.innerHTML = '<button class="btn btn-primary" data-action="login">Se connecter</button>';
  } else {
    const name = me()?.name || state.user.email;
    el.innerHTML = `<a class="user-chip" href="#/moi" title="${esc(name)}">${avatarHtml(state.user.uid, name, 'sm')}<span class="uname">${esc(name)}</span>${isAdmin() ? '<em>admin</em>' : ''}</a>
      <button class="btn btn-ghost btn-sm" data-action="logout" title="Déconnexion" aria-label="Déconnexion"><span class="logout-icon" aria-hidden="true">⏻</span><span class="lbl">Déconnexion</span></button>`;
  }
}

// Conserve ce que l'utilisateur est en train de taper quand les données changent en direct
function render() {
  if (state.authKnown && ((state.view === 'me' && !state.user) || (state.view === 'admin' && !isAdmin()))) {
    state.view = 'general';
    // L'adresse suit la page réellement affichée (sans ajouter d'entrée dans l'historique)
    history.replaceState(null, '', `${location.pathname}${location.search}#/classement`);
  }

  const cfg = config();
  document.title = cfg.name;
  $('#tournament-name').textContent = cfg.name;
  renderUser();
  document.querySelectorAll('.tabs button').forEach(b => {
    b.hidden = ('auth' in b.dataset && !state.user) || ('admin' in b.dataset && !isAdmin());
    b.classList.toggle('active', b.dataset.view === state.view);
  });
  moveTabIndicator();
  if (!state.loaded || (!state.authKnown && ['me', 'admin'].includes(state.view))) return;

  const view = $('#view');
  const kept = {};
  view.querySelectorAll('[data-dirty]').forEach(el => { if (el.id) kept[el.id] = el.value; });
  const focusId = view.contains(document.activeElement) ? document.activeElement.id : null;

  const views = {
    general: viewGeneral,
    games: () => (state.gameId ? viewGame(state.gameId) : viewGames()),
    players: viewPlayers,
    me: viewMe,
    admin: viewAdmin,
  };
  view.innerHTML = views[state.view]();

  for (const [id, value] of Object.entries(kept)) {
    const el = document.getElementById(id);
    if (el) { el.value = value; el.dataset.dirty = '1'; }
  }
  if (focusId) document.getElementById(focusId)?.focus();

  // Animation d'entrée en cascade, seulement quand on change de page
  // (pas à chaque mise à jour des scores en direct)
  const key = `${state.view}|${state.gameId || ''}`;
  if (key !== state.lastKey) {
    state.lastKey = key;
    view.querySelectorAll(':scope > *, .stats > *, .games-grid > *, .my-games > *, .players-grid > *')
      .forEach((el, i) => el.style.setProperty('--i', Math.min(i, 14)));
    view.classList.remove('enter');
    void view.offsetWidth; // relance l'animation
    view.classList.add('enter');
    clearTimeout(state.enterTimer);
    state.enterTimer = setTimeout(() => view.classList.remove('enter'), 2200);
  }
}

// Pastille de verre qui glisse sous l'onglet actif
function moveTabIndicator(instant = false) {
  const ind = $('.tab-indicator');
  const active = $('.tabs button.active:not([hidden])');
  if (!ind) return;
  if (!active) { ind.style.opacity = '0'; return; }
  const first = ind.style.opacity !== '1';
  ind.classList.toggle('no-anim', instant || first);
  ind.style.width = `${active.offsetWidth}px`;
  ind.style.transform = `translateX(${active.offsetLeft}px)`;
  ind.style.opacity = '1';
  if (instant || first) requestAnimationFrame(() => ind.classList.remove('no-anim'));
  // Sur petit écran, les onglets défilent : on garde l'onglet actif visible
  const tabs = $('.tabs');
  if (tabs.scrollWidth > tabs.clientWidth) {
    const target = active.offsetLeft - (tabs.clientWidth - active.offsetWidth) / 2;
    tabs.scrollTo({ left: Math.max(0, target), behavior: first || instant ? 'auto' : 'smooth' });
  }
}

/* ───────────────────────── Navigation ───────────────────────── */

const ROUTES = { classement: 'general', jeux: 'games', joueurs: 'players', moi: 'me', admin: 'admin' };
const SEGMENTS = Object.fromEntries(Object.entries(ROUTES).map(([k, v]) => [v, k]));

function parseHash() {
  const [, seg = '', sub] = location.hash.split('/');
  state.view = ROUTES[seg] || 'general';
  state.gameId = state.view === 'games' && sub ? decodeURIComponent(sub) : null;
}

/* ───────────────────────── Modales & toasts ───────────────────────── */

let toastTimer;
function toast(msg, type = 'ok') {
  const t = $('#toast');
  t.textContent = msg;
  t.className = `show ${type}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = ''; }, 2800);
}

let modalTimer;
function openModal(html) {
  const d = $('#modal');
  clearTimeout(modalTimer);
  d.classList.remove('closing');
  d.innerHTML = `<div class="modal-body"><button class="modal-close" data-action="close-modal" aria-label="Fermer">×</button>${html}</div>`;
  if (!d.open) d.showModal();
  d.querySelector('input:not([type=hidden]), textarea')?.focus();
}
// Le toast passe derrière une fenêtre ouverte : l'erreur s'affiche donc dans le formulaire lui-même
function formError(form, msg = '') {
  let el = form.querySelector('.form-error');
  if (!msg) { el?.remove(); return; }
  if (!el) {
    el = document.createElement('p');
    el.className = 'form-error';
    el.setAttribute('role', 'alert');
    form.querySelector('[type=submit]').before(el);
  }
  el.textContent = msg;
}
function closeModal() {
  const d = $('#modal');
  if (!d.open || d.classList.contains('closing')) return;
  d.classList.add('closing');
  modalTimer = setTimeout(() => { d.classList.remove('closing'); d.close(); }, 220);
}

function authModal(mode = 'login') {
  const demo = state.backend.mode === 'demo';
  const forms = {
    login: `<h2>Connexion</h2>
      <form data-form="login" class="stack">
        <label class="field"><span>Email</span><input name="email" type="email" required autocomplete="email"></label>
        <label class="field"><span>Mot de passe</span><input name="password" type="password" ${demo ? '' : 'required'} autocomplete="current-password"></label>
        <button class="btn btn-primary btn-block" type="submit">Se connecter</button>
      </form>
      <p class="muted small center">Pas encore de compte ? <a href="#" data-action="login" data-mode="signup">Créer un compte</a>${demo ? '' : ' · <a href="#" data-action="login" data-mode="reset">Mot de passe oublié</a>'}</p>
      ${demo ? '<p class="hint">Démo : connecte-toi avec <b>alex@demo.fr</b> (mot de passe au choix)</p>' : ''}`,
    signup: `<h2>Créer un compte</h2>
      <form data-form="signup" class="stack">
        <label class="field"><span>Nom de joueur</span><input name="name" required maxlength="30" autocomplete="nickname"></label>
        <label class="field"><span>Email</span><input name="email" type="email" required autocomplete="email"></label>
        <label class="field"><span>Mot de passe (6 caractères min.)</span><input name="password" type="password" ${demo ? '' : 'required minlength="6"'} autocomplete="new-password"></label>
        <button class="btn btn-primary btn-block" type="submit">Rejoindre le tournoi</button>
      </form>
      <p class="muted small center">Déjà inscrit ? <a href="#" data-action="login" data-mode="login">Se connecter</a></p>`,
    reset: `<h2>Mot de passe oublié</h2>
      <form data-form="reset" class="stack">
        <label class="field"><span>Email</span><input name="email" type="email" required autocomplete="email"></label>
        <button class="btn btn-primary btn-block" type="submit">Recevoir un lien</button>
      </form>
      <p class="muted small center"><a href="#" data-action="login" data-mode="login">Retour</a></p>`,
  };
  openModal(forms[mode]);
}

function gameModal(g = {}) {
  const mode = g.id ? gameMode(g) : 'solo';
  const p = wdlPts(g);
  const teams = teamsOf(g);
  const nTeams = Math.max(2, Math.min(MAX_TEAMS, teams.length || 2));
  const teamName = i => teams[i]?.name || `Équipe ${i + 1}`;
  const players = playerList();
  openModal(`<h2>${g.id ? 'Modifier le jeu' : 'Nouveau jeu'}</h2>
    <form data-form="game" data-id="${esc(g.id || '')}" class="stack game-form">
      <div class="grid-name">
        <label class="field"><span>Emoji</span><input name="emoji" maxlength="8" value="${esc(g.emoji || '🎮')}"></label>
        <label class="field"><span>Nom du jeu</span><input name="name" required maxlength="40" value="${esc(g.name || '')}"></label>
      </div>
      <div class="grid-2">
        <label class="field"><span>Format</span>
          <select name="mode">${Object.entries(FORMATS).map(([k, f]) => `<option value="${k}" ${k === mode ? 'selected' : ''}>${f.icon} ${f.label}</option>`).join('')}</select></label>
        <label class="field"><span>Plateforme</span><input name="platform" maxlength="30" list="dl-platforms" placeholder="Switch, PS5, PC…" value="${esc(g.platform || '')}"></label>
      </div>
      <datalist id="dl-platforms">${['Switch', 'PS5', 'Xbox Series', 'PC', 'Mobile', 'Rétro'].map(v => `<option value="${v}">`).join('')}</datalist>
      <p class="format-hint muted small" data-hint></p>

      <div class="grid-3" data-for="solo">
        <label class="field"><span>Qui gagne ?</span>
          <select name="scoring">
            <option value="high" ${g.scoring !== 'low' ? 'selected' : ''}>Plus grand score</option>
            <option value="low" ${g.scoring === 'low' ? 'selected' : ''}>Plus petit score</option>
          </select></label>
        <label class="field"><span>Unité</span><input name="unit" maxlength="12" placeholder="pts, kills, niveau…" value="${esc(mode === 'solo' ? g.unit || '' : '')}"></label>
        <span></span>
      </div>

      <div class="stack" data-for="br">
        <div class="grid-2">
          <label class="field"><span>Nombre de parties</span><select name="rounds">${[1, 2, 3, 4, 5, 6].map(n => `<option ${n === brRounds(g) ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
          <label class="field"><span>Points par élimination</span><input name="killPts" type="number" step="any" min="0" value="${esc(num(g.killPts, 1))}"></label>
        </div>
        <label class="field"><span>Points de placement (1er, 2e, 3e…)</span><input name="placePts" value="${esc(brPoints(g).join(', '))}"></label>
      </div>

      <div class="grid-3" data-for="duel team">
        <label class="field"><span>Pts victoire</span><input name="winPts" type="number" step="any" value="${esc(p.w)}"></label>
        <label class="field"><span>Pts nul</span><input name="drawPts" type="number" step="any" value="${esc(p.d)}"></label>
        <label class="field"><span>Pts défaite</span><input name="lossPts" type="number" step="any" value="${esc(p.l)}"></label>
      </div>

      <div class="stack team-editor" data-for="team">
        <div class="grid-2">
          <label class="field"><span>Taille des équipes</span><select name="teamSize">${[2, 3, 4, 5, 6].map(n => `<option value="${n}" ${n === Number(g.teamSize || 2) ? 'selected' : ''}>${n}v${n}</option>`).join('')}</select></label>
          <label class="field"><span>Nombre d’équipes</span><select name="nTeams">${Array.from({ length: MAX_TEAMS - 1 }, (_, i) => i + 2).map(n => `<option ${n === nTeams ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
        </div>
        <div class="field"><span>Noms des équipes</span>
          <div class="team-names">${Array.from({ length: MAX_TEAMS }, (_, i) => `<input name="team${i}" maxlength="30" data-team-name="${i}" value="${esc(teamName(i))}">`).join('')}</div>
        </div>
        <div class="field"><span>Composition</span>
          ${players.length ? `<div class="team-assign">${players.map(pl => {
            const cur = teams.findIndex(t => t.members.includes(pl.id));
            return `<label><b>${esc(pl.name)}</b><select name="pt_${esc(pl.id)}"><option value="">— sans équipe</option>${Array.from({ length: MAX_TEAMS }, (_, i) => `<option value="${i}" data-team-opt="${i}" ${cur === i ? 'selected' : ''}>${esc(teamName(i))}</option>`).join('')}</select></label>`;
          }).join('')}</div>` : '<p class="muted small">Aucun joueur inscrit pour le moment.</p>'}
          <small class="muted" data-size-warn></small>
        </div>
      </div>

      <label class="field"><span>Ordre</span><input name="order" type="number" value="${esc(g.order ?? state.data.games.length + 1)}"></label>
      <div class="field">
        <div class="field-head"><span>Règles du jeu</span><button type="button" class="btn btn-ghost btn-sm" data-action="rules-template">✨ Modèle pour ce format</button></div>
        <textarea name="rules" rows="11" placeholder="## Format&#10;- Mode : chacun pour soi&#10;&#10;## Paramètres de la partie&#10;- Objets : activés&#10;&#10;Score à entrer : …">${esc(g.rules || '')}</textarea>
        <small class="muted">Astuce : « ## Titre » crée une section, « - » une liste, « Score à entrer : … » un encadré. Le calcul des points est expliqué automatiquement.</small>
      </div>
      <button class="btn btn-primary btn-block" type="submit">Enregistrer</button>
    </form>`);
  syncGameForm($('#modal form[data-form=game]'));
}

// Affiche les réglages propres au format choisi, et tient les équipes à jour
function syncGameForm(form) {
  if (!form) return;
  const mode = form.mode.value;
  form.querySelectorAll('[data-for]').forEach(el => { el.hidden = !el.dataset.for.split(' ').includes(mode); });
  form.querySelector('[data-hint]').textContent = FORMATS[mode]?.hint || '';
  if (!form.nTeams) return;
  const n = Number(form.nTeams.value);
  form.querySelectorAll('[data-team-name]').forEach(inp => { inp.hidden = Number(inp.dataset.teamName) >= n; });
  form.querySelectorAll('[data-team-opt]').forEach(opt => {
    const i = Number(opt.dataset.teamOpt);
    opt.hidden = opt.disabled = i >= n;
    opt.textContent = form[`team${i}`].value.trim() || `Équipe ${i + 1}`;
  });
  form.querySelectorAll('.team-assign select').forEach(sel => { if (sel.value !== '' && Number(sel.value) >= n) sel.value = ''; });
  // Prévient si une équipe dépasse la taille choisie
  const size = Number(form.teamSize.value);
  const counts = Array(n).fill(0);
  form.querySelectorAll('.team-assign select').forEach(sel => { if (sel.value !== '') counts[Number(sel.value)]++; });
  const over = counts.map((c, i) => (c > size ? form[`team${i}`].value.trim() || `Équipe ${i + 1}` : null)).filter(Boolean);
  form.querySelector('[data-size-warn]').textContent = over.length ? `⚠️ Plus de ${size} joueurs dans : ${over.join(', ')}` : '';
}

function renameModal(uid) {
  const p = state.data.players[uid];
  if (!p) return;
  openModal(`<h2>Renommer</h2>
    <form data-form="rename" class="stack">
      <input type="hidden" name="uid" value="${esc(uid)}">
      <label class="field"><span>Nom</span><input name="name" required maxlength="30" value="${esc(p.name)}"></label>
      <button class="btn btn-primary btn-block" type="submit">Enregistrer</button>
    </form>`);
}

function errMsg(err) {
  const map = {
    'auth/invalid-credential': 'Email ou mot de passe incorrect.',
    'auth/wrong-password': 'Email ou mot de passe incorrect.',
    'auth/user-not-found': 'Aucun compte avec cet email.',
    'auth/email-already-in-use': 'Un compte existe déjà avec cet email.',
    'auth/weak-password': 'Mot de passe trop court (6 caractères minimum).',
    'auth/invalid-email': 'Adresse email invalide.',
    'auth/too-many-requests': 'Trop de tentatives, réessaie dans un moment.',
    'auth/network-request-failed': 'Problème de connexion internet.',
    'permission-denied': 'Action non autorisée.',
  };
  return map[err?.code] || err?.message || 'Une erreur est survenue.';
}

/* ───────────────────────── Actions ───────────────────────── */

function parseScore(raw) {
  const txt = String(raw ?? '').replace(/\s/g, '').replace(',', '.');
  const n = Number(txt);
  if (txt === '' || !Number.isFinite(n)) throw new Error('Entre un nombre valide (ex. 12 ou 18,5).');
  return n;
}

// Liste de points : « 10, 8, 6 », « 10,8,6 » ou « 10 ; 7,5 ; 5 ». Refuse les cas ambigus comme « 10, 2,5 ».
function parsePoints(raw, label) {
  const txt = String(raw ?? '').trim();
  const semi = txt.includes(';');
  if (!semi && /\d,\d/.test(txt) && /\s/.test(txt)) {
    throw new Error(`${label} : pour un nombre à virgule, écris 2.5 ou sépare par des points-virgules (10 ; 2,5).`);
  }
  const list = (semi ? txt.split(';').map(x => x.trim().replace(',', '.')) : txt.split(/[,\s]+/)).filter(Boolean).map(Number);
  if (list.some(n => !Number.isFinite(n))) throw new Error(`${label} : une liste de nombres, ex. 10, 8, 6, 5`);
  return list;
}

const formHandlers = {
  async login(fd) {
    await state.backend.signIn(fd.email.trim(), fd.password);
    closeModal();
    toast('Connecté 👋');
  },
  async signup(fd) {
    const name = fd.name.trim();
    if (!name) throw new Error('Choisis un nom de joueur.');
    await state.backend.signUp(name, fd.email.trim(), fd.password);
    closeModal();
    toast(`Bienvenue ${name} !`);
  },
  async reset(fd) {
    await state.backend.resetPassword(fd.email.trim());
    closeModal();
    toast('Email de réinitialisation envoyé.');
  },
  async profile(fd) {
    const name = fd.name.trim();
    if (!name) throw new Error('Choisis un nom.');
    await state.backend.savePlayer(state.user.uid, { name });
    toast('Profil enregistré');
  },
  async rename(fd) {
    if (fd.uid !== state.user?.uid && !isAdmin()) throw new Error('Action non autorisée.');
    const name = fd.name.trim();
    if (!name) throw new Error('Le nom ne peut pas être vide.');
    await state.backend.savePlayer(fd.uid, { name });
    closeModal();
    toast('Nom mis à jour');
  },
  async score(fd, form) {
    if (!state.user) throw new Error('Connecte-toi d’abord.');
    const g = state.data.games.find(x => x.id === form.dataset.game);
    if (!g) throw new Error('Jeu introuvable.');
    const mode = gameMode(g);
    const key = fd.uid || state.user.uid;
    const extra = {};
    if (key.startsWith('team-')) {
      const t = teamsOf(g).find(x => x.key === key);
      if (!t) throw new Error('Équipe introuvable.');
      if (!isAdmin() && !t.members.includes(state.user.uid)) throw new Error('Tu ne peux modifier que le résultat de ton équipe.');
      extra.teamId = t.id;
    } else if (key !== state.user.uid && !isAdmin()) {
      throw new Error('Tu ne peux modifier que ton propre score.');
    }
    const int = (v, min = 0) => {
      if (v === '' || v == null) return null;
      const n = Number(v);
      if (!Number.isInteger(n) || n < min) throw new Error(`Entre un nombre entier${min ? ` à partir de ${min}` : ' positif'}.`);
      return n;
    };
    let score;
    if (mode === 'chrono') {
      score = parseTime(fd.score);
    } else if (mode === 'br') {
      const games = [];
      for (let i = 0; i < brRounds(g); i++) {
        const place = int(fd[`place${i}`], 1);
        const kills = int(fd[`kills${i}`]);
        if (place == null && kills == null) continue;
        if (place == null) throw new Error(`Partie ${i + 1} : indique ta place.`);
        games.push({ place, kills: kills ?? 0 });
      }
      if (!games.length) throw new Error('Entre au moins une partie.');
      extra.detail = { games };
      score = scoreFromDetail(g, extra.detail);
    } else if (mode === 'duel' || mode === 'team') {
      const d = { w: int(fd.w) ?? 0, d: int(fd.d) ?? 0, l: int(fd.l) ?? 0 };
      if (!d.w && !d.d && !d.l) throw new Error('Entre au moins un match joué.');
      extra.detail = d;
      score = scoreFromDetail(g, d);
    } else {
      score = parseScore(fd.score);
    }
    await state.backend.saveScore(g.id, key, score, extra);
    const who = key.startsWith('team-') ? teamsOf(g).find(x => x.key === key)?.name : state.data.players[key]?.name;
    const mineKey = key === state.user.uid || key === teamOfPlayer(g, state.user.uid)?.key;
    toast(mineKey ? `Score enregistré ✔ (${scoreText(g, { score })})` : `Score de ${who} enregistré ✔`);
  },
  async config(fd) {
    const points = parsePoints(fd.points, 'Points');
    if (!points.length) throw new Error('Points : une liste de nombres, ex. 10, 8, 6, 5');
    await state.backend.saveConfig({ name: fd.name.trim() || DEFAULT_CONFIG.name, points });
    toast('Tournoi mis à jour');
  },
  async game(fd, form) {
    const name = fd.name.trim();
    if (!name) throw new Error('Le jeu doit avoir un nom.');
    const mode = FORMATS[fd.mode] ? fd.mode : 'solo';
    const numOr = (v, d) => { const n = num(String(v ?? '').replace(',', '.'), NaN); return Number.isFinite(n) ? n : d; };
    const game = {
      ...(form.dataset.id ? { id: form.dataset.id } : {}),
      name,
      emoji: fd.emoji.trim() || '🎮',
      mode,
      format: FORMATS[mode].label,
      platform: (fd.platform || '').trim(),
      scoring: mode === 'solo' ? (fd.scoring === 'low' ? 'low' : 'high') : mode === 'chrono' ? 'low' : 'high',
      unit: mode === 'solo' ? (fd.unit || '').trim() : unitOf({ mode }),
      order: Number(fd.order) || 0,
      rules: fd.rules.trim(),
    };
    if (mode === 'br') {
      const placePts = parsePoints(fd.placePts, 'Points de placement');
      Object.assign(game, { rounds: Math.min(6, Math.max(1, Number(fd.rounds) || 1)), killPts: numOr(fd.killPts, 1), placePts: placePts.length ? placePts : DEFAULT_BR_POINTS });
    }
    if (mode === 'duel' || mode === 'team') {
      Object.assign(game, { winPts: numOr(fd.winPts, 3), drawPts: numOr(fd.drawPts, 1), lossPts: numOr(fd.lossPts, 0) });
    }
    if (mode === 'team') {
      const n = Math.min(MAX_TEAMS, Math.max(2, Number(fd.nTeams) || 2));
      const teams = {};
      for (let i = 0; i < n; i++) {
        teams[`t${i + 1}`] = {
          name: (fd[`team${i}`] || '').trim().slice(0, 30) || `Équipe ${i + 1}`,
          members: playerList().filter(pl => fd[`pt_${pl.id}`] === String(i)).map(pl => pl.id),
        };
      }
      Object.assign(game, { teamSize: Number(fd.teamSize) || 2, teams });
    }
    await state.backend.saveGame(game);
    closeModal();
    toast('Jeu enregistré');
  },
  async guest(fd, form) {
    const name = fd.name.trim();
    if (!name) return;
    await state.backend.savePlayer(`invite-${newId()}`, { name, guest: true });
    form.reset();
    toast(`${name} ajouté`);
  },
};

const clickHandlers = {
  nav: el => { location.hash = `#/${SEGMENTS[el.dataset.view]}`; },
  login: el => authModal(el.dataset.mode || 'login'),
  'close-modal': closeModal,
  async logout() { await state.backend.signOut(); location.hash = '#/classement'; toast('Déconnecté'); },
  'rules-template': el => {
    const ta = el.closest('form')?.querySelector('textarea[name=rules]');
    if (!ta) return;
    if (ta.value.trim() && !confirm('Remplacer les règles actuelles par le modèle ?')) return;
    ta.value = RULES_TEMPLATES[el.closest('form').mode?.value] || RULES_TEMPLATES.solo;
    ta.focus();
  },
  'edit-game': el => gameModal(state.data.games.find(g => g.id === el.dataset.id)),
  async 'delete-game'(el) {
    const g = state.data.games.find(x => x.id === el.dataset.id);
    if (!g || !confirm(`Supprimer « ${g.name} » et tous ses scores ?`)) return;
    await state.backend.deleteGame(g.id);
    toast('Jeu supprimé');
  },
  async 'delete-score'(el) {
    if (!confirm('Effacer ce score ?')) return;
    await state.backend.deleteScore(el.dataset.game, el.dataset.uid);
    toast('Score effacé');
  },
  'rename-player': el => renameModal(el.dataset.uid),
  async 'remove-photo'(el) {
    const uid = el.dataset.uid;
    if (uid !== state.user?.uid && !isAdmin()) throw new Error('Action non autorisée.');
    await state.backend.savePlayer(uid, { photo: '' });
    toast('Photo retirée');
  },
  async 'delete-player'(el) {
    const p = state.data.players[el.dataset.uid];
    if (!p || !confirm(`Retirer ${p.name} du tournoi (et tous ses scores) ?`)) return;
    await state.backend.deletePlayer(p.id);
    toast('Joueur retiré');
  },
  async 'send-verify'() {
    await state.backend.sendVerification();
    toast('Email de vérification envoyé (regarde aussi les spams).');
  },
  async 'check-verify'() {
    await state.backend.checkVerification();
    toast('Email vérifié : accès admin activé');
  },
  async 'reset-demo'() {
    if (!confirm('Remettre les données de démonstration ?')) return;
    await state.backend.resetDemo();
    toast('Démo réinitialisée');
  },
};

/* Défilement fluide : la molette glisse avec une inertie douce au lieu de sauter par crans.
   Désactivé sur écran tactile (déjà fluide) et si l'utilisateur préfère réduire les animations. */
const smooth = { target: 0, current: 0, raf: 0, enabled: false };

function smoothStep() {
  smooth.current += (smooth.target - smooth.current) * 0.11;
  if (Math.abs(smooth.target - smooth.current) < 0.5) smooth.current = smooth.target;
  window.scrollTo({ top: smooth.current, behavior: 'instant' });
  smooth.raf = smooth.current === smooth.target ? 0 : requestAnimationFrame(smoothStep);
}

// Défile vers une position (fluide si possible)
function scrollToY(y) {
  const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
  const top = Math.max(0, Math.min(max, y));
  if (!smooth.enabled) { window.scrollTo({ top, behavior: 'smooth' }); return; }
  if (!smooth.raf) smooth.current = window.scrollY;
  smooth.target = top;
  if (!smooth.raf) smooth.raf = requestAnimationFrame(smoothStep);
}

function setupSmoothScroll() {
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const coarse = matchMedia('(pointer: coarse)');
  smooth.enabled = !reduce.matches && !coarse.matches;
  if (!smooth.enabled) return;

  // Une zone qui défile elle-même (fenêtre, liste, zone de texte) garde son défilement normal
  const innerScroller = (el, dy) => {
    for (; el && el !== document.body && el !== document.documentElement; el = el.parentElement) {
      const oy = getComputedStyle(el).overflowY;
      if ((oy === 'auto' || oy === 'scroll') && el.scrollHeight > el.clientHeight + 1) {
        const canMove = dy < 0 ? el.scrollTop > 0 : el.scrollTop + el.clientHeight < el.scrollHeight - 1;
        if (canMove) return el;
      }
    }
    return null;
  };

  window.addEventListener('wheel', e => {
    if (e.ctrlKey || e.defaultPrevented || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    if ($('#modal')?.open || innerScroller(e.target, e.deltaY)) return;
    e.preventDefault();
    const dy = e.deltaMode === 1 ? e.deltaY * 40 : e.deltaMode === 2 ? e.deltaY * window.innerHeight : e.deltaY;
    scrollToY((smooth.raf ? smooth.target : window.scrollY) + dy);
  }, { passive: false });

  // Barre de défilement, clavier, ancre : on se recale sur la position réelle
  window.addEventListener('scroll', () => { if (!smooth.raf) smooth.target = smooth.current = window.scrollY; }, { passive: true });
  ['keydown', 'pointerdown'].forEach(t => window.addEventListener(t, () => {
    if (smooth.raf) { cancelAnimationFrame(smooth.raf); smooth.raf = 0; }
  }, { passive: true }));
}

// Recadre au centre, réduit à 192 px et compresse : ~10-20 Ko, stocké dans le profil
async function photoFromFile(file) {
  if (!file || !file.type.startsWith('image/')) throw new Error('Choisis un fichier image.');
  if (file.size > 20e6) throw new Error('Image trop lourde (20 Mo maximum).');
  let img;
  try {
    img = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Impossible de lire cette image.'));
      el.src = URL.createObjectURL(file);
    });
  }
  const w = img.width, h = img.height, side = Math.min(w, h);
  const size = 192;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, (w - side) / 2, (h - side) / 2, side, side, 0, 0, size, size);
  let url = canvas.toDataURL('image/webp', 0.82);
  if (!url.startsWith('data:image/webp')) url = canvas.toDataURL('image/jpeg', 0.85);
  if (url.length > 190000) throw new Error('Image trop complexe, essaie une autre photo.');
  return url;
}

async function savePhoto(uid, file) {
  if (!state.user) throw new Error('Connecte-toi d’abord.');
  if (uid !== state.user.uid && !isAdmin()) throw new Error('Tu ne peux changer que ta propre photo.');
  const photo = await photoFromFile(file);
  await state.backend.savePlayer(uid, { photo });
  toast(uid === state.user.uid ? 'Photo mise à jour 📷' : `Photo de ${state.data.players[uid]?.name || 'joueur'} mise à jour`);
}

function wireEvents() {
  setupSmoothScroll();

  document.addEventListener('click', async e => {
    const el = e.target.closest('[data-action]');
    if (!el) return;
    if (el.tagName === 'A') e.preventDefault();
    try { await clickHandlers[el.dataset.action]?.(el); } catch (err) { toast(errMsg(err), 'error'); }
  });

  document.addEventListener('submit', async e => {
    const form = e.target.closest('form[data-form]');
    if (!form) return;
    e.preventDefault();
    const fd = Object.fromEntries(new FormData(form));
    const btn = form.querySelector('[type=submit]');
    if (btn) btn.disabled = true;
    formError(form);
    try {
      form.querySelectorAll('[data-dirty]').forEach(el => delete el.dataset.dirty);
      await formHandlers[form.dataset.form](fd, form);
    } catch (err) {
      if (form.closest('#modal')) formError(form, errMsg(err));
      else toast(errMsg(err), 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  document.addEventListener('input', e => {
    if (e.target.closest('#view') && e.target.id) e.target.dataset.dirty = '1';
    const gf = e.target.closest('form[data-form=game]');
    if (gf) syncGameForm(gf);
  });
  document.addEventListener('change', async e => {
    if (e.target.matches?.('[data-photo-input]')) {
      const input = e.target;
      const file = input.files?.[0];
      input.value = '';
      if (file) { try { await savePhoto(input.dataset.uid, file); } catch (err) { toast(errMsg(err), 'error'); } }
      return;
    }
    const gf = e.target.closest('form[data-form=game]');
    if (gf) syncGameForm(gf);
  });

  document.addEventListener('keydown', e => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('label[role=button]')) {
      e.preventDefault();
      e.target.querySelector('input[type=file]')?.click();
    }
  });

  const modal = $('#modal');
  // Ferme seulement si le clic a aussi commencé hors de la fenêtre (pas en sélectionnant du texte)
  let pressedOutside = false;
  modal.addEventListener('pointerdown', e => { pressedOutside = e.target === modal; });
  modal.addEventListener('click', e => { if (e.target === modal && pressedOutside) closeModal(); });

  window.addEventListener('hashchange', () => { parseHash(); render(); scrollToY(0); });

  // Reflet lumineux qui suit la souris sur les surfaces en verre
  document.addEventListener('pointermove', e => {
    const el = e.target.closest?.('.card, .stat, .btn');
    if (!el) return;
    const r = el.getBoundingClientRect();
    el.style.setProperty('--mx', `${e.clientX - r.left}px`);
    el.style.setProperty('--my', `${e.clientY - r.top}px`);
  }, { passive: true });

  // En-tête plus opaque quand on fait défiler
  const chrome = $('.chrome');
  const onScroll = () => chrome.classList.toggle('scrolled', window.scrollY > 10);
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  window.addEventListener('resize', () => moveTabIndicator(true));
  document.fonts?.ready.then(() => moveTabIndicator(true));
}

/* ───────────────────────── Démarrage ───────────────────────── */

async function init() {
  wireEvents();
  parseHash();
  try {
    state.backend = isConfigured ? await createFirebaseBackend() : createLocalBackend();
  } catch (err) {
    console.error(err);
    $('#view').innerHTML = empty('Impossible de se connecter', 'Vérifie la configuration Firebase dans firebase-config.js.');
    return;
  }
  if (state.backend.mode === 'demo') $('#demo-banner').hidden = false;
  state.backend.onAuth(user => { state.user = user; state.authKnown = true; render(); });
  state.backend.subscribe(data => { state.data = data; state.loaded = true; render(); });
}

init();
