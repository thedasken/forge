# Forge v0.2.0 — Verification Engineering

Statut : cadrage validé et audit V00 approuvé. Les exigences ci-dessous sont normatives. Les mesures de la [baseline V00](docs/audits/v0.2-baseline.md) portent sur v0.1 et sur des prototypes isolés.

## 1. Objectif et périmètre

Fournir aux projets générés un moteur de vérification autonome, déterministe, utilisable par humain, agent et CI, sans LLM, sans correction automatique et sans dépendance à un registre Forge. Le code du moteur est embarqué par Copier, séparé de la configuration applicative pour permettre une extraction ultérieure. Conserver les acquis v0.1 : monorepo pnpm, Fastify hexagonal, PostgreSQL/Drizzle, React/Vite, Zod/OpenAPI/Orval, Biome, Vitest, Docker Compose, variantes minimale et Tasks, installation gelée et génération reproductible.

Hors périmètre : harness agentique, ICM avancée, CI/CD mutualisée, sélection intelligente des tests, publication de package partagé, mutation testing, property-based testing, régression visuelle avancée, exploration autonome du navigateur, performance applicative. Les conventions de validation humaine ne sont pas des protections techniques contre un agent qui peut modifier le moteur.

## 2. Exigences

| ID | Exigence et critère d'acceptation |
|---|---|
| VE-01 | CLI unifiée et profils cumulatifs ; chaque contrôle sélectionné et ses prérequis sont exécutés au plus une fois. Contrôle ciblé ne vaut pas validation d'un profil entier. |
| VE-02 | Configuration TypeScript déclarative validée : IDs uniques, commandes argv sans shell, dépendances existantes et acycliques, profils, timeouts, ressources exclusives. Configuration invalide rejetée avant exécution. |
| VE-03 | Exécution hybride, deux contrôles simultanés par défaut, configurable ; branches indépendantes poursuivies, dépendants bloqués, ressources mutables non partagées simultanément. |
| VE-04 | Statuts normalisés, codes de sortie, rapport JSON versionné validé par schéma ; aucun contrôle obligatoire non réussi ne permet un succès. |
| VE-05 | Doctor et preflight ciblés : Node/pnpm selon pins, lockfile, Docker/Compose, navigateur, image, configuration et permissions selon profil. Aucun auto-install ni modification des sources. |
| VE-06 | Contrats Zod/OpenAPI/Orval vérifiés en lecture seule à partir du worktree courant. Deux générations isolées et indépendantes, comparaison des inventaires et des octets, puis rejet de toute dérive. La commande native et le moteur partagent la même implémentation hors ligne. |
| VE-07 | Fitness functions statiques, positives et négatives, applicables à de nouveaux modules ; exceptions précises, motivées, visibles et versionnées. |
| VE-08 | Tests comportementaux : domaine pur, application avec ports fakes, repositories et API avec PostgreSQL réel, composants React, parcours E2E. Exigences traçables par IDs légers lorsque disponibles. |
| VE-09 | Couverture lignes bloquante : domaine 90 %, application 85 %, infrastructure 70 %, HTTP 80 %, frontend 70 %. Inclure fichiers non exécutés ; mesurer branches, fonctions et statements sans seuil supplémentaire initial. |
| VE-10 | Interdire only/skip par défaut ; toute suppression ou modification d'attente doit être justifiée ; baisse de seuil ou désactivation de règle soumise à revue humaine. Ne pas prétendre détecter automatiquement tout affaiblissement sémantique. |
| VE-11 | PostgreSQL éphémère par suite, DB par worker, reset entre tests, migrations réelles, ports dynamiques. Testcontainers préféré sous réserve de compatibilité et bénéfice ; Compose conservé si audit défavorable. |
| VE-12 | Isolation stricte : credentials générés, aucune connexion aux bases dev/prod, nettoyage limité aux ressources possédées, exécutions concurrentes en worktrees distincts. Fixtures locales et déterministes, horloge injectable lorsque nécessaire. |
| VE-13 | Playwright persistant sur application compilée et smoke Docker ; Chromium obligatoire, Firefox/WebKit et responsive optionnels ; un worker par défaut, extensible. |
| VE-14 | E2E comportementaux, locators accessibles, pas d'attente arbitraire ni retries par défaut ; erreurs JS, console, réseau et 5xx inattendues bloquantes, exceptions ciblées ; axe-core sur pages couvertes. |
| VE-15 | Preuves par run : JSON, logs sur échec, screenshot et trace E2E sur échec ; pas de vidéo par défaut ; secrets exclus, rétention des dix derniers runs terminés. |
| VE-16 | Migrations forward-only : installation vide, upgrade sur données, rejeu du migrateur, échec contrôlé. Expand/Contract si nécessaire. |
| VE-17 | Détection conservatrice des opérations SQL à risque ; justification explicite et tests pour opérations destructives ; référence fiable pour historique immuable, drift modèle/migrations/schéma détecté dans le périmètre supporté. |
| VE-18 | Utilitaires de concurrence (connexions distinctes, barrières, timeout), tests d'invariants et contraintes SQL ; mises à jour ciblées ou verrou/version selon le risque. |
| VE-19 | Les deux variantes Copier passent la validation ; aucun contrôle générique ne suppose Tasks. Exemple Tasks fournit des tests métier de référence. |
| VE-20 | Timeouts, arrêt des processus enfants et nettoyage sur interruption contrôlée ; rapport partiel si possible ; aucune promesse de nettoyage après SIGKILL. |
| VE-21 | Documentation des commandes, règles, fixtures, limites et procédures de diagnostic ; validation sur une application indépendante avant release. |

