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
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const config = () => ({ ...DEFAULT_CONFIG, ...(state.data.config || {}) });
const sortedGames = () => [...state.data.games].sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.name.localeCompare(b.name));
const playerList = () => Object.values(state.data.players).sort((a, b) => a.name.localeCompare(b.name));
const me = () => (state.user ? state.data.players[state.user.uid] : null);
const isAdmin = () => !!state.user?.isAdmin;
const scoringLabel = g => (g.scoring === 'low' ? 'Le plus petit score gagne' : 'Le plus grand score gagne');
const gameMeta = g => [g.platform && `🎮 ${esc(g.platform)}`, g.format && `🕹️ ${esc(g.format)}`].filter(Boolean);

/* Règles : mise en forme légère pour les jeux vidéo.
   "## Titre" → section avec icône, "- élément" → liste, "Clé : valeur" en liste → clé en gras,
   "**texte**" → gras, "Score à entrer : …" → encadré. */
const RULE_ICONS = [
  [/format|mode|type/i, '🕹️'], [/param|réglage|config|option/i, '⚙️'], [/perso|véhicule|arme|deck|équipe/i, '🧑‍🚀'],
  [/déroul|partie|match|manche|round|course/i, '▶️'], [/interdit|triche|glitch|pénal|sanction/i, '🚫'],
  [/égalit|départag|tie/i, '⚖️'], [/score|résultat|preuve|capture/i, '🏁'], [/matériel|manette|plateforme|console|setup/i, '🎮'],
  [/astuce|conseil|info/i, '💡'],
];
const RULES_TEMPLATE = `## Format
- Mode : chacun pour soi
- Manches : 3 courses, on garde le meilleur résultat

## Paramètres de la partie
- Difficulté : normale
- Objets / bonus : activés
- Personnage : libre

## Déroulement
- Chacun joue sa manche, les autres regardent
- En cas de bug ou de déconnexion, la manche est rejouée

## Interdits
- Pas de pause pendant une manche
- Pas de glitch ni de raccourci hors-piste

## Égalité
- Manche décisive entre les ex aequo

Score à entrer : ton meilleur résultat (prends une capture d'écran comme preuve).`;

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
const scoreOf = (gameId, uid) => state.data.scores.find(s => s.gameId === gameId && s.uid === uid);

/* ───────────────────────── Classements ───────────────────────── */

function pointsFor(rank) {
  const table = config().points || [];
  return rank >= 1 && rank <= table.length ? Number(table[rank - 1]) || 0 : 0;
}

// Classement d'un jeu : tri selon le sens du score, ex æquo = même place
function rankGame(game) {
  const players = state.data.players;
  const entries = state.data.scores
    .filter(s => s.gameId === game.id && players[s.uid] && Number.isFinite(Number(s.score)) && s.score !== null && s.score !== '')
    .map(s => ({ uid: s.uid, name: players[s.uid].name, score: Number(s.score) }));
  const dir = game.scoring === 'low' ? 1 : -1;
  entries.sort((a, b) => dir * (a.score - b.score) || a.name.localeCompare(b.name));
  entries.forEach((e, i) => {
    e.rank = i > 0 && entries[i - 1].score === e.score ? entries[i - 1].rank : i + 1;
    e.points = pointsFor(e.rank);
  });
  return entries;
}

