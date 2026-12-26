# CI recept

Společné CI pro repozitáře účtů `honzapav` a `Tempo-Ventures`. Recept se edituje v `Tempo-Ventures/ci-recipe`; `honzapav/ci-recipe` je jeho veřejná kopie se stejným obsahem (ADR-0004). Repa `Tempo-Ventures` volají Tempo recept, ostatní veřejnou kopii. Repo volá recept jako reusable workflow (`workflow_call`) z větve `main` (ADR-0002). Recept nemá kód aplikací. Kontroly CI nemají secrets a běží s tokenem jen pro čtení; kontrola Review používá secret `ANTHROPIC_API_KEY` a zapisuje komentáře, issues a souhrn své kontroly (viz Review).

## Co recept spouští

Workflow `ci.yml`:

| Job (název checku) | Kroky | Kdy |
|---|---|---|
| Build and test | instalace (npm nebo pnpm podle lockfilu), Biome (`biome ci`), typecheck, testy, build, Oxlint type-aware (jen když repo má `.oxlintrc.json`), Fallow audit (verze z repa, jinak 3.57.0) | push i PR; Fallow jen na PR a padá jen na nálezech, které PR přidá; na push do výchozí větve převezme výsledek PR se stejným stromem (viz níž) |
| Secrets (Gitleaks) | Gitleaks 8.30.1 (binárka, ověřený checksum) | PR: commity PR; push: pushnuté commity; úplný sken: celá historie, jen hlásí |
| SAST (Semgrep) | Semgrep CE 1.188.0, `p/default p/typescript p/secrets`, bez přihlášení, metriky vypnuté, padá od závažnosti ERROR | PR: jen nálezy, které PR přidá; push: jen nálezy, které přidají pushnuté commity; úplný sken: celé repo, jen hlásí |
| Workflows (zizmor) | zizmor 1.33.1 offline nad `.github/workflows` | push i PR |

Workflow `protected-files.yml`:

| Job | Co dělá |
|---|---|
| Protected files | Shodí PR, který mění chráněné soubory proti pravidlům (viz níž). PR, kterému chybí jen schválení, neshodí: job projde, krok Human approval se přeskočí a souhrn běhu říká „Waiting for human approval“. Pravidla jsou kód v tomhle repu, seznam cest je v repu aplikace a čte se ze základní větve. |
| Revoke approval | Po pushi odebere štítek `human-approved`, když se změnila chráněná část změny; po znovuotevření PR vždy (viz Schválení a jeho odebrání). Běží před Protected files. Jediný job s `pull-requests: write`. |

Workflow `review.yml`:

| Job | Co dělá |
|---|---|
| Review | Posoudí PR modelem Claude podle standardu review a výsledek dá jako závěr kontroly (viz Review). Běží po zelených kontrolách CI, jen na PR mimo draft. Kód PR čte, nespouští. |

## Runnery

V repech `Tempo-Ventures` běží joby na Ubicloudu: Build and test na `ubicloud-standard-4`, ostatní včetně Review na `ubicloud-standard-2`; repo musí mít nainstalovanou GitHub aplikaci Ubicloud. Jinde běží na `ubuntu-latest`. Jiný runner nastaví vstup `runner` (u `ci.yml` i `runner-small`); `ubuntu-latest` vrátí runner GitHubu.

## Jak repo recept volá

Ukázky jsou pro repo `Tempo-Ventures`. Repo jiného účtu píše všude `honzapav/ci-recipe` místo `Tempo-Ventures/ci-recipe`, včetně výjimky v `.github/zizmor.yml`.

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
      actions: read # Build and test čte běhy PR kvůli převzetí výsledku
    uses: Tempo-Ventures/ci-recipe/.github/workflows/ci.yml@main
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

