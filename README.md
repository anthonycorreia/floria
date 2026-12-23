# Floria — identification de plantes

Web app installable (PWA) : on photographie une plante, Pl@ntNet propose les espèces
probables, et on garde ses trouvailles dans un herbier personnel stocké sur l'appareil.

## Lancer en local

```bash
cp .env.example .env              # puis colle ta clé dans PLANTNET_API_KEY
python3 server.py adduser anthony # crée un compte (le mot de passe est demandé)
python3 server.py                 # http://localhost:8000
```

Clé gratuite (500 identifications/jour) : créer un compte sur https://my.plantnet.org.
Sans clé, le serveur tourne en **mode démo** (réponses fictives, badge « Démo »).

### Comptes

Il n'y a pas d'inscription depuis l'app : les comptes se gèrent sur le serveur.

```bash
python3 server.py adduser <nom>   # créer un compte
python3 server.py passwd <nom>    # changer le mot de passe (déconnecte ses appareils)
python3 server.py deluser <nom>   # supprimer un compte ET ses plantes et photos
python3 server.py users           # lister les comptes
```

- Chaque compte a **ses plantes, photos et rappels** ; les **fiches d'entretien sont communes**.
- Session de 6 mois par appareil (cookie protégé) ; bouton rond en haut à droite pour se déconnecter.
- Mots de passe hachés (scrypt), jamais stockés en clair ; 5 erreurs de suite bloquent la connexion 1 minute.
- À la première connexion sur un appareil, l'herbier et les fiches créés avant les comptes
  dans ce navigateur sont ajoutés au compte, puis effacés du navigateur.

### Tester sur le téléphone
Même Wi-Fi, ouvrir `http://<IP-du-PC>:8000`. L'appareil photo fonctionne.
La géolocalisation et l'installation en app exigent HTTPS : pour ça, utiliser un tunnel
(`cloudflared tunnel --url http://localhost:8000`) ou passer par Capacitor (voir plus bas).

## Installer avec Docker

Sur la machine serveur (Docker et le plugin Compose installés) :

```bash
git clone https://github.com/anthonycorreia/floria.git && cd floria
cp .env.example .env                 # puis colle ta clé dans PLANTNET_API_KEY
docker compose up -d --build         # http://<IP-du-serveur>:8000
docker compose exec -it floria python3 server.py adduser anthony
```

- `.env` est lu au démarrage mais **n'est jamais copié dans l'image**.
- Les données (comptes, plantes, photos, fiches) vivent dans le volume Docker `floria-data`
  et survivent aux mises à jour.
- Mettre à jour : `git pull && docker compose up -d --build`.
- Logs : `docker compose logs -f floria`.
- Les autres commandes de comptes s'utilisent de la même façon :
  `docker compose exec -it floria python3 server.py users`.

Sauvegarder / restaurer les données :

```bash
docker compose cp floria:/app/data ./sauvegarde-data          # sauvegarde
docker compose cp ./sauvegarde-data/. floria:/app/data         # restauration
docker compose exec -u root floria chown -R floria:floria /app/data
docker compose restart floria
```

Pour récupérer les données de l'installation actuelle (dossier `data/`), copie-les dans le
conteneur après le premier démarrage avec la commande de restauration ci-dessus.

Accès depuis Internet : placer un reverse proxy HTTPS (Caddy, Traefik, Nginx Proxy Manager…)
devant le port 8000 plutôt que d'exposer le port directement.

## Structure

| Fichier | Rôle |
|---|---|
| `server.py` | Sert l'app, comptes, relaie `/api/identify` vers Pl@ntNet, enregistre plantes, photos et fiches |
| `web/api.js` | Appels au serveur (session par cookie) |
| `web/app.js` | Interface : identification, fiche plante, herbier, routeur |
| `web/db.js` | Plantes et fiches via le serveur ; reprise des données d'avant les comptes |
| `web/care.js` | Fiches d'entretien rédigées à la main, une par espèce |
| `web/sheets.js` | Onglet Fiches : liste, création, modèle JSON commenté, import / export JSON |
| `web/schedule.js` | Calcul des rappels (arrosage été/hiver, engrais, rempotage, taille), sans interface |
| `web/reminders.js` | Réglage des rappels sur la fiche d'une plante |
| `web/calendar.js` | Onglet Calendrier : vue du mois, tâches du jour, conseil du jour |
| `web/sw.js` | Service worker : l'app s'ouvre hors ligne |
| `web/style.css` | Styles |

Descriptions : résumé Wikipédia FR, récupéré à la volée puis gardé dans l'herbier.

Fiches d'entretien : saisies à la main depuis la fiche plante (exposition, arrosage, toxicité…).
Elles sont rattachées au nom scientifique : toutes les observations d'une même espèce
partagent la même fiche. Elles restent dans le navigateur, comme l'herbier.

### Où sont les données ?

Tout est sur le **serveur**, dans `data/` (à sauvegarder en copiant ce dossier) :

| Fichier | Contenu |
|---|---|
| `data/users.json` | Comptes (mots de passe hachés) |
| `data/sessions.json` | Appareils connectés |
| `data/users/<id>/plants.json` | Herbier et rappels d'un compte |
| `data/users/<id>/photos/` | Photos d'un compte |
| `data/care.json` | Fiches d'entretien (communes) |

Si le serveur est injoignable, les fiches restent lisibles (dernière version reçue) ; le reste demande le serveur.

### Importer des fiches (JSON)

Onglet **Fiches** → Exporter → « Copier le modèle (avec explications) » (ou le télécharger).
Chaque champ est précédé d'un commentaire `//` qui dit quoi mettre et donne un exemple.
Remplir, puis « Coller du JSON » (ou « Importer » pour un fichier `.json`).

- Seul `species` (nom scientifique) est obligatoire.
- Les commentaires `//` et `/* */` et les virgules en trop sont acceptés.
- Plusieurs fiches : les mettre entre `[ ]`, séparées par des virgules.
- Une fiche existante est mise à jour : les champs vides (`""` ou `null`) ne l'effacent pas.
- « Sauvegarde de toutes les fiches (.json) » se réimporte telle quelle.

## Calendrier et rappels

Sur une plante de l'herbier : « Suivre cette plante ». Les valeurs viennent du calendrier
d'entretien de la fiche de l'espèce (sinon valeurs par défaut) et restent modifiables pour
cette plante ; « Reprendre les valeurs de la fiche » les resynchronise.
L'onglet Calendrier affiche les échéances, les retards et le conseil du jour (tiré des fiches).

Les **notifications** arriveront avec l'app mobile : `schedule.js` fournit déjà
`agenda(plantes, du, au)`, qu'il suffira de passer au plugin
`@capacitor/local-notifications` pour programmer les rappels, même app fermée.

## Passer en app mobile (étape suivante)

Avec [Capacitor](https://capacitorjs.com), le dossier `web/` devient une app Android/iOS :

1. Installer Node.js, puis `npm init -y && npm i @capacitor/core @capacitor/cli @capacitor/android`
2. `npx cap init Floria fr.floria.app --web-dir web` puis `npx cap add android`
3. Héberger `server.py` en ligne (Render, Railway, un VPS…) et faire pointer
   `fetch("api/identify")` vers son URL, car l'app ne contient pas le serveur.
4. `npx cap open android` pour compiler dans Android Studio.