## 3. Architecture du moteur

Structure proposée (adapter aux conventions réelles après V00) : `tooling/verification/{cli,config,types,runner,reporter}.ts`, schéma de rapport versionné, tests du moteur, `tests/e2e/` et `playwright.config.ts`. Le runner lance les commandes existantes via argv, collecte stdout/stderr et codes natifs ; les adaptateurs de résultat distinguent violations connues et erreurs d'exécution. Ne pas déduire aveuglément qu'un code non nul signifie un défaut métier. Les contrôles possèdent leurs ressources ; le runner gère l'annulation et le cycle de vie des processus. Les outils restent utilisables séparément.

### CLI

- `pnpm verify:fast`, `pnpm verify`, `pnpm verify:full`.
- `pnpm verify:list`, `pnpm verify:doctor`, `pnpm verify:clean`.
- `pnpm verify --check architecture`, `--json`, `--verbose` ; options compatibles et syntaxe exacte à tester.
- JSON seul sur stdout en mode JSON ; progression sur stderr. Les sorties de pnpm lui-même doivent être prises en compte et testées.

### Profils

| Contrôle | Fast | Standard | Full |
|---|:---:|:---:|:---:|
| Preflight adapté, lint/format check, typecheck, architecture, unitaires/composants, métadonnées migrations | X | X | X |
| Contrats, couverture, intégration PG, contraintes/concurrence, migrations manquantes/risques, build | | X | X |
| E2E, accessibilité, upgrade, rejeu/échec, comparaison schéma, smoke production | | | X |

Cibles provisoires à chaud approuvées après V00 : Fast 20–30 s, Standard 60–90 s, Full 3–6 min. V00 a mesuré les commandes v0.1 séparément, dont le typecheck (10,33–12,77 s) et les tests workspace (15,28–16,07 s), ainsi que le smoke production à chaud (132,10 s). Les profils complets restent à mesurer. Mesurer sans masquer les échecs. Mutualiser la couverture et les tests quand possible sans changer le sens du profil Fast. Les prérequis Docker ne bloquent pas les contrôles statiques indépendants.

### Décisions approuvées V02

- Exiger les versions exactes de Node.js et pnpm déclarées dans `package.json` (`engines.node` et `packageManager`). Vérifier leur cohérence avec `.nvmrc` et le Dockerfile, sans dupliquer les pins dans le moteur.
- Intégrer les prérequis granulaires au graphe existant. Un échec d’environnement bloque uniquement les dépendants et rend la vérification incomplète. Les profils restent cumulatifs.
- Vérifier hors ligne les dépendances directes installées, les liens workspace et les versions résolues des importeurs via le listing natif du lockfile. Découvrir les projets selon la configuration pnpm par lecture des motifs pnpm et des manifestes locaux, avec rejet des motifs non pris en charge et rejeter les listings dont les chemins ou les noms divergent de cet inventaire. L’installation propre gelée en V13 reste nécessaire pour la reproductibilité complète.
- Doctor sélectionne uniquement les contrôles d’environnement du profil, avec sortie lisible ou JSON (`mode: "doctor"`). Les diagnostics structurés indiquent le prérequis, la source, les valeurs sûres et la remédiation. Les sorties brutes d’infrastructure sont exclues.
- Toute vérification est en lecture seule hors artefacts habituels. Installation, téléchargement, mise à jour, réparation et démarrage de services relèvent d’une action explicite de l’opérateur. Le workspace fixe `pmOnFail: ignore` et `verifyDepsBeforeRun: false` pour permettre les diagnostics sur une installation absente ou incomplète. Les commandes de développement utilisent le pnpm déjà actif et `run` / `exec` ne contrôlent ni ne réinstallent les dépendances avant de démarrer. L’opérateur sélectionne les versions exactes, que le moteur contrôle. L’installation explicite avec `pnpm install --frozen-lockfile` conserve le rejet des incohérences entre manifestes et lockfile. Le navigateur reste en attente de V07.

