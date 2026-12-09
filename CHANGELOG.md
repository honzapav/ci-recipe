# Changelog

Verze označuje tag `vX.Y.Z`, který vytváří Honza po merge.

## v1.2.0

- Gitleaks a Semgrep na push skenují jen pushnuté commity (`github.event.before`..pushnutý commit) a padají jen na nálezech, které přidají. Dřív na push Gitleaks skenoval celou historii a Semgrep celé repo, takže staré nálezy shodily main hned po merge.
- Push nové větve nebo force-push: skenují se commity, které nejsou na výchozí větvi. Push nové nebo force-pushnuté výchozí větve: celá historie pushnutého commitu s varováním.
- Nový vstup `full-scan`: úplný sken (Gitleaks přes celou historii všech větví, Semgrep přes celé repo) pro samostatné workflow (`workflow_dispatch`, `schedule`). Nálezy hlásí, job neshodí.
- Nový vstup `gitleaks-config`: cesta ke konfiguraci Gitleaks. Prázdné = automatické hledání jako dosud.

## v1.1.0

- Chráněné soubory: `shrinkOnly` pro YAML a pro jeden klíč souboru, cesty z `git diff -z`.

## v1.0.0

- Reusable workflow `ci.yml` (build a testy, Gitleaks, Semgrep, zizmor) a `protected-files.yml` (chráněné soubory).
