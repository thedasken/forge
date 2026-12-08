# Forge v0.2.0 — Backlog d'implémentation

Statut : cadrage validé et V00 approuvé. IDs V01–V12 conservent les thèmes du backlog empirique lorsque possible ; V11 (fixtures) est remonté de P2 à P1 car explicitement validé. P0/P1 sont tous requis pour la release ; priorité indique l'ordre de valeur, pas une permission de supprimer P1. V00 fournit la baseline approuvée. Chaque ticket doit être livré avec tests, preuve reproductible et revue ; ne pas corriger les défauts hors périmètre silencieusement.

| Ticket | Priorité | Dépendances | Exigences |
|---|---|---|---|
| V00 Audit et baseline | P0 | — | Toutes |
| V01 Moteur CLI et scheduler | P0 | V00 | VE-01–04,20 |
| V02 Environment/doctor | P1 | V01 | VE-05 |
| V03 Contrats | P0 | V01, V02 | VE-06 |
| V04 Fitness functions | P0 | V01 | VE-07 |
| V05 Isolation PostgreSQL | P0 | V02 | VE-11,12 |
| V06 Indépendance des variantes | P0 | V05 | VE-19 |
| V07 Playwright et smoke | P0 | V05,V06,V09,V11 | VE-13–15 |
| V08 Migrations et drift | P1 | V05,V11 | VE-16,17 |
| V09 Reporting et preuves | P1 | V01 | VE-04,15,20 |
| V10 Tests comportementaux et couverture | P1 | V04,V06,V11 | VE-08–10 |
| V11 Fixtures et déterminisme | P1 | V05 | VE-12 |
| V12 Concurrence et invariants | P1 | V05,V11 | VE-18 |
| V13 Intégration, docs, release | P0 | V02–V12 | VE-01–21 |

## V00 — Audit et baseline
- Inspecter main, tag v0.1.0, arbre Copier, scripts, manifests/lockfile, conventions, tests et migrations ; relever commit et état initial.
- Vérifier documentation officielle et compatibilité effective des versions épinglées avec dependency-cruiser, Testcontainers, couverture Vitest/V8, Playwright, axe-core, Drizzle Kit ; ne pas mettre à jour la stack sans justification.
- Générer les deux variantes et exécuter les smoke v0.1 ; mesurer durées à chaud et à froid, couverture initiale, isolation et reproductibilité. Identifier les scripts à réutiliser.
- Prototyper les points risqués : DB par worker, arrêt processus, sortie JSON via pnpm, drift Drizzle et référence historique, service frontend compilé/proxy, résolution alias et frontières intermodules.
- Acceptation : rapport factuel, commandes et résultats, matrice de compatibilité, décisions conditionnelles et plan ajusté. Si blocage ou changement de périmètre, demander validation avant implémentation.

### Décisions post-audit approuvées

- TypeScript 7 pour l’application. Parseur TypeScript 6 isolé pour dependency-cruiser, sous réserve d’une installation pnpm normale et d’une validation V04 qui rejette un graphe incomplet.
- Budgets provisoires à chaud : Fast 20–30 s, Standard 60–90 s, Full 3–6 min. Les [mesures V00](docs/audits/v0.2-baseline.md) concernent des commandes v0.1 et des prototypes.
- Seuils de couverture différenciés conservés. Isolation PostgreSQL renforcée contre les variables ambiantes, avec une sentinelle externe pour l’acceptation.
- V08 vérifie séparément le modèle, l’historique et la base. Les scripts critiques de reproduction V00 disponibles sont conservés dans le dépôt.

## V01 — Moteur CLI et scheduler
- Types/config validés, profils cumulatifs, sélection ciblée avec prérequis, graphe acyclique, runner argv, parallélisme borné, ressources exclusives, statuts et codes, timeout et interruption.
- Tests avec commandes factices : succès, échec, dépendant bloqué, indépendant exécuté, config invalide, limite de parallélisme, timeout, SIGINT, aucun doublon. Rapport minimal dès ce ticket.
- Acceptation : tests déterministes du moteur ; aucun contrôle obligatoire manquant ne donne 0 ; aucune modification des sources.

## V02 — Environment/doctor
- Décisions approuvées : alignement exact sur `engines.node` et `packageManager`, cohérence avec `.nvmrc` et le Dockerfile, prérequis granulaires dans le graphe existant.
- Doctor par profil, diagnostic humain et JSON avec remédiation manuelle. Vérification hors ligne des ressources locales et comparaison du lockfile et des dépendances directes sans installation, téléchargement, mise à jour ou réparation automatique.
- Acceptation : Docker absent ne bloque pas lint. Une version incompatible bloque les contrôles concernés. Un prérequis obligatoire manquant ou en attente donne 2. Les preuves distinguent contrôles locaux, scénarios simulés et installation gelée complète en V13. Le navigateur relève de V07.

## V03 — Contrats
- Décisions approuvées : worktree courant comme source de vérité, deux générations indépendantes dans des copies temporaires, inventaires complets et comparaison octet par octet. Un projet modifié mais cohérent réussit.
- Partager la vérification en lecture seule entre la commande native et le moteur (Standard, Full et sélection ciblée). Réutiliser la génération OpenAPI/Orval et l'installation locale, sans Docker, PostgreSQL, Internet ni réparation automatique.
- Acceptation : dérive, fichiers manquants ou obsolètes, non-déterminisme et erreurs d'exécution distingués. Valider les deux variantes, les modifications concurrentes, l'interruption et la préservation des sources, index, artefacts et dépendances.

