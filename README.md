# CI recept

Společné CI pro repozitáře účtu `honzapav`. Repo volá recept jako reusable workflow (`workflow_call`) v pevné verzi (plný SHA commitu). Recept nemá kód aplikací ani secrets a běží s tokenem jen pro čtení.

Recept se přesune do organizace Firebird, až vznikne; repa pak změní cestu v `uses:`.

Standard, který recept zavádí, popisuje `docs/standard-ci.md` v `honzapav/honzapav-infrastructure`.

## Co recept spouští

Workflow `ci.yml`:

| Job (název checku) | Kroky | Kdy |
|---|---|---|
| Build and test | instalace (npm nebo pnpm podle lockfilu), Biome (`biome ci`), typecheck, testy, build, Oxlint type-aware (jen když repo má `.oxlintrc.json`), Fallow audit (verze z repa, jinak 3.57.0) | push i PR; Fallow jen na PR a padá jen na nálezech, které PR přidá |
| Secrets (Gitleaks) | Gitleaks 8.30.1 (binárka, ověřený checksum) | PR: commity PR; push: pushnuté commity; úplný sken: celá historie, jen hlásí |
| SAST (Semgrep) | Semgrep CE 1.188.0, `p/default p/typescript p/secrets`, bez přihlášení, metriky vypnuté, padá od závažnosti ERROR | PR: jen nálezy, které PR přidá; push: jen nálezy, které přidají pushnuté commity; úplný sken: celé repo, jen hlásí |
| Workflows (zizmor) | zizmor 1.33.1 offline nad `.github/workflows` | push i PR |

Workflow `protected-files.yml`:

| Job | Co dělá |
|---|---|
| Protected files | Shodí PR, který mění chráněné soubory proti pravidlům (viz níž). PR, kterému chybí jen schválení, neshodí: job projde, krok Human approval se přeskočí a souhrn běhu říká „Waiting for human approval“. Pravidla jsou kód v tomhle repu, seznam cest je v repu aplikace a čte se ze základní větve. |
| Revoke approval | Po pushi odebere štítek `human-approved`, když se změnila chráněná část změny; po znovuotevření PR vždy (viz Schválení a jeho odebrání). Běží před Protected files. Jediný job s `pull-requests: write`. |

## Jak repo recept volá

`.github/workflows/ci.yml` v repu aplikace:

```yaml
name: CI

on:
  push:
    branches: [main]
  pull_request:

permissions: {}

concurrency:
  group: ci-${{ github.ref }}
  cancel-in-progress: true

jobs:
  ci:
    name: CI
    permissions:
      contents: read
    uses: honzapav/ci-recipe/.github/workflows/ci.yml@main
    with:
      node-version: '22'
      typecheck-command: pnpm exec tsc -b
```

`.github/workflows/protected-files.yml` v repu aplikace:

```yaml
name: Protected files

on:
  pull_request:
    types: [opened, synchronize, reopened, labeled, unlabeled]

permissions: {}

concurrency:
  group: protected-files-${{ github.ref }}
  cancel-in-progress: true

jobs:
  guard:
    name: Guard
    permissions:
      contents: read
      actions: read # jen job Revoke approval: běh workflow na předchozí hlavě PR
      pull-requests: write # jen job Revoke approval
    uses: honzapav/ci-recipe/.github/workflows/protected-files.yml@main
```

Chráněné soubory jsou ve vlastním workflow, aby změna štítku nespouštěla celý build.

Recept se volá vždy na `@main`, bez SHA a bez komentáře verze. Job Workflows (zizmor) shodí CI repa, které recept volá jinak. Audit zizmor `unpinned-uses` volání na `@main` hlásí, proto má repo v `.github/zizmor.yml` výjimku jen pro reusable workflows receptu (zizmor nemá zástupný znak pro cestu uvnitř repa, každý workflow se uvádí zvlášť); ostatní akce zůstávají připnuté na hash:

```yaml
rules:
  unpinned-uses:
    config:
      policies:
        "honzapav/ci-recipe/.github/workflows/ci.yml": ref-pin
        "honzapav/ci-recipe/.github/workflows/protected-files.yml": ref-pin
        "*": hash-pin
```

