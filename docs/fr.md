# Laval Transit

Les **prochains passages des bus de Laval** en temps réel près de chez vous,
avec les **messages de service** de leurs lignes (détours, arrêts non
desservis), dans Gladys.

All data copyright Societe de transport de Laval.

Intégration non officielle : elle n’est ni affiliée à la Société de transport
de Laval (STL) ni à Umo, ni approuvée par elles. Elle n’affiche aucun logo de
la STL : les conditions d’utilisation des données ouvertes de la STL
réservent ses marques officielles à son autorisation préalable et écrite.

Elle a été essayée sur le vrai flux de la STL, jamais testée dans une vraie
maison : dites-nous sur le forum Gladys comment elle se comporte chez vous.

## Démarrer en 3 étapes

Aucune connaissance technique ni aucun compte : il n’y a **rien à créer,
aucune clé**.

1. **Vérifiez l’adresse de votre maison dans Gladys** : _Paramètres →
   Maisons_. La maison doit avoir une position sur la carte. L’intégration
   s’en sert pour trouver les arrêts proches. La position reste dans votre
   Gladys.
2. **Installez l’intégration** depuis le catalogue, et acceptez l’accès à la
   position de la maison. Ouvrez sa page de configuration et cliquez sur
   **Enregistrer**, sans rien remplir.
3. Ouvrez l’onglet **Découverte** de l’intégration. Les 3 arrêts les plus
   proches de chez vous y sont proposés, avec leur nom et la direction de
   leurs lignes, ex. « Laval – Terminus Cartier Quai: 10 (70 → Métro
   Montmorency) ». Cliquez sur **Ajouter** sur ceux que vous voulez.

C’est tout. Vous avez maintenant les **prochains passages** à chaque arrêt et
les messages de service de leurs lignes.

Le message en haut de la page de configuration vous dit quoi faire ensuite.
Par exemple : « Prêt : 3 arrêts à ajouter. Ouvrez l’onglet Découverte… ».

Les noms des appareils commencent par **Laval –** : faciles à retrouver dans la
liste des appareils de Gladys. Vous pouvez les renommer librement dans
Gladys.

### Afficher les passages sur le tableau de bord

1. Ouvrez le tableau de bord, puis cliquez sur **Modifier**.
2. Ajoutez un widget et choisissez **Passages Laval**.
3. Choisissez l’arrêt, puis enregistrez.

Les passages suivis en temps réel sont en vert. Les horaires prévus portent un
**~** et sont en gris : « ~12 min » veut dire « prévu dans 12 minutes ».

## D’où viennent les passages

- **Bus et messages de service** : les prévisions temps réel de la STL,
  publiées par le flux XML public d’Umo (anciennement NextBus, `a=stl`),
  ouvert, sans clé. La STL renvoie elle-même les développeurs vers ce flux.
  Il se lit **arrêt par arrêt**, et ses conditions permettent **une requête
  toutes les 10 secondes au plus** : l’intégration garde au moins 11
  secondes entre les départs de deux requêtes, pour tous vos arrêts
  ensemble (1 seconde de marge pour le réseau), et attend 11 secondes après
  son démarrage avant la première. Chaque arrêt est lu toutes les 30
  secondes par défaut ; au-delà de deux arrêts, chaque arrêt est lu aussi
  souvent que cet espacement le permet (3 arrêts : toutes les 33 secondes,
  6 arrêts : toutes les 66 secondes), jamais plus vite.
- **Directions et descriptions des arrêts** : Transitous, un service
  communautaire gratuit, interrogé environ une fois par jour et par arrêt (un
  redémarrage de l’intégration redemande).
- **Liste des arrêts** : livrée avec l’intégration, d’après le GTFS statique
  de la STL.

Quand le flux répond par une erreur, est surchargé (HTTP 429, 5xx, ou le flux
lui-même qui demande de réessayer plus tard) ou ne répond pas, l’intégration le
laisse tranquille une minute, puis 2, 4… jusqu’à 6 heures, ou plus longtemps si
le serveur le demande (`Retry-After`, plafonné à 6 heures). Cette pause survit à
un redémarrage de l’intégration. Une lecture ratée ne change rien sur les
appareils ; après environ 3 minutes d’échecs (au moins 3 lectures ratées
d’affilée), ils affichent 999 et une ligne vide, « Pas de données pour
l’instant » dans le résumé et « Messages de service inconnus pour l’instant »,
et la ligne d’état de l’intégration dit quand aura lieu le prochain essai,
jusqu’à la prochaine bonne lecture. Les widgets et les actions de scène le
disent aussi. Une réponse qui n’est pas une liste de passages (une erreur sous
n’importe quelle forme, une réponse vide, une page web) n’est jamais affichée
comme « aucun passage » : elle compte comme une lecture ratée.

La STL et Umo peuvent modifier ou retirer le flux à tout moment. Un flux retiré
(une erreur pour le réseau, une page introuvable : HTTP 404 ou 410) compte comme
une lecture ratée : après environ 3 minutes, 999 et « Pas de données » comme
ci-dessus, pas les dernières valeurs, et la ligne d’état dit que le flux a
peut-être été retiré. L’intégration continue de le lire au rythme permis et
reprend d’elle-même s’il revient.

## Surveiller d’autres arrêts (travail, école…)

Pour un arrêt loin de chez vous :