### Résultats et codes

Statuts par contrôle : passed, failed, error, timeout, blocked, skipped, cancelled. Hors profil non sélectionné, pas un échec. Rapport global : passed si les contrôles obligatoires passent et que le run ne rencontre ni violation ni erreur ; failed si une violation est détectée dans une exécution complète ; incomplete en cas d’absence de verdict obligatoire, d’erreur d’exécution ou d’interruption. `complete` indique si les contrôles obligatoires ont produit un verdict (passed/failed). Une sélection ciblée rend ses prérequis obligatoires pour ce run. Arguments/configuration invalides : 3 avant exécution. Pour un run démarré, SIGINT (130) prime sur les erreurs et l’incomplétude (2), puis les violations (1) et le succès (0). SIGTERM contrôlé donne 2.

Rapport : schemaVersion=1, runId, profile ou sélection ciblée, status, complete, startedAt, durationMs, exitCode, summary par statut, checks (id, required, status, durationMs, exitCode natif si disponible, diagnostics, artifacts, raison de blocage/skip). Diagnostic : severity, ruleId si disponible, message, fichier/ligne si disponibles, détails structurés limités. Provenance : commit, dirty state, versions outils si disponibles. Chemins relatifs documentés. Rapport écrit même sur échec contrôlé ; conserver les rapports natifs utiles. Aucun secret dans les diagnostics.

Artefacts : `.forge/verification/runs/<runId>/report.json`, logs/, coverage/, e2e/. Ignorés par Git ; rétention 10 runs terminés, nettoyage jamais sur run actif. Timeouts initiaux (secondes) : lint 30, types 60, architecture 30, unit 60, contrats 60, intégration 180, build 120, E2E 300, migrations 180, production 600. Ajuster sur mesures.

## 4. Architecture Fitness Functions

Choix approuvé après V00 : conserver TypeScript 7 pour le développement et isoler un parseur TypeScript 6 pour dependency-cruiser. V04 doit valider une installation pnpm normale et échouer si le graphe TypeScript est incomplet ou non résolu. Biome reste le linter. Matrice intra-module : Domain→Domain ; Application→Application/Domain ; Infrastructure→Infrastructure/Application/Domain ; HTTP→HTTP/Application/Domain ; composition root→toutes couches. Domaine/application sans Fastify, Drizzle, pg, Zod ni contrats HTTP. Bibliothèques métier pures autorisées. Intermodules : API publique uniquement, port défini côté consommateur, adaptateur appelant le fournisseur ; cycles interdits. Pas d'accès aux repositories privés d'un autre module.

| Règle | Contrôle |
|---|---|
| ARCH-01 à 04 | Cycles, indépendance domaine/application, sens des dépendances |
| ARCH-05/06 | Encapsulation et absence de cycles intermodules |
| ARCH-07 à 09 | Isolation frontend/backend, indépendance contrats et client généré |
| ARCH-10/11 | Frontières features React, shared UI indépendant des features |
| ARCH-12 | Dépendances non déclarées ou non résolues |
| ARCH-13 | Appels HTTP métier via client généré, exceptions explicites |
| ARCH-14 | Injection des dépendances non déterministes (convention) |

ARCH-01 à 13 bloquantes dans la mesure où un contrôle fiable est implémentable ; ARCH-13 nécessite éventuellement une analyse complémentaire au graphe. Documenter explicitement toute partie non automatisée. Tester imports relatifs/alias, cycles entre modules même sans cycle de fichiers, nouveaux modules et cas autorisés. Exceptions ciblées et visibles ; revue humaine non imposable par le seul moteur.

### Décisions V04 approuvées

