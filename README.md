# Floria — identification de plantes

Web app installable (PWA) : on photographie une plante, Pl@ntNet propose les espèces
probables, et on garde ses trouvailles dans un herbier personnel stocké sur l'appareil.

## Lancer en local

```bash
cp .env.example .env      # puis colle ta clé dans PLANTNET_API_KEY
python3 server.py         # http://localhost:8000
```

Clé gratuite (500 identifications/jour) : créer un compte sur https://my.plantnet.org.
Sans clé, le serveur tourne en **mode démo** (réponses fictives, badge « Démo »).

### Tester sur le téléphone
Même Wi-Fi, ouvrir `http://<IP-du-PC>:8000`. L'appareil photo fonctionne.
La géolocalisation et l'installation en app exigent HTTPS : pour ça, utiliser un tunnel
(`cloudflared tunnel --url http://localhost:8000`) ou passer par Capacitor (voir plus bas).

## Structure

| Fichier | Rôle |
|---|---|
| `server.py` | Sert l'app, relaie `/api/identify` vers Pl@ntNet (la clé reste côté serveur), enregistre les fiches |
| `data/care.json` | Fiches d'entretien (créé automatiquement, à sauvegarder) |
| `web/app.js` | Interface : identification, fiche plante, herbier, routeur |
| `web/db.js` | Herbier et fiches d'entretien dans IndexedDB (photos, notes, lieu) |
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

### Où sont les fiches ?

Sur le **serveur**, dans `data/care.json` : tous les appareils qui ouvrent l'app voient les mêmes fiches.
Pour les sauvegarder, copier ce fichier. Si le serveur est injoignable, l'app affiche la dernière
version reçue (lecture seule). L'herbier, les photos et les rappels restent, eux, dans chaque navigateur.

API : `GET /api/care`, `PUT /api/care/<espèce>`, `DELETE /api/care/<espèce>`.
Pas de mot de passe : tout appareil du réseau local qui accède au serveur peut modifier les fiches.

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