1. En bas de la page de configuration, cliquez sur **Chercher un arrêt**.
   Tapez une rue, un terminus ou le numéro de l’arrêt, ex. « Terminus
   Cartier » ou « Saint-Hubert Saint-Eusèbe ».
2. La réponse liste les arrêts avec leur numéro et la direction de leurs
   lignes, ex. `47012 — Terminus Cartier Quai: 10 (70 → …)`.
3. Copiez le numéro (`47012`) dans **Arrêts**, enregistrez, puis ajoutez
   l’arrêt dans l’onglet **Découverte**.

Le numéro est celui à cinq positions inscrit sur le panneau de l’arrêt STL.
Chaque quai d’un terminus a son propre numéro (Terminus Cartier Quai: 10 est
`47012`, Quai: 2 est `47002`).

### Pour aller plus loin

Le champ **Arrêts** accepte plusieurs numéros séparés par des virgules, un
filtre de lignes après `@` et un nom après `:`.

| Saisie                    | Signification                           |
| ------------------------- | --------------------------------------- |
| `47012`                   | toutes les lignes qui passent à l’arrêt |
| `47012@70`                | la ligne 70 seulement                   |
| `47012@70\|58`            | les lignes 70 et 58                     |
| `47012@70:Bus du travail` | ligne 70, affichée « Bus du travail »   |
| `46417, 47012@58`         | deux arrêts                             |

Les lignes se nomment par leur numéro, comme sur les panneaux : `2`, `12`,
`144`.

## Ce que contient chaque appareil

**Arrêt :**

- **Prochain passage**, **Passage 2**… : les minutes d’attente. 999 veut dire
  aucun passage à venir, ou pas de données pour l’instant.
- **Ligne du prochain passage**… : la ligne (« 70 », « 12 »).
- **Prochains passages** : un résumé, ex. `70 3 min · 58 11 min`.
- **Messages de service** : les messages que la STL attache aux lignes de
  l’arrêt, avec leurs lignes, ex. `70 : Détour sur des Laurentides…` (500
  caractères au plus, en français comme la STL les écrit) ; « Aucun message
  de service » quand la dernière lecture n’en avait pas ; « Messages de
  service inconnus pour l’instant » quand le flux ne répond plus depuis un
  moment.

La STL n’a pas de ligne de métro à elle : il n’y a pas d’appareil d’état des
lignes.

## Scènes

**Déclencheur :**

- **Passage imminent** : un passage passe sous 1, 2, 3, 5, 10 ou 15 minutes.
  Exemple : « quand le 70 est à 5 minutes, allume la lumière de l’entrée ».

**Action :**

- **Lire les prochains passages** : ex. un message chaque matin « Votre 70
  passe dans {{minutes}} minutes ».

## En cas de problème

| Message ou symptôme                                             | Que faire                                                                                                 |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| « indiquez l’adresse de votre maison »                          | _Paramètres → Maisons_ : placez la maison sur la carte, puis enregistrez à nouveau la configuration.      |
| « Gladys n’a pas partagé la position de votre maison »          | Réinstallez l’intégration en acceptant l’accès à la position, ou tapez des numéros d’arrêt.               |
| Rien dans l’onglet Découverte                                   | Lisez le message de la page de configuration : il dit ce qui manque.                                      |
| « L’arrêt … n’est pas dans la liste des arrêts Laval »          | Vérifiez le numéro sur le panneau. Un tout nouvel arrêt arrive avec la version suivante de l’intégration. |
| « Le flux temps réel Laval n’a pas de prévisions pour l’arrêt » | Vérifiez le numéro ; si tous les arrêts le disent, le flux a peut-être été retiré par la STL ou Umo.      |
| « Laval a mal répondu ces derniers temps : prochain essai… »    | Rien à faire : l’intégration réessaie d’elle-même à ce moment ; les appareils affichent 999.              |
| Un arrêt reste à 999                                            | Aucun passage à venir (la nuit), ou un filtre de lignes qui ne correspond à aucune ligne de l’arrêt.      |
| Les passages se rafraîchissent moins vite que demandé           | Normal au-delà de deux arrêts : une requête toutes les 11 secondes au plus (les conditions demandent 10). |

## Vie privée, données et licences

- La position de la maison ne sert qu’à chercher les arrêts proches, dans la
  liste livrée avec l’intégration : elle n’est envoyée nulle part.
- Temps réel et messages de service : le flux de la STL publié par Umo (le
  « Public XML Feed » d’Umo, anciennement NextBus) : licence gratuite, non
  exclusive, révocable à tout moment, sans assistance, une requête toutes les
  10 secondes au plus, mentions de droit d’auteur conservées : **All data
  copyright Societe de transport de Laval.** Aucun droit sur les marques et
  logos d’Umo.
- Liste des arrêts : le GTFS statique de la STL, que la STL permet
  d’utiliser, de reproduire et de redistribuer selon ses
  [conditions d’utilisation des données ouvertes](https://stlaval.ca/a-propos/diffusion/donnees-ouvertes)
  (droits non exclusifs, limités et révocables ; les données restent la
  propriété de la STL et sont fournies « telles quelles », sans garantie ; la
  STL peut les modifier ou les retirer à tout moment).
- STL et son logo sont des marques de la Société de transport de Laval ;
  cette intégration est non officielle, ni affiliée à la STL ni approuvée par
  elle.
- Directions et descriptions des arrêts : [Transitous](https://transitous.org/sources/),
  un service communautaire gratuit, d’après les données de la STL.
- Code de l’intégration : licence Apache 2.0.