Názvy checků pro budoucí povinné kontroly: `CI / Build and test`, `CI / Secrets (Gitleaks)`, `CI / SAST (Semgrep)`, `CI / Workflows (zizmor)`, `Guard / Protected files`. `Guard / Protected files` jako povinná kontrola zastaví jen porušení pravidel, ne chybějící schválení (viz Schválení a jeho odebrání). Názvy jobů v receptu se nemění; repo drží názvy volajících jobů `CI` a `Guard`.

### Vstupy `ci.yml`

| Vstup | Výchozí | Význam |
|---|---|---|
| `build-and-test` | `true` | `false` vypne celý Node job (repo v jiném jazyce, např. Swift). |
| `node-version` | `24` | Verze Node.js. |
| `pnpm-version` | prázdné | Verze pnpm, když `package.json` nemá `packageManager`. |
| `install-command` | prázdné | Vlastní instalace, např. `npm ci && npm ci --prefix apps/web`. Prázdné = `pnpm install --frozen-lockfile` nebo `npm ci`. |
| `cache`, `cache-dependency-path` | `true`, prázdné | Cache úložiště balíčků; víc lockfilů na řádcích. |
| `biome` | `true` | Biome. |
| `biome-scope` | `all` | `all` = `biome ci` nad celým repem; `changed` = na PR jen soubory, které PR mění (repo zatím není vyčištěné). |
| `biome-lint-all` | `true` | Při `changed` navíc `biome lint` nad celým repem. |
| `biome-args` | prázdné | Další argumenty, např. `--error-on-warnings`. |
| `typecheck-command`, `test-command`, `build-command` | `auto` | `auto` = skript `typecheck` / `test` / `build` z `package.json`, když existuje; `skip` = nespouštět; jinak shellový příkaz. |
| `fallow`, `fallow-version` | `true`, `3.57.0` | Fallow audit na PR. Fallow nainstalovaný repem (devDependency `fallow`) má přednost, takže CI audituje stejnou verzí jako vývojář a agent lokálně; vstup platí jen pro repo bez něj. |
| `oxlint` | `true` | Oxlint `--type-aware -c .oxlintrc.json`, jen když soubor existuje. Použije oxlint z repa, jinak pinnutou verzi. |
| `gitleaks`, `semgrep`, `zizmor` | `true` | Bezpečnostní joby. |
| `gitleaks-config` | prázdné | Cesta ke konfiguraci Gitleaks v repu. Prázdné = Gitleaks si ji najde sám (`.gitleaks.toml` v kořeni repa, jinak vestavěná pravidla). |
| `semgrep-configs`, `semgrep-severity` | `p/default p/typescript p/secrets`, `ERROR` | Sady pravidel a nejnižší závažnost, která shodí job. |
| `zizmor-min-severity` | `low` | Nejnižší závažnost zizmoru, která shodí job. |
| `full-scan` | `false` | Úplný sken: Gitleaks přes celou historii všech větví, Semgrep přes celé repo. Nálezy hlásí, job neshodí. Jen pro samostatné workflow, ne pro push a PR. |

Vstup `protected-files.yml`: `generated-check-command` – příkaz, který skončí 0, když soubory ze seznamu `generated` odpovídají výstupu generátoru (např. `node scripts/ds-drift.mjs --strict`). Běží v checkoutu PR bez instalace závislostí.

### Co Gitleaks a Semgrep skenují

Kontroly padají jen na tom, co změna přidá:

| Událost | Rozsah | Padá na nálezu |
|---|---|---|
| PR | commity od rozvětvení se základní větví | ano |
| push | commity mezi `github.event.before` a pushnutým commitem | ano |
| push nové větve nebo force-push | commity, které nejsou na výchozí větvi | ano |
| push nové nebo force-pushnuté výchozí větve, push větve bez společné historie s výchozí | celá historie pushnutého commitu (s varováním) | ano |
| `full-scan: true` nebo jiná událost než push a PR | celá historie všech větví, celé repo | ne, jen počet nálezů v souhrnu běhu a varování |