# Změny štítku mají vlastní skupinu: nezruší běh po pushi, který rozhoduje o odebrání schválení,
# a běží po sobě v pořadí změn. Novější push ruší běh staršího pushe.
concurrency:
  group: protected-files-${{ github.ref }}${{ (github.event.action == 'labeled' || github.event.action == 'unlabeled') && '-label' || '' }}
  cancel-in-progress: ${{ github.event.action != 'labeled' && github.event.action != 'unlabeled' }}

jobs:
  guard:
    name: Guard
    permissions:
      contents: read
      actions: read # jen job Revoke approval: běh workflow na předchozí hlavě PR
      pull-requests: write # jen job Revoke approval
    uses: Tempo-Ventures/ci-recipe/.github/workflows/protected-files.yml@main
```

Chráněné soubory jsou ve vlastním workflow, aby změna štítku nespouštěla celý build. Skupina `concurrency` je závazná: běh po změně štítku nesmí zrušit běh po pushi (`synchronize`, `reopened`), který rozhoduje o odebrání schválení. Novější push starší běh po pushi zruší; zrušený běh se jako schválení nepočítá.

`.github/workflows/review.yml` v repu aplikace (cesta souboru, událost a názvy jsou závazné, viz Vazba kontroly na workflow):

```yaml
name: Review

on:
  pull_request_target: # zizmor: ignore[dangerous-triggers] recept kód PR nespouští; běží definice ze základní větve
    types: [opened, synchronize, reopened, ready_for_review]

permissions: {}

concurrency:
  group: review-${{ github.event.pull_request.number }}
  cancel-in-progress: true

jobs:
  review:
    name: Review
    permissions:
      contents: read
      pull-requests: write # komentáře review
      issues: write # issues pro nálezy mimo změnu
      checks: write # čtení kontrol CI, souhrn vlastní kontroly
    uses: Tempo-Ventures/ci-recipe/.github/workflows/review.yml@main
    secrets:
      ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
```

Recept se volá vždy na `@main`, bez SHA a bez komentáře verze. Job Workflows (zizmor) shodí CI repa, které recept volá jinak. Audit zizmor `unpinned-uses` to hlásí, proto má repo v `.github/zizmor.yml` výjimku jen pro reusable workflows receptu, které volá (zizmor nemá zástupný znak pro cestu uvnitř repa, každý workflow se uvádí zvlášť); ostatní akce zůstávají připnuté na hash:

```yaml
rules:
  unpinned-uses:
    config:
      policies:
        "Tempo-Ventures/ci-recipe/.github/workflows/ci.yml": ref-pin
        "Tempo-Ventures/ci-recipe/.github/workflows/protected-files.yml": ref-pin
        "Tempo-Ventures/ci-recipe/.github/workflows/review.yml": ref-pin
        "*": hash-pin
