# Devine sur le front

Jeu de devinettes façon Heads Up, autonome et prêt à publier sur GitHub Pages.

## Lancer le jeu

- **Localement :** ouvre `index.html` dans un navigateur récent.
- **GitHub Pages :** dépose les cinq fichiers à la racine du dépôt, puis active GitHub Pages sur la branche et le dossier souhaités.
- Aucun serveur, CDN, framework, paquet npm ou étape de compilation n'est nécessaire.

> Pour les capteurs de mouvement, les navigateurs mobiles exigent généralement un contexte sécurisé (HTTPS). GitHub Pages fournit HTTPS. Sur iPhone/iPad, ouvre le site dans Safari et autorise le mouvement et l'orientation lorsque le navigateur le demande.

## Jouer

1. Choisis un catalogue et appuie sur **Commencer**.
2. Place le téléphone en paysage, écran tourné vers les autres joueurs.
3. Les autres joueurs font deviner le mot affiché.
4. Incline le téléphone vers le bas pour valider (+1) ou vers le haut pour passer.
5. Le téléphone doit revenir près de sa position neutre avant qu'un nouveau geste soit pris en compte.
6. La manche dure 60 secondes.

Sur ordinateur ou sans capteur, utilise les boutons **Trouvé / Passer** ou les flèches bas/haut du clavier.

## Ajouter un catalogue

Dans `catalogues.js`, ajoute une propriété à `window.CATALOGUES` avec :
- `label` : le nom affiché dans le menu ;
- `words` : un tableau de mots ou expressions.

Le jeu mélange les mots au début de la manche. Il ne répète pas un mot avant d'avoir parcouru tout le catalogue ; si la manche dure assez longtemps, un nouveau cycle mélangé commence.

## Compatibilité et limites

- Utilise `DeviceOrientationEvent`, avec demande d'autorisation iOS au clic sur **Commencer** lorsque nécessaire.
- La position neutre est calibrée au démarrage de la manche.
- Seuil de déclenchement : 38° ; retour à moins de 13° pour réarmer ; anti-rebond de 260 ms.
- Le mode paysage est recommandé et un avertissement s'affiche pendant la manche si l'écran est en portrait.
- Plein écran, verrouillage paysage, Wake Lock, vibrations et WebAudio sont activés lorsqu'ils sont pris en charge ; ils restent facultatifs.
- Selon le modèle du téléphone, le navigateur et la façon de tenir l'appareil, le sens physique de l'inclinaison peut varier. Le mode tactile reste disponible en secours.
- L'accès capteur et le plein écran peuvent être limités lorsque le fichier est ouvert directement (`file://`) ; pour un vrai test mobile, publie sur HTTPS.

## Fichiers

- `index.html` : structure et écrans.
- `style.css` : mise en page responsive et animations.
- `app.js` : manche, capteurs, commandes de secours, sons et résultats.
- `catalogues.js` : listes de mots extensibles.
- `README.md` : ce guide.