Když změna nepřidá žádný commit (nová větev na existujícím commitu), skeny skončí s poznámkou, že není co skenovat.

### Úplný sken

Úplný sken je samostatné workflow v repu aplikace, mimo push a PR, např. `.github/workflows/full-scan.yml`:

```yaml
name: Full scan

on:
  workflow_dispatch:
  schedule:
    - cron: '0 5 * * 1'

permissions: {}

jobs:
  scan:
    name: Full scan
    permissions:
      contents: read
    uses: honzapav/ci-recipe/.github/workflows/ci.yml@<plný SHA> # v1.2.0
    with:
      build-and-test: false
      zizmor: false
      full-scan: true
```

## Chráněné soubory

Seznam cest je v repu aplikace v `.github/protected-files.json`; kontrola ho čte ze základní větve, takže si ho PR sám neuvolní:

```json
{
  "immutable": ["supabase/migrations/*.sql"],
  "never": ["docs/specs/**"],
  "approval": ["scripts/ds-drift.mjs"],
  "shrinkOnly": ["checks/*-waivers.json", { "path": "pnpm-workspace.yaml", "key": "auditConfig" }],
  "generated": ["src/tempo-tokens.css"]
}
```

| Klíč | Pravidlo | Štítek `human-approved` |
|---|---|---|
| `immutable` | Soubor, který už je na základní větvi, se nemění, nepřejmenovává ani nemaže. Nový soubor projde. | schválí |
| `never` | Soubor na základní větvi se v PR nemění vůbec. Nový soubor projde. | nepomůže |
| `approval` | Jakákoli změna včetně přidání. | schválí |
| `shrinkOnly` | JSON nebo YAML smí jen ubývat (výjimky). Přidání nebo změna položky potřebuje štítek. Položka je glob (celý soubor) nebo `{ "path": <glob>, "key": <klíč nejvyšší úrovně> }`: jen ubývat smí ten klíč, zbytek souboru se mění volně. Soubory `.yaml`/`.yml` se porovnávají po rozboru parserem (`yaml` 2.9.1, ověřený checksum), takže novou položku neschová komentář, prázdný řádek ani kotva; zdvojený klíč nebo neplatný soubor je změna. | schválí |
| `generated` | Smazání neprojde; změna projde, jen když projde `generated-check-command`. | nepomůže |

Vždy chráněné (`approval`), i bez souboru se seznamem, jsou jen pojistky (ADR-0001 v `Tempo-Ventures/ci-recipe`). Seznam repa je nemůže uvolnit.