```

Názvy checků pro budoucí povinné kontroly: `CI / Build and test`, `CI / Secrets (Gitleaks)`, `CI / SAST (Semgrep)`, `CI / Workflows (zizmor)`, `Guard / Protected files`, `Review / Review`. `Guard / Protected files` jako povinná kontrola zastaví jen porušení pravidel, ne chybějící schválení (viz Schválení a jeho odebrání). Názvy jobů v receptu se nemění; repo drží názvy volajících jobů `CI`, `Guard` a `Review`.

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
| `reuse-pr-result` | `true` | Převzetí výsledku Build and test z PR se stejným stromem na push do výchozí větve. |
| `reuse-workflow` | prázdné | Workflow, jehož běhy PR se počítají, např. `.github/workflows/ci.yml`. Prázdné = volající workflow. Pro volajícího, který na PR neběží (brána nasazení) a předává stejné vstupy buildu. |
| `full-scan` | `false` | Úplný sken: Gitleaks přes celou historii všech větví, Semgrep přes celé repo. Nálezy hlásí, job neshodí. Jen pro samostatné workflow, ne pro push a PR. |

### Převzetí výsledku z PR

Na push do výchozí větve job Build and test přeskočí instalaci, Biome, typecheck, testy, build a Oxlint, když úspěšný běh PR prošel Build and test na stejném stromu. Job pak skončí úspěchem a do souhrnu zapíše odkaz na převzatý běh. Bezpečnostní joby běží vždy.

Běh PR se počítá, když:
- je to úspěšný běh stejného workflow (nebo `reuse-workflow`) z tohoto repa, ne z forku,
- strom jeho hlavy je stejný jako strom pushnutého commitu,
- commit, na kterém výchozí větev byla před pushem, je předkem jeho hlavy, takže PR byl aktuální vůči výchozí větvi,
- všechny joby Build and test v něm skončily úspěchem.

Všechno se čte z GitHubu, nic z toho, co běh hlásí o sobě. Stejný strom znamená stejné workflow jako na výchozí větvi, takže v PR běžely už sloučené definice. Když se shoda nenajde nebo cokoli selže, běží celý job.

Volající job potřebuje `actions: read`.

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
    uses: Tempo-Ventures/ci-recipe/.github/workflows/ci.yml@main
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

Vždy chráněné (`approval`), i bez souboru se seznamem, jsou jen pojistky ([ADR-0001](docs/adr/0001-vestavene-cesty-jen-pojistky.md)). Seznam repa je nemůže uvolnit.

| Co | Cesty |
|---|---|
| Celé `.github/` (workflow, akce, skripty volané z workflow, Dependabot, seznam chráněných cest) | `.github/**`; také `.github` nahrazené symlinkem nebo souborem |
| CODEOWNERS tam, kde ho GitHub čte | `.github/CODEOWNERS`, `CODEOWNERS`, `docs/CODEOWNERS` |
| Pravidla repa pro kontrolu Review | `REVIEW.md` v kořeni |
| Konfigurace skenerů | `.gitleaks.toml`, `.gitleaksignore`, `.semgrepignore`, `.semgrep/**`, `.semgrep.yml`, `.semgrep.yaml`, `.github/zizmor.yml`, `.github/zizmor.yaml`, `zizmor.yml`, `zizmor.yaml`; také `.semgrep` nahrazené symlinkem nebo souborem |
| Co smí agent spustit a kam dosáhne, v libovolné hloubce | celé `.claude/**` kromě textu instrukcí (viz níž), `.mcp.json`, `opencode.json`, `opencode.jsonc`, `.opencode/**`, `.agents/skills/**`, `.sandcastle/**`; také `.claude`, `.claude/rules`, `.opencode`, `.agents`, `.agents/skills` a `.sandcastle` nahrazené symlinkem nebo souborem |
| Cesta s řídicím znakem nebo oddělovačem řádků (U+0000–U+001F, U+007F–U+009F, U+2028, U+2029) | kdekoli, posuzuje se před seznamem repa; `never` blokuje dál |
| Cesta se segmentem, který normalizace NFKC změní na oddělovač nebo tečkový segment (obsahuje pak `/` nebo `\`, nebo je `.` či `..`; například U+FF0F, U+FF3C, U+FF0E, U+2024) | kdekoli, posuzuje se před seznamem repa; `never` blokuje dál |

Text instrukcí pro agenty vestavěně chráněný není: `CLAUDE.md`, `CLAUDE.local.md` a `AGENTS.md` kdekoli mimo cesty z tabulky, obsah `.claude/rules/` a `CLAUDE.md` přímo v `.claude/`. O výjimce v `.claude/` rozhoduje poslední `.claude` v cestě, takže chráněné zůstávají `.claude/rules/.claude/settings.json`, `.claude/rules/.mcp.json` i `.claude/x/CLAUDE.md`. Změnu instrukcí posuzuje jen kontrola Review (viz Review, Instrukce agentů). Repo, které je chce chránit, je uvede ve svém seznamu:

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
- každý změněný soubor pod `approval` ze seznamu repa mění jen verzi: liší se právě jeden řádek a na něm jen hodnota verze. V JSON (`.json`) je to `"version"` nejvyšší úrovně a zbytek dokumentu po rozboru zůstává stejný; v TOML (`.toml`, např. `Cargo.toml`) řádek `version = "…"` v tabulce `[package]` nebo `[workspace.package]`. Hodnota smí obsahovat jen písmena, číslice a `.+-`.

Jiná změna chráněného souboru v release PR, přidání nebo smazání souboru a změna vestavěně chráněné cesty dál potřebují štítek. Soubory mimo `approval` (CHANGELOG, manifest release-please) se posuzují jako v jakémkoli jiném PR.

Výchozí autor je `github-actions[bot]`, tedy release-please spuštěný s `GITHUB_TOKEN`. Repo, kde release-please běží s tokenem osoby (PAT), uvede v `.github/protected-files.json` login vlastníka tokenu:

```json
{
  "releasePleaseAuthors": ["honzapav"]
}
```

Seznam nahrazuje výchozí hodnotu; prázdný seznam výjimku vypne. Login z PAT používají i jiné nástroje stejného účtu, takže výjimku pod ním dostane každé PR z větve `release-please--*`, které mění jen verze.

Výjimka platí jen pro kontrolu Protected files. Chráněná část změny pro schválení (viz níž) se nemění: soubor, který prošel jako změna verze, do ní patří dál.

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

## Review

Kontrola `Review / Review` posoudí PR modelem Claude přes API Anthropic. Pravidla jsou ve standardu `review/standard-review.md`. Repo přidá vlastní pravidla v `REVIEW.md` v kořeni; čtou se ze základní větve.

### Kdy a nad čím běží

- Spouští se na `pull_request_target` (otevření, push, znovuotevření, převod z draftu), jen na PR mimo draft. Na jiné události se job přeskočí.
- Počká, až na commitu PR doběhnou kontroly CI (vstup `ci-checks`). Review proběhne, jen když všechny prošly.
- Posuzuje diff proti společnému předkovi se základní větví. Okolní kód čte na hlavě PR i na základní větvi.
- Zadání bere z issues téhož repa, na které odkazuje popis PR (`Closes #N`, `Fixes #N`, URL issue, nadpis `## Issue #N`).
- Kód PR jsou data. Job nemá checkout: commity stáhne jako objekty gitu do holého repozitáře a čte z nich. Nespouští nic z PR a neinstaluje jeho závislosti. Text z PR (diff, název, popis, zadání, obsah souborů) jde modelu jako označená data, ne jako pokyny; závěr kontroly, první řádek souhrnu a zápisy na GitHub určuje kód receptu z ověřeného JSON, ne text modelu.

### Hloubka

| Hloubka | Kdy | Úsilí modelu |
|---|---|---|
| lehká | změna do `light-max-lines` řádků mimo citlivé cesty | `medium`, nejvýš 8 kroků |
| hluboká | změna chráněné cesty (každý klíč `.github/protected-files.json` ze základní větve včetně `generated`, cesty chráněné vždy), instrukcí agentů (`CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.md`, `.claude/rules/**`, `.claude/CLAUDE.md`), migrace, oprávnění, peněz nebo cesty ze vstupu `sensitive-paths`; větší změna | `high`, nejvýš 24 kroků |

Migrace, oprávnění a peníze se poznají podle cesty (např. `migrations/`, `*.sql`, `auth`, `permissions`, `policy`, `roles`, `middleware`, `billing`, `invoice`, `faktur*`, `payment`, `platb*`, `pricing`, `stripe`). Cesty, které repo pojmenovává jinak, patří do `sensitive-paths`.

### Instrukce agentů

Instrukce agentů, které Guard nechrání (`CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.md`, `.claude/rules/**`, `.claude/CLAUDE.md`; viz Chráněné soubory), hlídá jen Review.

- Mezi citlivými soubory mají důvod „instrukce agentů, Guard nehlídá“ a vedou k hluboké review. Instrukce, které repo uvádí ve svém seznamu, jsou chráněná cesta.
- Když je PR mění, komentář review na PR i souhrn kontroly obsahují řádek, který tyto soubory jmenuje a říká, že je Guard nehlídá. V komentáři je první, v souhrnu hned za prvním řádkem. Řádek sestavuje kód receptu z cest, ne model, a komentář se zapíše i bez nálezu.
- Odebrání nebo oslabení pravidla či pojistky v instrukcích je podle standardu nález `major` s citací odebraného pravidla; doplnění a upřesnění se nehlásí.

### Výsledky

| Výsledek | Závěr kontroly | První řádek souhrnu kontroly | Zápis na PR |
|---|---|---|---|
| Bez blokujícího nálezu | úspěch | `Review: bez blokujícího nálezu` | poznámky (`major`, `minor`) jako komentáře review, pokud nějaké jsou; řádek o instrukcích agentů, když je PR mění |
| Blokující nález | selhání | `Review: blokující nález (N)` | inline komentáře na změněných řádcích a souhrn; nález mimo řádky diffu je v těle review |
| Review neproběhla | selhání | `Review neproběhla: <příčina>` | nic |

- Review se zapisuje jako komentář (`COMMENT`), nikdy jako schválení ani žádost o změny.
- Nález v kódu, který PR nemění, kontrolu neshodí. Založí issue se štítkem `needs-triage` a odkazem na PR, nejvýš pět na jednu review. Na jeden soubor je otevřená nejvýš jedna taková issue; další nález ve stejném souboru z jiného PR do ní přidá komentář.
- Příčiny neprovedené review: chybějící secret `ANTHROPIC_API_KEY`, vyčerpaný limit útraty, kredity, limit požadavků, neplatný klíč, výpadek nebo nedostupnost API, odmítnutí modelem, zkrácená nebo nevalidní odpověď modelu, červené nebo nedoběhlé CI, změna hlavy PR během běhu, selhání přípravy jobu.
- Po odstranění příčiny se job Review pouští znovu (Re-run). Platí i pro CI, které zezelenalo až po opakování bez nového pushe.
- Runner AIQ podle prvního řádku souhrnu rozliší nález od neprovedené review; při `Review neproběhla:` přejde na Codex review.
- Souhrn uvádí hloubku, model a spotřebu tokenů.

### Vstupy `review.yml`

| Vstup | Výchozí | Význam |
|---|---|---|
| `model` | `claude-opus-5-6` | Id modelu Claude. Na jiný model se automaticky nepřechází, ani při odmítnutí. |
| `ci-checks` | `^CI / ` | Regulární výraz názvů kontrol CI, na které review čeká. |
| `ci-timeout-minutes` | `30` | Jak dlouho review na CI čeká. |
| `sensitive-paths` | prázdné | Globy cest s hlubokou review, jeden na řádek. |
| `light-max-lines` | `200` | Největší změna (přidané a smazané řádky) s lehkou review. |
| `runner` | prázdné | Runner jobu; prázdné viz Runnery. |
| `node-version` | `24` | Verze Node.js skriptu review. |

Secret `ANTHROPIC_API_KEY` je secret organizace; volající ho předává výslovně. Volající job potřebuje `contents: read`, `pull-requests: write`, `issues: write` a `checks: write`; bez nich workflow neprojde validací. `checks: write` je nutné pro čtení kontrol CI a pro zápis souhrnu vlastní kontroly, ze kterého čte runner AIQ.

### Vazba kontroly na workflow

Check run se jménem `Review / Review` umí založit i jiné workflow s `checks: write`, třeba přidané v PR. Kdo podle kontroly slučuje (runner AIQ), uzná ji, jen když platí všechno:

1. Check run se jmenuje `Review / Review`, patří aplikaci `github-actions` a je na hlavě PR.
2. Check run je job workflow: `GET /repos/{repo}/actions/jobs/{id check runu}` vrátí job (pro check run založený přes API vrátí 404).
3. Běh toho jobu (`run_id`) má `path` `.github/workflows/review.yml` a `event` `pull_request_target`.

Běh na `pull_request_target` bere definici workflow ze základní větve PR, takže workflow změněné nebo přidané v PR takový běh nevytvoří. Repo proto drží:

- soubor volajícího workflow `.github/workflows/review.yml` s `name: Review`,
- jedinou událost `pull_request_target`,
- volající job `review` s `name: Review` (job receptu se jmenuje `Review`).

## Výjimky z nálezů

- Gitleaks: otisk nálezu do `.gitleaksignore` v repu aplikace. Vlastní konfiguraci mimo `.gitleaks.toml` (vstup `gitleaks-config`) přidejte do `approval` v `.github/protected-files.json`; mimo `.github/` je vestavěně chráněný jen `.gitleaks.toml`.
- Semgrep: komentář `nosemgrep: <id pravidla>` na řádku nebo `.semgrepignore`.
- zizmor: komentář `# zizmor: ignore[<audit>]` nebo `.github/zizmor.yml`.

Všechny tyto soubory jsou chráněné; výjimku schvaluje člověk štítkem.

## Dependabot

Dependabot je nastavení repa, recept ho nespouští. Šablona `templates/dependabot.yml` (bezpečnostní opravy, jeden seskupený PR) se kopíruje do `.github/dependabot.yml` a doplní o další adresáře s lockfilem (např. `/apps/web`, `cargo`).

## Změna receptu a nové verze

1. Změna jde přes PR do `Tempo-Ventures/ci-recipe`. Veřejná kopie se mění jen workflow `publish.yml` (po každé změně `main` a každou hodinu); PR do ní shodí Self-check. Každý PR potřebuje štítek `human-approved` od Honzy (`.github/protected-files.json` uvádí všechny cesty, kontrola `Guard / Protected files` z `guard.yml`) a zelený `Self-check`.
2. Merge do `main` je okamžitě účinný v repech `Tempo-Ventures` a po doběhnutí Publish ve všech, která volají veřejnou kopii (ADR-0002, ADR-0004). Změna vstupů, oprávnění nebo názvů kontrol musí být zpětně slučitelná.
3. Po merge Honza vytvoří tag `vX.Y.Z` na merge commitu jako značku v historii. Tagy jinak nikdo nevytváří; verzi, kterou repa používají, neurčují.
4. Runner AIQ čte kontrolu chráněných souborů (`checker/protected-files.mjs`) při běhu z `main` veřejné kopie; změna platí v runneru po doběhnutí Publish.
5. Standard review je `review/standard-review.md`.

Kontrola chráněných souborů je v `checker/protected-files.mjs`, kontrola Review v `review/` (`review.mjs`, standard, `package.json` a `package-lock.json` se SDK Anthropic). Do `protected-files.yml` a `review.yml` se vkládají příkazem `node scripts/embed-checker.mjs` (reusable workflow si nemůže stáhnout soubory ze soukromého Tempo receptu). CI receptu (`self-check.yml`) hlídá, že vložené kopie odpovídají, že do veřejné kopie nejde PR, spouští testy obou kontrol, actionlint a vlastní Gitleaks, Semgrep a zizmor.

Testy Review (`node --test review/review.test.mjs` po `npm ci` v `review/`) běží nad náhradou modelu i GitHubu a API nevolají. Skutečné volání modelu spouští jen ručně workflow `Review live` (`review-live.yml`, Actions → Run workflow): posoudí pevný ukázkový PR, na GitHub nic nezapíše a vypíše verdikt a spotřebu tokenů. Stojí peníze z API.

Third-party akce jsou pinnuté plným SHA, binárky (Gitleaks, zizmor, actionlint) ověřeným checksumem. Semgrep se instaluje z PyPI v pevné verzi. SDK Anthropic (`@anthropic-ai/sdk`) a jeho závislosti pinuje `review/package-lock.json` otisky balíčků; instalují se bez instalačních skriptů.
