# 🏆 Tournoi entre amis

Site pour suivre un tournoi entre amis :

- **Classement général**, avec le podium et la place de chaque joueur dans chaque jeu
- **Une page par jeu** : règles, classement du jeu, podium et joueurs qui n'ont pas encore joué
- **Comptes joueurs** : chacun se connecte et entre ou met à jour son score
- **Admin** (organisateur) : crée les jeux, écrit les règles, choisit le barème de points, ajoute des joueurs sans compte et corrige n'importe quel score
- Tout se met à jour **en direct** sur l'écran de tout le monde

Calcul des points : dans chaque jeu, chaque place rapporte des points (par défaut `10, 8, 6, 5, 4, 3, 2, 1`, modifiable dans Admin). Le classement général fait la somme. En cas d'égalité, le joueur qui a le plus de 1res places passe devant, puis celui qui a le plus de 2es places, etc.

---

## Essayer tout de suite (mode démo)

Sans configuration, le site tourne en **mode démo** : les données restent dans ton navigateur.
Lance un petit serveur dans ce dossier, puis ouvre l'adresse indiquée :

```bash
python -m http.server 8000
# puis ouvre http://localhost:8000
```

Connecte-toi avec `alex@demo.fr` (n'importe quel mot de passe).

> Ouvrir directement `index.html` en double-cliquant ne marche pas (les modules JavaScript ont besoin d'un serveur).

---

## Mise en ligne (≈ 10 minutes, gratuit)

GitHub Pages héberge seulement des pages fixes. Les comptes et les scores sont donc stockés sur **Firebase** (Google), qui est gratuit à cette échelle.

### 1. Créer le projet Firebase
1. Va sur <https://console.firebase.google.com>, puis **Ajouter un projet** (tu peux désactiver Google Analytics).
2. Ouvre **Build > Authentication > Commencer**. Dans l'onglet **Sign-in method**, active **E-mail/Mot de passe**.
3. Ouvre **Build > Firestore Database > Créer une base de données**. Choisis la région `europe-west`, puis le **mode production**.
4. Ouvre **Paramètres du projet** (roue dentée) **> Vos applications**, puis clique sur l'icône **Web `</>`**. Donne un nom et **ne coche pas** Hosting. Copie l'objet `firebaseConfig` affiché.

### 2. Configurer le site
1. Dans `firebase-config.js`, remplace `FIREBASE_CONFIG` par l'objet copié.
2. Toujours dans `firebase-config.js`, mets **ton email** dans `ADMIN_EMAILS`. C'est l'email avec lequel tu créeras ton compte sur le site.
3. Ouvre `firestore.rules` et remplace `ton.email@exemple.com` par le même email.
4. Dans Firebase, va dans **Firestore Database > Règles**, colle tout le contenu de `firestore.rules`, puis clique sur **Publier**.

### 3. Publier sur GitHub Pages
1. Crée un dépôt sur GitHub (ex. `tournoi`) et envoie-y les fichiers de ce dossier :
   ```bash
   git init
   git add .
   git commit -m "Site du tournoi"
   git branch -M main
   git remote add origin https://github.com/TON-PSEUDO/tournoi.git
   git push -u origin main
   ```
2. Sur GitHub, va dans **Settings > Pages**. Choisis **Deploy from a branch**, puis la branche `main` et le dossier `/ (root)`. Enregistre.
3. Après une minute, le site est en ligne à `https://TON-PSEUDO.github.io/tournoi/`.
4. Dans Firebase, va dans **Authentication > Settings > Domaines autorisés**, puis **Ajouter un domaine** : `TON-PSEUDO.github.io`.

### 4. Lancer le tournoi
1. Ouvre le site et **crée ton compte** avec l'email admin. Clique sur **Recevoir l'email**, ouvre le lien reçu, puis clique sur **J'ai cliqué sur le lien** : l'onglet **Admin** apparaît. Ne valide jamais un email de vérification que tu n'as pas demandé.
2. Dans Admin, donne un nom au tournoi, ajoute les jeux (emoji, nom, sens du score, unité, règles) et règle le barème de points.
3. Envoie le lien à tes amis : chacun crée son compte puis entre ses scores dans **Mes scores** ou sur la page du jeu.

> La clé `apiKey` de Firebase est visible dans le code. C'est normal et sans danger : la sécurité est assurée par les règles Firestore. Elles autorisent chaque joueur à modifier **uniquement son propre score**, et seul l'admin peut modifier les jeux et les scores des autres.

---

## Fichiers

| Fichier | Rôle |
|---|---|
| `index.html` | Structure de la page |
| `style.css` | Apparence |
| `app.js` | Logique : classements, connexion, saisie des scores |
| `firebase-config.js` | **À remplir** : clés Firebase et email(s) admin |
| `firestore.rules` | **À coller dans Firebase** : qui a le droit de modifier quoi |