| Co | Cesty |
|---|---|
| Celé `.github/` (workflow, akce, skripty volané z workflow, Dependabot, seznam chráněných cest) | `.github/**`; také `.github` nahrazené symlinkem nebo souborem |
| CODEOWNERS tam, kde ho GitHub čte | `.github/CODEOWNERS`, `CODEOWNERS`, `docs/CODEOWNERS` |
| Pravidla repa pro kontrolu Review | `REVIEW.md` v kořeni |
| Konfigurace skenerů | `.gitleaks.toml`, `.gitleaksignore`, `.semgrepignore`, `.semgrep/**`, `.semgrep.yml`, `.semgrep.yaml`, `.github/zizmor.yml`, `.github/zizmor.yaml`, `zizmor.yml`, `zizmor.yaml`; také `.semgrep` nahrazené symlinkem nebo souborem |
| Co smí agent spustit a kam dosáhne, v libovolné hloubce | celé `.claude/**` kromě textu instrukcí (viz níž), `.mcp.json`, `opencode.json`, `opencode.jsonc`, `.opencode/**`, `.agents/skills/**`, `.sandcastle/**`; také `.claude`, `.claude/rules`, `.opencode`, `.agents`, `.agents/skills` a `.sandcastle` nahrazené symlinkem nebo souborem |
| Cesta s řídicím znakem nebo oddělovačem řádků (U+0000–U+001F, U+007F–U+009F, U+2028, U+2029) | kdekoli, posuzuje se před seznamem repa; `never` blokuje dál |
| Cesta se segmentem, který normalizace NFKC změní na oddělovač nebo tečkový segment (obsahuje pak `/` nebo `\`, nebo je `.` či `..`; například U+FF0F, U+FF3C, U+FF0E, U+2024) | kdekoli, posuzuje se před seznamem repa; `never` blokuje dál |

Text instrukcí pro agenty vestavěně chráněný není: `CLAUDE.md`, `CLAUDE.local.md` a `AGENTS.md` kdekoli mimo cesty z tabulky, obsah `.claude/rules/` a `CLAUDE.md` přímo v `.claude/`. O výjimce v `.claude/` rozhoduje poslední `.claude` v cestě, takže chráněné zůstávají `.claude/rules/.claude/settings.json`, `.claude/rules/.mcp.json` i `.claude/x/CLAUDE.md`. Repo, které je chce chránit, je uvede ve svém seznamu:

```json
{ "approval": ["**/CLAUDE.md", "**/CLAUDE.local.md", "**/AGENTS.md", "**/.claude/rules/**"] }
```

Porovnávání cest:

- Cesta se nejdřív rozdělí na segmenty podle `/` a normalizuje se každý segment zvlášť, takže normalizace nezmění, z jakých segmentů se cesta skládá, a `*` odpovídá skutečnému segmentu.
- Cesty i vzory se porovnávají po normalizaci Unicode NFKC. Vestavěné cesty navíc bez ohledu na velikost písmen, takže `.GitHub/workflows/ci.yml`, `.claude/ſettings.json`, `.mcp.jſon` a `.sandcaﬆle/x` jsou chráněné (APFS je při checkoutu zapíše na skutečná jména).
- Cesty ze seznamu repa se porovnávají s ohledem na velikost písmen.
- `*` a `**` pokrývají každý znak včetně konce řádku.

Cesty se čtou z `git diff -z`, takže pravidla platí i pro soubory s diakritikou nebo uvozovkami v názvu.

### Release PR z release-please

Release PR projde bez štítku `human-approved`, když platí všechno:

- head větev začíná `release-please--` a je ve stejném repu (ne fork),
- autor PR je jeden z loginů v `releasePleaseAuthors` (přesná shoda),
- každý změněný soubor pod `approval` mění jen verzi: liší se právě jeden řádek a na něm jen hodnota verze. V JSON (`.json`) je to `"version"` nejvyšší úrovně a zbytek dokumentu po rozboru zůstává stejný; v TOML (`.toml`, např. `Cargo.toml`) řádek `version = "…"` v tabulce `[package]` nebo `[workspace.package]`. Hodnota smí obsahovat jen písmena, číslice a `.+-`.

Jiná změna chráněného souboru v release PR, přidání nebo smazání souboru a změna vždy chráněné cesty dál potřebují štítek. Soubory mimo `approval` (CHANGELOG, manifest release-please) se posuzují jako v jakémkoli jiném PR.

Výchozí autor je `github-actions[bot]`, tedy release-please spuštěný s `GITHUB_TOKEN`. Repo, kde release-please běží s tokenem osoby (PAT), uvede v `.github/protected-files.json` login vlastníka tokenu:

```json
{
  "releasePleaseAuthors": ["honzapav"]
}
```

Seznam nahrazuje výchozí hodnotu; prázdný seznam výjimku vypne. Login z PAT používají i jiné nástroje stejného účtu, takže výjimku pod ním dostane každé PR z větve `release-please--*`, které mění jen verze.

### Schválení a jeho odebrání

Štítek `human-approved` dává jen člověk, který změnu viděl. Schválení platí pro chráněnou část změny: seznam chráněných cest, které PR mění, a u každé obsah na obou stranách změny – na společném předkovi se základní větví (nebo že tam soubor není) a na commitu PR (blob a mód souboru; smazaný soubor jako smazaný). Cestu PR mění, když se liší mezi commitem a jeho společným předkem se základní větví; přejmenování se počítá na staré i nové cestě. Soubor ze `shrinkOnly` do chráněné části patří, jen když z něj položky nejen ubývají.

Po pushi job Revoke approval porovná chráněnou část předchozí hlavy PR (`github.event.before`) a nové hlavy:

| Push | Štítek |
|---|---|
| mění jen nechráněné soubory | zůstane |
| sloučí základní větev do větve PR a chráněná část se nezmění | zůstane |
| změní obsah chráněného souboru, přidá chráněnou cestu nebo některou přestane měnit | odebrán |
| sloučí základní větev, která mezitím změnila chráněný soubor měněný v PR, i když verze z PR zůstane beze změny | odebrán |
| force-push, po kterém předchozí hlava není v repu | odebrán |
| workflow na předchozí hlavě neprošlo nebo nedoběhlo (zrušený běh, dva pushe těsně po sobě) | odebrán |
| workflow na předchozí hlavě prošlo, ale čekalo na schválení (krok Human approval přeskočen) | odebrán |
| seznam chráněných cest na základní větvi nejde přečíst nebo selže čtení z GitHubu | odebrán |

Znovuotevření PR štítek odebere vždy. Po odebrání člověk změnu posoudí a štítek přidá znovu. Recept štítek jen odebírá, nikdy ho nepřidává; bez štítku job Revoke approval neběží.

Stejnou definici chráněné části používá runner AIQ (`honzapav/ai-queue-runner`, ADR-0010) pro schválení commit statusem. Definice se v receptu a v runneru mění společně.

Protected files není brána sloučení: PR, který čeká na schválení, projde zeleně. Sloučení bez schválení hlídá runner AIQ (krok chráněných cest), ne povinná kontrola v GitHubu. Kdo slučuje mimo runner, schválení ověří sám.

Protected files čeká na Revoke approval a řídí se jeho rozhodnutím, takže check a štítek si odpovídají. Revoke approval nespouští kód z PR; čte objekty gitu a běhy workflow z API, u běhu na předchozí hlavě i výsledek kroku Human approval. Volající job potřebuje `actions: read`.

## Výjimky z nálezů

- Gitleaks: otisk nálezu do `.gitleaksignore` v repu aplikace. Vlastní konfiguraci mimo `.gitleaks.toml` (vstup `gitleaks-config`) přidejte do `approval` v `.github/protected-files.json`; chráněný je jen `.gitleaks.toml`.
- Semgrep: komentář `nosemgrep: <id pravidla>` na řádku nebo `.semgrepignore`.
- zizmor: komentář `# zizmor: ignore[<audit>]` nebo `.github/zizmor.yml`.

Všechny tyto soubory jsou chráněné; výjimku schvaluje člověk štítkem.

## Dependabot

Dependabot je nastavení repa, recept ho nespouští. Šablona `templates/dependabot.yml` (bezpečnostní opravy, jeden seskupený PR) se kopíruje do `.github/dependabot.yml` a doplní o další adresáře s lockfilem (např. `/apps/web`, `cargo`).

## Změna receptu a nové verze

1. Změna jde přes PR; mergovat smí jen po schválení Honzou.
2. Merge do `main` je okamžitě účinný ve všech volajících repech. Změna vstupů, oprávnění nebo názvů kontrol musí být zpětně slučitelná.
3. Po merge Honza vytvoří tag `vX.Y.Z` na merge commitu jako značku v historii. Verzi, kterou repa používají, tag neurčuje.
4. Kontrola chráněných souborů (`checker/`) má zdroj tady. Runner AIQ si ji čte z `main` tohoto veřejného repa, `Tempo-Ventures/ci-recipe` drží stejnou kopii a jeho self-check shodí každý rozdíl. Změna kontroly jde nejdřív sem, pak stejnou změnou do Tempo receptu.

Kontrola chráněných souborů je v `checker/protected-files.mjs` a do `protected-files.yml` se vkládá příkazem `node scripts/embed-checker.mjs` (reusable workflow si nemůže stáhnout soubory z privátního repa receptu). CI receptu (`self-check.yml`) hlídá, že vložená kopie odpovídá, spouští testy kontroly, actionlint a vlastní Gitleaks, Semgrep a zizmor.

Third-party akce jsou pinnuté plným SHA, binárky (Gitleaks, zizmor, actionlint) ověřeným checksumem. Semgrep se instaluje z PyPI v pevné verzi.