// Classement général : somme des points ; départage au nombre de 1res places, puis 2es, etc.
function rankGeneral() {
  const rows = {};
  for (const p of playerList()) rows[p.id] = { uid: p.id, name: p.name, points: 0, played: 0, perGame: {}, places: [] };
  for (const g of sortedGames()) {
    for (const e of rankGame(g)) {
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

function gameStatus(count) {
  const n = playerList().length;
  if (!count) return { label: 'À venir', cls: 'todo' };
  if (n && count >= n) return { label: 'Terminé', cls: 'done' };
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
      const emit = () => cb({ ...data });
      const onErr = err => toast(errMsg(err), 'error');
      F.onSnapshot(F.doc(db, 'config', 'tournament'), s => { data.config = s.exists() ? s.data() : null; emit(); }, onErr);
      F.onSnapshot(F.collection(db, 'games'), q => { data.games = q.docs.map(d => ({ id: d.id, ...d.data() })); emit(); }, onErr);
      F.onSnapshot(F.collection(db, 'players'), q => { data.players = Object.fromEntries(q.docs.map(d => [d.id, { id: d.id, ...d.data() }])); emit(); }, onErr);
      F.onSnapshot(F.collection(db, 'scores'), q => { data.scores = q.docs.map(d => ({ id: d.id, ...d.data() })); emit(); }, onErr);
    },
    onAuth(cb) {
      A.onAuthStateChanged(auth, u => cb(u ? { uid: u.uid, email: u.email, isAdmin: admins.includes(lc(u.email)) } : null));
    },
    signIn: (email, password) => A.signInWithEmailAndPassword(auth, email, password),
    async signUp(name, email, password) {
      const cred = await A.createUserWithEmailAndPassword(auth, email, password);
      await F.setDoc(F.doc(db, 'players', cred.user.uid), { name, createdAt: Date.now() });
    },
    signOut: () => A.signOut(auth),
    resetPassword: email => A.sendPasswordResetEmail(auth, email),
    saveScore: (gameId, uid, score) => F.setDoc(F.doc(db, 'scores', `${gameId}_${uid}`), { gameId, uid, score, updatedAt: Date.now() }),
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
  const KEY = 'tournoi-demo-v1';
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
    async saveScore(gameId, u, score) {
      const id = `${gameId}_${u}`;
      data.scores = data.scores.filter(s => s.id !== id);
      data.scores.push({ id, gameId, uid: u, score, updatedAt: Date.now() });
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
    { id: 'g1', order: 1, name: 'Mario Kart 8 Deluxe', emoji: '🏎️', scoring: 'high', unit: 'pts',
      platform: 'Switch', format: 'Chacun pour soi',
      rules: "## Format\n- Mode : Grand Prix 150cc, 4 courses\n- Tout le monde court en même temps\n\n## Paramètres de la partie\n- Objets : normaux\n- CPU : aucun\n- Pilote et kart : libres\n\n## Interdits\n- Pas de pause pendant une course\n\nScore à entrer : ton total de points à la fin du Grand Prix." },
    { id: 'g2', order: 2, name: 'Tetris 99', emoji: '🧱', scoring: 'low', unit: 'place',
      platform: 'Switch', format: 'Battle royale',
      rules: "## Format\n- 3 parties en ligne, on garde la **meilleure** place\n\n## Déroulement\n- Chacun lance sa partie au même moment\n- Capture d'écran obligatoire à la fin\n\n## Égalité\n- Le meilleur nombre de K.O. départage\n\nScore à entrer : ta meilleure place (1 = gagné). Le plus petit gagne !" },
    { id: 'g3', order: 3, name: 'Rocket League', emoji: '⚽', scoring: 'high', unit: 'buts',
      platform: 'PC / PS5', format: '1 contre 1',
      rules: "## Format\n- Matchs de 5 minutes, chacun affronte tous les autres\n\n## Paramètres de la partie\n- Terrain : DFH Stadium\n- Mutateurs : aucun\n\n## Égalité\n- But en or en prolongation\n\nScore à entrer : le total de buts marqués sur tous tes matchs." },
    { id: 'g4', order: 4, name: 'Trackmania', emoji: '⏱️', scoring: 'low', unit: 's',
      platform: 'PC', format: 'Contre-la-montre',
      rules: "## Format\n- 10 minutes d'essais libres sur la piste du jour\n\n## Interdits\n- Pas de coupe de circuit\n\nScore à entrer : ton meilleur temps en secondes (ex. 48,215)." },
  ];
  const raw = {
    g1: { p0: 52, p1: 39, p2: 58, p3: 39, p4: 27 },
    g2: { p0: 3, p1: 1, p2: 7, p4: 12 },
    g3: { p1: 9, p3: 6 },
  };
  const scores = [];
  for (const [gameId, byPlayer] of Object.entries(raw)) {
    for (const [uid, score] of Object.entries(byPlayer)) scores.push({ id: `${gameId}_${uid}`, gameId, uid, score, updatedAt: Date.now() });
  }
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
    <div class="step ${rankCls(r.rank)} slot-${slot} ${r.uid === state.user?.uid ? 'is-me' : ''}">
      <div class="who">
        ${r.rank === 1 ? '<span class="crown">👑</span>' : ''}
        <span class="avatar">${esc(initials(r.name))}</span>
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
  const done = games.filter(g => rankGame(g).length >= players.length).length;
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
              return `<td class="col-game">${e ? `<span class="pos ${rankCls(e.rank)}" title="${fmt(e.score)} ${esc(g.unit || '')} · ${e.points} pts">${ordinal(e.rank)}</span>` : '<span class="pos none">–</span>'}</td>`;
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
        <span class="avatar big">${esc(initials(r.name))}</span>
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
        const tip = e ? `${g.name} · ${fmt(e.score)} ${g.unit || ''}` : `${g.name} · pas encore joué`;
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
    const st = gameStatus(entries.length);
    const leader = entries[0];
    const mine = entries.find(e => e.uid === state.user?.uid);
    return `<a class="card game-card" href="#/jeux/${encodeURIComponent(g.id)}">
      <div class="game-card-top"><span class="emoji">${esc(g.emoji || '🎮')}</span><span class="chip ${st.cls}">${st.label}</span></div>
      <h3>${esc(g.name)}</h3>
      ${gameMeta(g).length ? `<p class="game-meta">${gameMeta(g).map(t => `<span>${t}</span>`).join('')}</p>` : ''}
      <p class="muted small">${scoringLabel(g)}</p>
      <div class="game-card-foot">
        <span>${leader ? `🥇 <b>${esc(leader.name)}</b> · ${fmt(leader.score)} ${esc(g.unit || '')}` : '<span class="muted">Pas encore de score</span>'}</span>
        ${mine ? `<span class="pos ${rankCls(mine.rank)}">${ordinal(mine.rank)}</span>` : ''}
      </div>
      <div class="mini-progress"><i style="width:${playerList().length ? (entries.length / playerList().length) * 100 : 0}%"></i></div>
      <small class="muted">${entries.length}/${playerList().length} scores</small>
    </a>`;
  }).join('')}</section>`;
}

function scoreForm(g, uid, current, label = 'Ton score') {
  const val = current ?? '';
  return `<form class="score-form" data-form="score" data-game="${esc(g.id)}">
    <input type="hidden" name="uid" value="${esc(uid)}">
    <label class="field"><span>${label}</span>
      <div class="input-unit">
        <input id="score-${esc(g.id)}-${esc(uid)}" name="score" type="text" inputmode="decimal" autocomplete="off" value="${esc(String(val).replace('.', ','))}" placeholder="ex. 12" required>
        ${g.unit ? `<em>${esc(g.unit)}</em>` : ''}
      </div>
    </label>
    <div class="row">
      <button class="btn btn-primary" type="submit">${current != null ? 'Mettre à jour' : 'Enregistrer'}</button>
      ${current != null ? `<button type="button" class="btn btn-ghost" data-action="delete-score" data-game="${esc(g.id)}" data-uid="${esc(uid)}">Effacer</button>` : ''}
    </div>
  </form>`;
}

function viewGame(id) {
  const g = state.data.games.find(x => x.id === id);
  if (!g) return empty('Jeu introuvable', 'Il a peut-être été supprimé.', '<a class="btn btn-ghost" href="#/jeux">← Tous les jeux</a>');
  const entries = rankGame(g);
  const st = gameStatus(entries.length);
  const waiting = playerList().filter(p => !entries.some(e => e.uid === p.id));
  const mine = state.user && scoreOf(g.id, state.user.uid);

  let scoreCard;
  if (!state.user) {
    scoreCard = `<p class="muted">Connecte-toi pour entrer ton score.</p><button class="btn btn-primary" data-action="login">Se connecter</button>`;
  } else if (!me()) {
    scoreCard = `<p class="muted">Crée d’abord ton profil joueur.</p><a class="btn btn-primary" href="#/moi">Créer mon profil</a>`;
  } else {
    scoreCard = scoreForm(g, state.user.uid, mine?.score);
  }

  const adminCard = isAdmin() && playerList().length ? `
    <section class="card">
      <h3>Saisie organisateur</h3>
      <p class="muted small">Entrer ou corriger le score de n’importe quel joueur.</p>
      <form class="score-form" data-form="score" data-game="${esc(g.id)}">
        <label class="field"><span>Joueur</span>
          <select id="admin-player-${esc(g.id)}" name="uid">${playerList().map(p => {
            const s = scoreOf(g.id, p.id);
            return `<option value="${esc(p.id)}">${esc(p.name)}${s ? ` (${fmt(s.score)})` : ''}</option>`;
          }).join('')}</select>
        </label>
        <label class="field"><span>Score</span>
          <div class="input-unit"><input id="admin-score-${esc(g.id)}" name="score" type="text" inputmode="decimal" autocomplete="off" required>${g.unit ? `<em>${esc(g.unit)}</em>` : ''}</div>
        </label>
        <div class="row"><button class="btn btn-primary" type="submit">Enregistrer</button>
        <button type="button" class="btn btn-ghost" data-action="edit-game" data-id="${esc(g.id)}">Modifier le jeu</button></div>
      </form>
    </section>` : '';

  return `
  <a class="back" href="#/jeux">← Tous les jeux</a>
  <section class="game-hero card">
    <span class="emoji big">${esc(g.emoji || '🎮')}</span>
    <div>
      <h2>${esc(g.name)}</h2>
      <p class="muted">${scoringLabel(g)}${g.unit ? ` · en ${esc(g.unit)}` : ''}</p>
    </div>
    <span class="chip ${st.cls}">${st.label}</span>
  </section>

  <div class="game-layout">
    <div class="stack">
      ${entries.length ? `<section class="card podium-card">${podium(entries, e => `${fmt(e.score)} ${esc(g.unit || '')}`)}</section>` : ''}
      <section class="card">
        <h3 class="section-title">Classement du jeu</h3>
        ${entries.length ? `<div class="table-wrap"><table class="rank-table">
          <thead><tr><th class="col-rank">#</th><th>Joueur</th><th class="num">Score</th><th class="num">Points</th></tr></thead>
          <tbody>${entries.map(e => `<tr class="${rankCls(e.rank)} ${e.uid === state.user?.uid ? 'is-me' : ''}">
            <td class="col-rank"><span class="rank-badge ${rankCls(e.rank)}">${medal(e.rank)}</span></td>
            <td class="name">${esc(e.name)}${e.uid === state.user?.uid ? ' <em class="you">toi</em>' : ''}</td>
            <td class="num">${fmt(e.score)} <small class="muted">${esc(g.unit || '')}</small></td>
            <td class="num"><b>+${e.points}</b></td>
          </tr>`).join('')}</tbody></table></div>` : '<p class="muted">Aucun score pour le moment. Sois le premier !</p>'}
        ${waiting.length ? `<p class="waiting"><span class="muted">En attente :</span> ${waiting.map(p => `<span class="tag">${esc(p.name)}</span>`).join(' ')}</p>` : ''}
      </section>
    </div>
    <div class="stack">
      <section class="card highlight"><h3>Mon score</h3>${scoreCard}</section>
      <section class="card rules-card">
        <h3>🎮 Règles du jeu</h3>
        <div class="rules-facts">
          ${g.platform ? `<div><small>Plateforme</small><b>${esc(g.platform)}</b></div>` : ''}
          ${g.format ? `<div><small>Format</small><b>${esc(g.format)}</b></div>` : ''}
          <div><small>Victoire</small><b>${g.scoring === 'low' ? 'Plus petit score' : 'Plus grand score'}</b></div>
          ${g.unit ? `<div><small>Unité</small><b>${esc(g.unit)}</b></div>` : ''}
        </div>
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
    <span class="avatar big">${esc(initials(p.name))}</span>
    <div class="grow">
      <h2>${esc(p.name)}</h2>
      <p class="muted">${general && general.played ? `<b class="pos ${rankCls(general.rank)}">${ordinal(general.rank)}</b> au général · ${fmt(general.points)} pts · ` : ''}${general?.played || 0}/${games.length} jeux joués</p>
    </div>
    <button class="btn btn-ghost" data-action="rename-player" data-uid="${esc(p.id)}">Modifier mon nom</button>
  </section>
  ${games.length ? `<section class="my-games">${games.map(g => {
    const e = rankGame(g).find(x => x.uid === p.id);
    const s = scoreOf(g.id, p.id);
    return `<article class="card my-game">
      <header><span class="emoji">${esc(g.emoji || '🎮')}</span><div class="grow"><h3><a href="#/jeux/${encodeURIComponent(g.id)}">${esc(g.name)}</a></h3><p class="muted small">${scoringLabel(g)}</p></div>
      ${e ? `<span class="pos ${rankCls(e.rank)}">${ordinal(e.rank)}</span>` : ''}</header>
      ${scoreForm(g, p.id, s?.score)}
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
      <div class="grow"><b>${esc(g.name)}</b><br><small class="muted">${scoringLabel(g)} · ${rankGame(g).length} score(s)</small></div>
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
      <span class="avatar">${esc(initials(p.name))}</span>
      <div class="grow"><b>${esc(p.name)}</b> ${p.guest ? '<span class="tag">invité</span>' : ''}</div>
      <button class="btn btn-ghost btn-sm" data-action="rename-player" data-uid="${esc(p.id)}">Renommer</button>
      <button class="btn btn-danger btn-sm" data-action="delete-player" data-uid="${esc(p.id)}">Supprimer</button>
    </div>`).join('') || '<p class="muted">Aucun joueur.</p>'}
  </section>`;
}