## V04 — Fitness functions
- Valider l’installation pnpm du parseur isolé et refuser un graphe TypeScript incomplet ou non résolu. Implémenter ARCH-01–14 selon spec ; analyser alias et cycles intermodules ; conventions non automatisables clairement identifiées ; exceptions ciblées.
- Acceptation : fixtures positives/négatives pour chaque règle automatisée, nouveau module inconnu détecté, minimal valide, exception visible, aucune exclusion silencieuse.
- Décisions approuvées : dependency-cruiser avec TypeScript 6 isolé dans `tooling/architecture` (extension de paquet pnpm déclarative, vérifiée à l'exécution) ; imports de types inclus ; validation indépendante du graphe ; cycles de fichiers et de modules ; ARCH-13 bloquante par analyse syntaxique (sous-ensemble documenté) ; ARCH-14 documentaire ; registre d'exceptions exact dont les entrées inutilisées bloquent ; vérification obligatoire dans Fast, Standard et Full sans Docker, PostgreSQL ni Internet. Preuves : [rapport V04](docs/audits/v0.2-v04-validation.md).

## V05 — Isolation PostgreSQL
- Testcontainers validé sur le prototype V00 ; confirmer le choix face à Compose en V05 ; conteneur par suite, DB par worker, migrations, reset, credentials/ports uniques, nettoyage ciblé.
- Acceptation : deux suites concurrentes, workers isolés, base dev active intacte, URL externe ignorée/rejetée, échec et timeout nettoyés, Docker absent correctement classé.

## V06 — Indépendance des variantes
- Supprimer hypothèses Tasks dans checks génériques, conserver exemples conditionnels Copier ; tests de génération et nouveau module synthétique.
- Acceptation : minimal sans Tasks ni migration métier, full avec Tasks, mêmes contrôles génériques ; lockfile gelé, sources propres.

## V07 — Playwright et smoke
- E2E compilé, Chromium, un worker, DB dédiée, reset, locators accessibles, axe-core, erreurs inattendues, configurations responsive optionnelles. Réutiliser smoke Docker existant.
- Acceptation : smoke générique minimal et parcours CRUD Tasks, persistance après reload, erreur JS/5xx et violation axe couvertes rejetées, traces/screenshots sur échec, ressources supprimées. Pas de dépendance à des scripts /tmp non versionnés.

## V08 — Migrations et drift
- Fresh, upgrade avec données, replay, échec ; trois vérifications distinctes du modèle, de l’historique contre référence et du schéma de base. Analyse SQL conservatrice et justification.
- Acceptation : migration manquante, historique altéré, SQL invalide, suppression injustifiée, ajout NOT NULL incompatible rejetés ; migration valide préserve données ; référence manquante signalée. Minimal testé avec fixtures synthétiques.

## V09 — Reporting et preuves
- Schéma JSON v1, diagnostics et rapports natifs, provenance, chemins relatifs, artefacts par run, rétention 10, clean, mode JSON stdout pur.
- Rendre les diagnostics Biome actionnables avec le fichier et la ligne.
- Masquer les données sensibles dans les sorties des sous-processus, y compris en mode verbose, avant d’intégrer des contrôles manipulant ces données.
- Acceptation : validation du schéma sur succès/échec/incomplet/interruption contrôlée ; codes cohérents ; deux runs distincts ; run actif protégé ; pas de secrets dans fixtures de diagnostic.

## V10 — Tests comportementaux et couverture
- Seuils lignes par couche validés, globs incluant non exécutés, branches/fonctions/statements mesurés ; traçabilité légère, only/skip, conventions de revue.
- Acceptation : baisse artificielle de couverture et only/skip détectés ; couche absente non applicable ; tests d'un comportement régressé échouent ; seuils non abaissés silencieusement.

## V11 — Fixtures et déterminisme
- Helpers génériques, factories métier locales, AAA, horloge injectable, reset et attente de conditions observables ; exemples Tasks uniquement conditionnels.
- Acceptation : tests indépendants de l'ordre et de l'heure réelle ; aucune donnée globale métier obligatoire ; documentation de création d'une factory.

## V12 — Concurrence et invariants
- Helpers de barrières et connexions distinctes, timeout, transactions ; conventions read-modify-write, mises à jour ciblées, locks/version, contraintes SQL.
- Acceptation : scénario synthétique de lost update reproduit de façon contrôlée et version corrigée passe ; invariant temporel couvert avec horloge fixe ; pas d'import de logique Chronos dans Forge.

## V13 — Intégration, docs et release
- Exécuter profils sur variantes générées depuis commit propre, tester violations injectées dans copies jetables, vérifier refresh lockfile et Renovate, documenter CLI et limites.
- Vérifier sur les deux variantes une installation standard avec `pnpm install --frozen-lockfile`, sans le contournement temporaire `--trust-lockfile`.
- Expérience application indépendante, mesurer résultats et comparer prudemment à Chronos ; revue humaine avant tag.
- Acceptation : protocole RELEASE-VALIDATION-v0.2.0.md complété avec preuves, aucun défaut bloquant non résolu, aucune exigence obligatoire non vérifiée.

## Ordre conseillé
V00 → V01 → V02/V03/V04/V09 → V05 → V06/V11 → V07/V08/V10/V12 → V13. Les branches sont des possibilités de travail indépendant, pas une obligation de paralléliser les modifications du template ou du lockfile. Commencer par une tranche verticale CLI + lint réel + rapport avant d'ajouter tous les adaptateurs.
