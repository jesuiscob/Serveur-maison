# 🖥️ Serveur maison

Un vieux PC qui dormait dans un coin, transformé en **serveur Linux accessible de partout**,
avec son propre **panneau de gestion web** au style terminal.

![Linux](https://img.shields.io/badge/Linux-Kali-557C94?logo=linux&logoColor=white)
![Python](https://img.shields.io/badge/Python-Flask-3776AB?logo=python&logoColor=white)
![Docker](https://img.shields.io/badge/Docker-Pi--hole%20%7C%20Labo-2496ED?logo=docker&logoColor=white)
![Tailscale](https://img.shields.io/badge/VPN-Tailscale-242424?logo=tailscale&logoColor=white)
![Sécurité](https://img.shields.io/badge/Sécurité-Fail2ban%20%7C%20ufw-4ade80)

Projet personnel réalisé pendant ma première année de BTS CIEL (option A : informatique et
réseaux). Le détail des étapes et des problèmes résolus est dans le [journal de bord](JOURNAL.md).

![Tableau de bord](docs/tableau-de-bord.png)

## Architecture

![Architecture](docs/architecture.png)

---

## Ce que j'ai mis en place

| Domaine | Réalisation |
|---|---|
| **Système** | Installation de Kali Linux sur un ancien PC fixe, mises à jour, désactivation de la mise en veille, fonctionnement sans écran ni clavier |
| **Accès à distance** | SSH avec authentification par clé (ed25519) depuis Windows, bureau à distance graphique (xrdp / RDP) depuis PC et iPhone |
| **Réseau local** | Adresse IP fixe grâce à un bail DHCP statique sur la box |
| **Accès depuis l'extérieur** | VPN maillé avec Tailscale, sans ouvrir de port sur la box |
| **Publication web** | Panneau accessible en HTTPS depuis Internet via Tailscale Funnel |
| **Services** | Panneau lancé automatiquement au démarrage grâce à un service systemd |
| **Pare-feu** | ufw configuré pour n'autoriser que les services utiles et bloquer le reste |
| **Sauvegardes** | Sauvegarde automatique chaque nuit (timer systemd), 7 versions conservées, téléchargeables depuis le panneau |

## Le panneau de gestion

Une application web (Python / Flask) qui s'installe sur le serveur et s'utilise depuis
un navigateur. Sur iPhone, on peut l'ajouter à l'écran d'accueil comme une vraie application.

- **Tableau de bord** : processeur, mémoire, disque, température, débit réseau et processus les plus actifs en temps réel, plus un **historique** sur 24 h / 7 jours
- **Fichiers** : envoi (avec glisser-déposer et barre de progression), téléchargement, dossiers, renommage, suppression
- **Liens de partage** : un lien par fichier, avec un compteur de téléchargements
- **Services** : état de SSH, du bureau à distance et de Tailscale, avec un bouton pour les relancer
- **Système** : mises à jour avec journal en direct, redémarrage, extinction, et sauvegardes téléchargeables
- **Labo pentest** : des sites volontairement vulnérables (DVWA, OWASP Juice Shop) lancés à la demande dans Docker pour s'entraîner au test d'intrusion
- **Onglet Sécurité** : IP bannies par Fail2ban (avec débannissement), connexions SSH réussies et échouées, ports en écoute, et statistiques du bloqueur de publicités Pi-hole
- **Terminal web** : le terminal de Kali directement dans le navigateur (plusieurs sessions, touches spéciales sur téléphone), pour faire du pentest sans autre ordinateur
- **Accès invité** : un second mot de passe qui ne donne accès qu'à un dossier partagé, pour que ma classe puisse s'échanger des fichiers

| Fichiers | Accès invité (mobile) | Connexion |
|---|---|---|
| ![Fichiers](docs/fichiers.png) | ![Invité](docs/invite-mobile.png) | ![Connexion](docs/connexion.png) |

## Labo pentest

Pour m'entraîner au test d'intrusion, le panneau peut démarrer et arrêter d'un clic des
applications **volontairement vulnérables**, isolées dans des conteneurs Docker :

| Machine | Ce qu'on y travaille | Port |
|---|---|---|
| [DVWA](https://github.com/digininja/DVWA) | injection SQL, XSS, injection de commandes, upload, CSRF, force brute | 8081 |
| [OWASP Juice Shop](https://owasp.org/www-project-juice-shop/) | OWASP Top 10, API, authentification, JWT (plus de 100 défis) | 8082 |

![Labo](docs/labo.png)

Précautions prises :
- les machines ne sont **jamais publiées sur Internet** : seul le panneau passe par Tailscale Funnel, le labo n'est joignable que sur le réseau local et via le VPN ;
- elles ne tournent que **quand je m'entraîne**, et s'arrêtent **automatiquement au bout de 4 heures** ;
- la mémoire de chaque conteneur est **limitée**, pour ne pas gêner le reste du serveur (environ 3 Go de RAM) ;
- seul l'administrateur peut les piloter.

## Sécurité active : Fail2ban + Pi-hole

Un onglet **Sécurité** rassemble la surveillance du serveur :

- **Fail2ban** bannit automatiquement les adresses IP qui multiplient les échecs de connexion SSH (4 essais en 10 min → 1 h de bannissement). Le panneau liste les IP bannies et permet de les débannir d'un clic.
- **Connexions SSH** récentes, réussies comme échouées, lues dans le journal systemd.
- **Ports en écoute**, avec le programme derrière chaque port.
- **Pi-hole** : un bloqueur de publicités et de traqueurs pour tout le réseau, installé en conteneur Docker. Il filtre les requêtes DNS de tous les appareils de la maison. Le panneau affiche le nombre de requêtes, la part bloquée et les domaines les plus bloqués, via l'API v6 de Pi-hole.

![Sécurité](docs/securite.png)

## Terminal web

Un vrai terminal (zsh) du serveur, dans le navigateur, pour lancer Nmap, sqlmap, Hydra…
pendant un entraînement, même depuis un téléphone (touches Ctrl, Tab, Échap et flèches ajoutées).

![Terminal](docs/terminal.png)

C'est la fonctionnalité la plus sensible, donc elle est la plus protégée :
- **jamais accessible depuis Internet** : une requête qui arrive par Tailscale Funnel est refusée, même avec le bon mot de passe ; seuls le réseau local et le VPN Tailscale sont acceptés ;
- **double verrou** : il faut retaper le mot de passe administrateur pour l'ouvrir, et ce déverrouillage expire au bout de 2 heures ;
- le shell tourne avec mon **utilisateur normal** : `sudo` redemande le mot de passe comme d'habitude ;
- les sessions abandonnées sont **fermées automatiquement** au bout de 15 minutes, et 3 sessions maximum.

Techniquement : un pseudo-terminal (PTY) côté serveur en Python, et [xterm.js](https://xtermjs.org/)
côté navigateur, reliés par des requêtes HTTP en *long polling*.

## Sécurité

- Mots de passe stockés **hachés** (jamais en clair), et absents du dépôt : ils sont créés pendant l'installation
- Blocage pendant 5 minutes après 5 essais ratés, en se basant sur l'adresse réelle du visiteur, même derrière le relais Tailscale
- L'application tourne avec un **utilisateur normal**, pas en root. Les actions sensibles (redémarrer, mettre à jour, relancer un service) passent par un petit script dont la liste d'actions est **fermée**, autorisé via `sudoers`
- Les invités sont **enfermés dans leur dossier** : ils ne peuvent ni en sortir, ni supprimer, ni renommer, ni voir le reste du serveur
- Les actions de modification exigent un en-tête spécial, ce qui bloque les requêtes envoyées depuis un autre site
- SSH et le bureau à distance ne sont **pas** publiés sur Internet : ils restent accessibles uniquement via Tailscale

## Architecture

```
iPhone / PC ──► Internet ──► Tailscale Funnel (HTTPS) ──┐   (panneau uniquement)
                                                         ▼
iPhone / PC ──► VPN Tailscale ──────────────────► Serveur Kali Linux
                                                   ├─ panneau web (Flask, port 8080, systemd)
PC Windows ──► réseau local ─── SSH (clé) ────────► ├─ SSH
                              ├─ RDP ─────────────► ├─ xrdp (bureau à distance)
                              └─ navigateur ──────► └─ labo Docker : DVWA :8081, Juice Shop :8082
```

## Installation

Sur le serveur (Debian, Kali ou Ubuntu) :

```bash
git clone https://github.com/jesuiscob/serveur-maison.git
cd serveur-maison
sudo bash install.sh
```

Le script installe les dépendances, demande le mot de passe administrateur (et, si on le
souhaite, un mot de passe invité), propose d'installer le labo pentest (Docker), puis lance
le panneau sur le port 8080.

Pour le rendre accessible depuis Internet avec Tailscale :

```bash
sudo tailscale funnel --bg 8080
```

## Un problème que j'ai dû résoudre

Après la première grosse mise à jour, le serveur a redémarré avec son disque **monté en
lecture seule** : l'interface graphique et le réseau ne démarraient plus.

En analysant les journaux (`dmesg`, `journalctl`, `systemctl --failed`), j'ai vérifié que
le disque n'avait aucune erreur matérielle, et que c'était le service qui repasse le disque
en écriture au démarrage (`systemd-remount-fs`) qui ne s'était pas lancé. J'ai remonté le
disque en écriture, rechargé la configuration de systemd, terminé la configuration des
paquets, puis vérifié après un redémarrage que tout était rentré dans l'ordre.

## Supervision avec historique

Le panneau enregistre une mesure par minute (processeur, mémoire, disque, température,
réseau) dans une base SQLite, et trace des graphiques sur **24 heures ou 7 jours**. On voit
d'un coup d'œil les pics de charge et le trafic réseau dans le temps, pas seulement l'instant présent.

## Mise à jour automatique (CI/CD)

Quand je pousse du nouveau code sur GitHub, le serveur peut se mettre à jour tout seul :
un *timer* systemd récupère les changements chaque nuit (`git pull`), remplace le code du
panneau et le redémarre. Je peux aussi déclencher la mise à jour d'un clic depuis l'onglet
Système, qui affiche la version installée et signale si une nouvelle est disponible. Les
changements de structure (nouveaux services, dépendances) passent, eux, par le script
d'installation.

## Sauvegardes automatiques

Chaque nuit, un *timer* systemd crée une archive de la configuration, des partages, des
réglages de Pi-hole et du dossier partagé. Les 7 dernières sont conservées (rotation
automatique), et je peux en déclencher une à la demande ou la télécharger depuis l'onglet
Système. Les caches et bases régénérables sont exclus pour garder des archives légères.

## Technologies

Linux (Kali) · Bash · systemd · Docker · Fail2ban · Pi-hole · ufw · SQLite · Git · SSH · xrdp · DHCP · Tailscale · Python · Flask · Waitress · psutil · HTML / CSS / JavaScript · xterm.js

## Comment ce projet a été réalisé

J'ai fait moi-même l'installation du serveur, la configuration réseau et l'accès à distance,
la mise en ligne, les tests et le dépannage, en étant accompagné pas à pas par une IA
(Claude). Le code de l'application a été écrit avec l'aide de cette IA, à partir de mes
idées et de mes demandes.
