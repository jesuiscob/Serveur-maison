# Journal de bord

Les étapes, les choix techniques et les problèmes rencontrés pendant la construction
du serveur. Je le tiens à jour pour garder une trace et pouvoir tout réexpliquer.

## Mise en place

- **Système** : installation de Kali Linux sur un ancien PC fixe (2 cœurs, ~3 Go de RAM,
  disque dur Seagate 500 Go).
- **Réseau** : au premier démarrage, la carte Ethernet était détectée mais sans câble
  (`NO-CARRIER`, `state DOWN`). Après branchement, le serveur a reçu une IP par DHCP.
- **Accès à distance** : activation du serveur SSH, puis connexion par clé (ed25519)
  depuis mon PC Windows pour ne plus taper de mot de passe.
- **IP fixe** : réservation d'un bail DHCP statique sur la box (association adresse MAC → IP).
- **Fonctionnement sans écran** : désactivation de la mise en veille, puis débranchement
  de l'écran, du clavier et de la souris.

## Problème : disque monté en lecture seule après une mise à jour

Après la première grosse mise à jour (environ 7 mois de paquets), le serveur a redémarré
avec son système de fichiers **monté en lecture seule**. Conséquences : l'interface
graphique et le réseau ne démarraient plus.

Démarche de diagnostic :

1. `findmnt -no OPTIONS /` → confirmait `ro` (lecture seule).
2. `dmesg | grep -iE "ext4|error"` → **aucune erreur matérielle** sur le disque : la piste
   d'un disque défaillant était écartée.
3. `systemctl --failed` → trois services en échec, mais tous dépendaient du disque en
   écriture : des conséquences, pas la cause.
4. `journalctl -b -p err` → le service qui repasse le disque en écriture au démarrage
   (`systemd-remount-fs`) ne s'était jamais lancé.

Correction : remontage du disque en écriture (`mount -o remount,rw /`), rechargement de
la configuration systemd (`systemctl daemon-reload`), fin de la configuration des paquets
(`dpkg --configure -a`), puis vérification après redémarrage que tout démarrait bien en
écriture. Problème réglé et non réapparu.

**Leçon** : un disque en lecture seule n'est pas forcément un disque mort. Lire les
journaux avant de conclure évite de remplacer du matériel qui marche.

## Problème : le script d'installation s'arrêtait avant Pi-hole

En installant Pi-hole, le script quittait silencieusement juste après la question, sans
rien installer. Cause : la génération du mot de passe utilisait `tr … | head -c 16`.
`head` ferme le tube dès 16 caractères lus, `tr` reçoit alors un signal `SIGPIPE` et
renvoie un code d'échec ; combiné à `set -euo pipefail`, cela faisait quitter tout le
script. Corrigé en générant le mot de passe avec Python, sans tube.

**Leçon** : `set -euo pipefail` est une bonne pratique, mais le motif courant `… | head`
peut le déclencher par erreur à cause de SIGPIPE.

## Choix techniques

- **Pas de ports ouverts sur la box.** L'accès depuis l'extérieur passe par un VPN
  (Tailscale), et seule l'interface web est publiée en HTTPS (Tailscale Funnel). SSH et le
  bureau à distance restent accessibles uniquement par le réseau local ou le VPN.
- **Le panneau tourne directement sur l'hôte, pas dans Docker.** Il doit piloter la
  machine (services systemd, pare-feu, terminal, Fail2ban), ce qu'un conteneur isolé ne
  pourrait pas faire. En revanche, Pi-hole et les machines du labo, eux, sont en conteneurs.
- **Actions sensibles encadrées.** Le panneau tourne avec un utilisateur normal ; redémarrer,
  mettre à jour ou relancer un service passe par un petit script à liste d'actions fermée,
  autorisé via `sudoers`.
- **Le terminal web n'est jamais exposé sur Internet** et demande une reconfirmation du
  mot de passe, car c'est l'accès le plus puissant.

## Évolutions ajoutées ensuite

- **Pare-feu ufw** et **sauvegardes nocturnes** automatiques.
- **Historique de supervision** : mesures stockées en SQLite, graphiques sur 24 h / 7 jours.
- **Mise à jour automatique (CI/CD)** : le serveur récupère le nouveau code depuis GitHub
  (timer nocturne ou bouton), puis redémarre le panneau. Compromis assumé : le déploiement
  automatique fait confiance au dépôt ; il ne concerne que le code du panneau, et les
  changements de structure restent manuels via le script d'installation.

## Idées pour plus tard

- Un vrai nom de domaine.
