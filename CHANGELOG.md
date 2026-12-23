# Changelog

Verze označuje tag `vX.Y.Z`, který vytváří Honza po merge.

## v1.8.0

- Kontrola chráněných souborů (`checker/protected-files.mjs`) je stejná jako v `Tempo-Ventures/ci-recipe` 1.14.0. Tento veřejný recept je její zdroj: runner AIQ si ji čte odsud a Tempo recept shodí svůj self-check, když se jeho kopie liší.
- Vestavěně chráněné jsou jen pojistky. Nově potřebuje štítek PR, který mění cokoli v `.github/`, `.claude/` (kromě `.claude/rules/` a `.claude/CLAUDE.md`), `.mcp.json`, konfiguraci opencode, `.agents/skills/`, `.sandcastle/`, `REVIEW.md`, CODEOWNERS a varianty konfigurace Semgrep a zizmor, bez ohledu na velikost písmen a seznam repa.
- Instrukce agentů (`CLAUDE.md`, `AGENTS.md`, `.claude/rules/`) vestavěně chráněné nejsou; repo, které je chce chránit, je uvede pod `approval` ve svém `.github/protected-files.json`.
- Výpis rozhodnutí o schválení (`--approval-carries`), změněných generovaných kopií a chyby seznamu chráněných cest kóduje konce řádků, takže cesta z PR nezačne příkaz workflow.
- Cesty se porovnávají po normalizaci Unicode NFKC; cesta s řídicím znakem nebo segmentem, který se normalizací změní na oddělovač či tečkový segment, potřebuje štítek v každém repu. Výpis kontroly kóduje cestu a zprávu v příkazech workflow.

## v1.7.0

- Repa volají recept vždy na `@main`, bez SHA. Merge do `main` je okamžitě účinný ve všech volajících repech; změna vstupů, oprávnění nebo názvů kontrol musí být zpětně slučitelná.
- Job Workflows (zizmor) shodí CI repa, které volá recept na jiném odkazu než `@main`.
- Repo potřebuje v `.github/zizmor.yml` výjimku `ref-pin` pro reusable workflows receptu (README, Jak repo recept volá).

## v1.6.0

- Protected files neshodí PR, kterému chybí jen schválení `human-approved`. Job projde, chráněné cesty hlásí jako varování, souhrn běhu říká „Waiting for human approval“ a krok Human approval se přeskočí. Červená zůstává jen u skutečného nálezu (`never`, `generated`, chyba nastavení). Protected files proto není brána sloučení; sloučení bez schválení hlídá runner AIQ.
- Revoke approval drží schválení po pushi jen z běhu, ve kterém krok Human approval prošel; běh, který jen čekal na člověka, schválení nenese. Běh starší verze receptu bez toho kroku se hodnotí jako dosud.
- Kontrola vrací kód 3 (`WAITING_FOR_APPROVAL`), když chybí jen schválení; `checker/protected-files.mjs` exportuje `exitCode`.

## v1.5.0

- Fallow audit: Fallow, který repo instaluje (devDependency `fallow`), má přednost před vstupem `fallow-version`. Výchozí verze pro repo bez něj je 3.57.0 místo 3.28.0, která hlásila na PR všechny nálezy ve změněných souborech, ne jen ty, které PR přidal.
- Šablona `templates/dependabot.yml`: `cooldown` 7 dní v každém bloku; bezpečnostních aktualizací se netýká.
- Repa s receptem připnutým na SHA změnu dostanou až povýšením odkazu.

## v1.4.0

- Release PR z release-please (větev `release-please--*` ve stejném repu, autor z `releasePleaseAuthors`, výchozí `github-actions[bot]`) projde Protected files bez štítku `human-approved`, když soubory pod `approval` mění jen verzi (`version` nejvyšší úrovně v JSON, `version` v `[package]` nebo `[workspace.package]` v TOML). Popis v README, Release PR z release-please.
- Nový klíč `releasePleaseAuthors` v `.github/protected-files.json`.
- `checker/protected-files.mjs` exportuje `isReleasePullRequest` a `versionOnly`; `evaluate` přijímá příznak release PR a vrací `releaseVersions`. Otisk chráněné části (`fingerprint`) se nemění.

## v1.3.0

- Schválení `human-approved` se váže na chráněnou část změny (ADR-0010 v `ai-queue-runner`): push štítek odebere, jen když se změní seznam chráněných cest, které PR mění, nebo jejich obsah na společném předkovi se základní větví či na commitu PR. Push mimo chráněné cesty a sloučení základní větve do větve PR štítek nechají. Force-push, neúspěšný nebo nedoběhlý běh na předchozí hlavě a nečitelný seznam chráněných cest štítek odeberou; znovuotevření PR vždy. Popis v README, Schválení a jeho odebrání.
- Revoke approval běží před Protected files a rozhoduje za oba joby.
- Volající job musí přidat `actions: read`; bez něj workflow neprojde validací.
- `checker/protected-files.mjs` exportuje `fingerprint`, `sameFingerprint`, `fingerprintAt` a `approvalCarries`; `scripts/embed-checker.mjs` vkládá kontrolu do obou jobů.

## v1.2.0

- Gitleaks a Semgrep na push skenují jen pushnuté commity (`github.event.before`..pushnutý commit) a padají jen na nálezech, které přidají. Dřív na push Gitleaks skenoval celou historii a Semgrep celé repo, takže staré nálezy shodily main hned po merge.
- Push nové větve nebo force-push: skenují se commity, které nejsou na výchozí větvi. Push nové nebo force-pushnuté výchozí větve: celá historie pushnutého commitu s varováním.
- Nový vstup `full-scan`: úplný sken (Gitleaks přes celou historii všech větví, Semgrep přes celé repo) pro samostatné workflow (`workflow_dispatch`, `schedule`). Nálezy hlásí, job neshodí.
- Nový vstup `gitleaks-config`: cesta ke konfiguraci Gitleaks. Prázdné = automatické hledání jako dosud.

## v1.1.0

- Chráněné soubory: `shrinkOnly` pro YAML a pro jeden klíč souboru, cesty z `git diff -z`.

## v1.0.0

- Reusable workflow `ci.yml` (build a testy, Gitleaks, Semgrep, zizmor) a `protected-files.yml` (chráněné soubory).