/* ───────────────────────── Rendu ───────────────────────── */

function renderUser() {
  const el = $('#user-area');
  if (!state.user) {
    el.innerHTML = '<button class="btn btn-primary" data-action="login">Se connecter</button>';
  } else {
    const name = me()?.name || state.user.email;
    el.innerHTML = `<a class="user-chip" href="#/moi" title="${esc(name)}"><span class="avatar sm">${esc(initials(name))}</span><span class="uname">${esc(name)}</span>${isAdmin() ? '<em>admin</em>' : ''}</a>
      <button class="btn btn-ghost btn-sm" data-action="logout" title="Déconnexion" aria-label="Déconnexion"><span class="logout-icon" aria-hidden="true">⏻</span><span class="lbl">Déconnexion</span></button>`;
  }
}

// Conserve ce que l'utilisateur est en train de taper quand les données changent en direct
function render() {
  if (state.authKnown && ((state.view === 'me' && !state.user) || (state.view === 'admin' && !isAdmin()))) state.view = 'general';

  const cfg = config();
  document.title = cfg.name;
  $('#tournament-name').textContent = cfg.name;
  renderUser();
  document.querySelectorAll('.tabs button').forEach(b => {
    b.hidden = ('auth' in b.dataset && !state.user) || ('admin' in b.dataset && !isAdmin());
    b.classList.toggle('active', b.dataset.view === state.view);
  });
  moveTabIndicator();
  if (!state.loaded) return;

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
  openModal(`<h2>${g.id ? 'Modifier le jeu' : 'Nouveau jeu'}</h2>
    <form data-form="game" data-id="${esc(g.id || '')}" class="stack">
      <div class="grid-name">
        <label class="field"><span>Emoji</span><input name="emoji" maxlength="8" value="${esc(g.emoji || '🎮')}"></label>
        <label class="field"><span>Nom du jeu</span><input name="name" required maxlength="40" value="${esc(g.name || '')}"></label>
      </div>
      <div class="grid-3">
        <label class="field"><span>Qui gagne ?</span>
          <select name="scoring">
            <option value="high" ${g.scoring !== 'low' ? 'selected' : ''}>Plus grand score</option>
            <option value="low" ${g.scoring === 'low' ? 'selected' : ''}>Plus petit score</option>
          </select></label>
        <label class="field"><span>Unité</span><input name="unit" maxlength="12" placeholder="pts, s, place, buts…" value="${esc(g.unit || '')}"></label>
        <label class="field"><span>Ordre</span><input name="order" type="number" value="${esc(g.order ?? state.data.games.length + 1)}"></label>
      </div>
      <div class="grid-2">
        <label class="field"><span>Plateforme</span><input name="platform" maxlength="30" list="dl-platforms" placeholder="Switch, PS5, PC…" value="${esc(g.platform || '')}"></label>
        <label class="field"><span>Format</span><input name="format" maxlength="30" list="dl-formats" placeholder="1 contre 1, chacun pour soi…" value="${esc(g.format || '')}"></label>
      </div>
      <datalist id="dl-platforms">${['Switch', 'PS5', 'Xbox Series', 'PC', 'Mobile', 'Rétro'].map(v => `<option value="${v}">`).join('')}</datalist>
      <datalist id="dl-formats">${['1 contre 1', 'Chacun pour soi', 'En équipes', 'Contre-la-montre', 'Score attack', 'Battle royale', 'Coopération'].map(v => `<option value="${v}">`).join('')}</datalist>
      <div class="field">
        <div class="field-head"><span>Règles du jeu</span><button type="button" class="btn btn-ghost btn-sm" data-action="rules-template">✨ Modèle jeu vidéo</button></div>
        <textarea name="rules" rows="11" placeholder="## Format&#10;- Mode : chacun pour soi&#10;&#10;## Paramètres de la partie&#10;- Objets : activés&#10;&#10;Score à entrer : …">${esc(g.rules || '')}</textarea>
        <small class="muted">Astuce : « ## Titre » crée une section, « - » une liste, « Score à entrer : … » un encadré.</small>
      </div>
      <button class="btn btn-primary btn-block" type="submit">Enregistrer</button>
    </form>`);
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
    const uid = fd.uid || state.user.uid;
    if (uid !== state.user.uid && !isAdmin()) throw new Error('Tu ne peux modifier que ton propre score.');
    const score = parseScore(fd.score);
    await state.backend.saveScore(form.dataset.game, uid, score);
    const name = state.data.players[uid]?.name;
    toast(uid === state.user.uid ? 'Score enregistré ✔' : `Score de ${name} enregistré ✔`);
  },
  async config(fd) {
    const points = fd.points.split(/[,;\s]+/).filter(Boolean).map(Number);
    if (!points.length || points.some(p => !Number.isFinite(p))) throw new Error('Points : une liste de nombres, ex. 10, 8, 6, 5');
    await state.backend.saveConfig({ name: fd.name.trim() || DEFAULT_CONFIG.name, points });
    toast('Tournoi mis à jour');
  },
  async game(fd, form) {
    const name = fd.name.trim();
    if (!name) throw new Error('Le jeu doit avoir un nom.');
    await state.backend.saveGame({
      ...(form.dataset.id ? { id: form.dataset.id } : {}),
      name,
      emoji: fd.emoji.trim() || '🎮',
      scoring: fd.scoring === 'low' ? 'low' : 'high',
      unit: fd.unit.trim(),
      order: Number(fd.order) || 0,
      platform: (fd.platform || '').trim(),
      format: (fd.format || '').trim(),
      rules: fd.rules.trim(),
    });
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
    ta.value = RULES_TEMPLATE;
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
  async 'delete-player'(el) {
    const p = state.data.players[el.dataset.uid];
    if (!p || !confirm(`Retirer ${p.name} du tournoi (et tous ses scores) ?`)) return;
    await state.backend.deletePlayer(p.id);
    toast('Joueur retiré');
  },
  async 'reset-demo'() {
    if (!confirm('Remettre les données de démonstration ?')) return;
    await state.backend.resetDemo();
    toast('Démo réinitialisée');
  },
};

function wireEvents() {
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
    try {
      form.querySelectorAll('[data-dirty]').forEach(el => delete el.dataset.dirty);
      await formHandlers[form.dataset.form](fd, form);
    } catch (err) {
      toast(errMsg(err), 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  document.addEventListener('input', e => {
    if (e.target.closest('#view') && e.target.id) e.target.dataset.dirty = '1';
  });

  const modal = $('#modal');
  modal.addEventListener('click', e => { if (e.target === modal) closeModal(); });

  window.addEventListener('hashchange', () => { parseHash(); render(); window.scrollTo({ top: 0, behavior: 'smooth' }); });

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