- dependency-cruiser est l'analyseur principal du graphe ; l'application garde TypeScript 7 et un espace de travail dédié `tooling/architecture` isole TypeScript 6. Le parseur effectivement résolu par dependency-cruiser est vérifié à l'exécution.
- Les imports de types sont inclus. Cycles de fichiers et cycles agrégés entre modules métier. Le graphe est validé indépendamment (analyse syntaxique TypeScript des imports, présence de chaque fichier, avertissements, cohérence du résumé) ; tout graphe incomplet donne un résultat incomplet (code 2), jamais un succès.
- ARCH-01 à 13 sont bloquantes ; ARCH-13 combine le graphe et une analyse syntaxique du sous-ensemble détectable de façon fiable ; ARCH-14 reste une convention documentée, jamais rapportée comme exécutée.
- Registre d'exceptions centralisé, exact et versionné ; entrée inutilisée = erreur bloquante ; aucune exception pour les échecs d'analyse. La revue humaine est une convention de projet.
- Règles adaptées au rôle des fichiers (production, adaptateurs, composition, tests, génération, outillage). Vérification obligatoire en Fast, Standard et Full, sans Docker, PostgreSQL ni Internet, sans correction automatique.
- Diagnostics : ARCH-01–13 et ARCH-LAYOUT pour les violations confirmées ; ARCH-PARSER-INCOMPATIBLE, ARCH-GRAPH-INCOMPLETE, ARCH-ANALYSIS-ERROR, ARCH-RESOLUTION-ERROR et ARCH-EXCEPTION-INVALID pour les résultats incomplets ; ARCH-EXCEPTION-STALE bloquant. Voir le [rapport de validation V04](docs/audits/v0.2-v04-validation.md).

## 5. Tests et données

Couverture : définir les globs à partir des couches réelles ; exclusions limitées et motivées (généré, déclarations, fixtures). Une couche absente du minimal est non applicable, pas une couverture fictive ; une couche présente mais non testée ne passe pas. V06 précise l’applicabilité par variante et V10 fixe l’agrégation des suites. Les seuils différenciés de VE-09 restent en vigueur. Factories métier locales, AAA, temps et aléatoire contrôlés, pas de seed global métier obligatoire. Tests DB : dériver les paramètres de connexion des ressources possédées, filtrer les variables PostgreSQL et Compose ambiantes et vérifier l’absence de connexion à une sentinelle externe. Utiliser des credentials administrateur générés pour le setup et des connexions limitées aux workers. Pas de rollback global masquant les commits concurrents ; reset des données métier sans effacer le registre de migrations. Tests simultanés dans un même worker interdits sauf scénario explicitement orchestré.

E2E : serveur compilé et frontend servi avec routage/proxy cohérents, DB de test dédiée ; un worker, contexte navigateur par test et reset des données. Smoke Docker isolé conserve les contrôles v0.1 (health/readiness, proxy, SPA, persistance, sécurité, échec migration). Chromium obligatoire ; desktop par défaut, autres configurations optionnelles. Locators role/label, testId si nécessaire, assertions auto-wait. Exceptions réseau/console déclarées par scénario. axe-core ne certifie pas WCAG. Traces uniquement sur données fictives, rétention et redaction.

Migrations : fresh, upgrade depuis référence antérieure avec fixtures compatibles, replay du migrateur (pas du SQL brut), échec contrôlé selon garanties transactionnelles réelles. Comparer les données attendues, pas seulement le nombre de lignes. V08 sépare le drift du modèle (génération jetable comparée au snapshot), de l’historique (SQL, journal et snapshots comparés à une référence fiable) et de la base (schéma provisionné comparé à l’attendu). si référence nécessaire indisponible, signaler vérification incomplète plutôt que succès. Minimal sans historique métier : cas non applicable explicite, tests génériques de migration sur fixtures synthétiques. Analyse SQL conservatrice non exhaustive ; migrations destructives justifiées et testées. Concurrence : tests déterministes à connexions distinctes et barrières ; pas de promesse de détecter toute race condition. Invariants métier définis par l'application et renforcés en SQL lorsque pertinent.

## 6. Sources et limites

Base : Idée.txt (vision), release-validation-v0.1.0.md (candidate 29870ffaf443ed030d20e942a50bf6abbe47c496), Branch · Fondations du projet v0.1.txt (backlog empirique), FORGE-RETROSPECTIVE.md (Chronos main 1a77ddd : 91 tests réussis, deux défauts reproduits hors suites, navigateur temporaire, Node local divergent). Les règles de Chronos ne deviennent pas des règles métier Forge. La baseline V00 consigne les versions observées, les mesures et les limites des prototypes. Conserver les scripts critiques disponibles avec les preuves versionnées.

## Décisions V03

Le worktree courant fournit les entrées, y compris les fichiers non suivis et
les modifications indexées ou non, avec priorité au contenu sur disque. Un
worktree modifié et cohérent réussit. La vérification compare les inventaires
complets et les octets de deux générations indépendantes, puis ceux des
artefacts présents dans le projet. La commande native et le moteur utilisent
la même vérification. Les dépendances locales suffisent, sans Docker,
PostgreSQL, Internet ni installation automatique. Seule la commande explicite
`pnpm contracts:generate` régénère les artefacts du projet.
