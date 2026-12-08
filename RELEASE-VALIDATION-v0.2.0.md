# Forge v0.2.0 — Protocole de validation

Statut : protocole de release à exécuter en V13. La [baseline V00](docs/audits/v0.2-baseline.md) fournit les mesures v0.1 et des prototypes. Renseigner commit candidat, OS, versions, commandes, durées, preuves, résultat et limites. Utiliser uniquement des copies et ressources jetables.

La [preuve V01](docs/audits/v0.2-v01-validation.md) couvre la tranche CLI et lint sur les deux variantes. Elle ne clôt pas la matrice de release. La [preuve V02](docs/audits/v0.2-v02-validation.md) couvre les prérequis locaux et Doctor, y compris les scénarios hors ligne et les blocages simulés. La [preuve V03](docs/audits/v0.2-v03-validation.md) couvre les contrats et la génération isolée.

## Matrice de validation

| ID | Scénario | Attendu | Exigences |
|---|---|---|---|
| R01 | Copier minimal et Tasks, install gelé, refresh lockfile deux fois | Génération reproductible, Git propre, indépendance | VE-19 |
| R02 | Fast, Standard, Full sur chaque variante | Tous obligatoires réussis, contrôles non dupliqués | VE-01–04 |
| R03 | Erreur type/lint et import interdit/cycle injectés | Code 1, diagnostics précis, indépendants poursuivis | VE-03,07 |
| R04 | Config invalide, graphe cyclique, contrôle inconnu | Code 3, aucune exécution | VE-02 |
| R05 | Docker indisponible, timeout, SIGINT | 2/130, blocages explicites, nettoyage contrôlé | VE-05,20 |
| R06 | Contrat périmé, artefact absent ou obsolète, worktree modifié et cohérent | Deux générations identiques, dérive rejetée, worktree cohérent accepté et changements préservés | VE-06 |
| R07 | Couverture insuffisante, only/skip, comportement cassé | Rejet | VE-08–10 |
| R08 | Deux suites concurrentes, DB dev simulée et sentinelle externe, variables PostgreSQL/Compose ambiantes injectées | Aucune contamination ni accès externe | VE-11,12 |
| R09 | E2E minimal et Tasks, reload, erreur navigateur et axe injectées | Parcours valides passent, anomalies couvertes échouent | VE-13,14 |
| R10 | Rapports JSON, traces et rétention | Schéma valide, stdout pur, secrets absents, actifs protégés | VE-04,15 |
| R11 | Fresh, upgrade avec données, replay, migration invalide | Préservation attendue, échec contrôlé | VE-16 |
| R12 | Drift du modèle, de l’historique et de la base, destruction injustifiée, référence absente | Rejet ou incomplet explicite | VE-17 |
| R13 | Lost update synthétique et invariant temporel | Défaut reproduit par test, correction vérifiée | VE-18 |
| R14 | Production smoke v0.1 sur deux variantes | Health/readiness, proxy, SPA, persistance, sécurité, échec migration | VE-13,19 |
| R15 | Renovate et lockfile | Validation/extraction cohérentes avec nouvelles deps | VE-19 |
| R16 | Application indépendante sans Tasks | Vérifications génériques utilisables, limites documentées | VE-21 |

Pour chaque scénario : noter PASS/FAIL/INCOMPLETE, commande, commit, artefact et limite. Les injections négatives doivent échouer pour la raison attendue, pas à cause d'une erreur de setup. Ne jamais injecter de défaut dans une base réelle. Un test volontairement rouge n'est pas un échec de release si le moteur le détecte comme attendu.

## Expérience indépendante

Générer une application distincte de Tasks et Chronos. Spécifier ses critères métier avant implémentation ; inclure évolution de schéma sur données existantes, parcours navigateur et mutation concurrente pertinente. Mesurer temps de développement, interventions humaines, commandes exécutées, durées des profils à froid/chaud, défauts détectés, défauts hors couverture, qualité des preuves, nettoyage et reproductibilité. Consigner modèle et effort utilisés. Chronos : 91 tests réussis mais deux défauts reproduits hors suites ; comparaison qualitative uniquement, sauf protocole contrôlé. Ne pas attribuer automatiquement un gain de productivité à Forge.

## Gate de publication

- Toutes exigences obligatoires VE-01–21 vérifiées avec preuves et limites explicites ; aucun contrôle requis ignoré.
- Tests du moteur et des fitness functions positifs/négatifs réussis ; deux variantes propres et reproductibles.
- Aucun défaut bloquant restant ; exceptions justifiées et approuvées humainement.
- Documentation et commandes reproductibles depuis checkout propre ; pas de dépendance à des scripts temporaires non versionnés.
- Rapport de release final et rétrospective ; validation humaine distincte avant tag/publication v0.2.0.

Les cibles provisoires approuvées à chaud sont Fast 20–30 s, Standard 60–90 s et Full 3–6 min. Mesurer les profils complets séparément des mesures V00 et distinguer rendu neuf, cache de dépendances et téléchargement à froid. R07 conserve les seuils différenciés de VE-09. R03 doit confirmer en V04 l’installation pnpm du parseur TypeScript 6 isolé, avec TypeScript 7 pour l’application, et le rejet d’un graphe incomplet. Un écart doit être expliqué et arbitré, sans désactiver silencieusement les contrôles.
