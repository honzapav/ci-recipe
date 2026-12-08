# CI recept

Společné CI pro repozitáře účtu `honzapav`. Repo volá recept jako reusable workflow (`workflow_call`) v pevné verzi (plný SHA commitu). Recept nemá kód aplikací ani secrets a běží s tokenem jen pro čtení.

Recept se přesune do organizace Firebird, až vznikne; repa pak změní cestu v `uses:`.

Standard, který recept zavádí, popisuje `docs/standard-ci.md` v `honzapav/honzapav-infrastructure`.

## Co recept spouští

Workflow `ci.yml`:

| Job (název checku) | Kroky | Kdy |
|---|---|---|
| Build and test | instalace (npm nebo pnpm podle lockfilu), Biome (`biome ci`), typecheck, testy, build, Oxlint type-aware (jen když repo má `.oxlintrc.json`), Fallow audit 3.28.0 | push i PR; Fallow jen na PR a padá jen na nálezech, které PR přidá |
| Secrets (Gitleaks) | Gitleaks 8.30.1 (binárka, ověřený checksum) | PR: commity PR; push: celá historie |
| SAST (Semgrep) | Semgrep CE 1.188.0, `p/default p/typescript p/secrets`, bez přihlášení, metriky vypnuté, padá od závažnosti ERROR | PR: jen nálezy, které PR přidá; push: celé repo |
| Workflows (zizmor) | zizmor 1.33.1 offline nad `.github/workflows` | push i PR |

Workflow `protected-files.yml`:

| Job | Co dělá |
|---|---|
| Protected files | Shodí PR, který mění chráněné soubory (viz níž). Pravidla jsou kód v tomhle repu, seznam cest je v repu aplikace a čte se ze základní větve. |
| Revoke approval | Po pushi nebo znovuotevření PR odebere štítek `human-approved`. Jediný job s `pull-requests: write`. |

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
    uses: honzapav/ci-recipe/.github/workflows/ci.yml@<plný SHA> # v1.0.0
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
      pull-requests: write # jen job Revoke approval
    uses: honzapav/ci-recipe/.github/workflows/protected-files.yml@<plný SHA> # v1.0.0
```

Chráněné soubory jsou ve vlastním workflow, aby změna štítku nespouštěla celý build.

Názvy checků pro budoucí povinné kontroly: `CI / Build and test`, `CI / Secrets (Gitleaks)`, `CI / SAST (Semgrep)`, `CI / Workflows (zizmor)`, `Guard / Protected files`. Názvy jobů v receptu se nemění; repo drží názvy volajících jobů `CI` a `Guard`.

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
| `fallow`, `fallow-version` | `true`, `3.28.0` | Fallow audit na PR. |
| `oxlint` | `true` | Oxlint `--type-aware -c .oxlintrc.json`, jen když soubor existuje. Použije oxlint z repa, jinak pinnutou verzi. |
| `gitleaks`, `semgrep`, `zizmor` | `true` | Bezpečnostní joby. |
| `semgrep-configs`, `semgrep-severity` | `p/default p/typescript p/secrets`, `ERROR` | Sady pravidel a nejnižší závažnost, která shodí job. |
| `zizmor-min-severity` | `low` | Nejnižší závažnost zizmoru, která shodí job. |

Vstup `protected-files.yml`: `generated-check-command` – příkaz, který skončí 0, když soubory ze seznamu `generated` odpovídají výstupu generátoru (např. `node scripts/ds-drift.mjs --strict`). Běží v checkoutu PR bez instalace závislostí.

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

Vždy chráněné (`approval`), i bez souboru se seznamem: `.github/workflows/**`, `.github/actions/**`, `.github/protected-files.json`, `.gitleaks.toml`, `.gitleaksignore`, `.semgrepignore`, `.github/zizmor.yml`, `zizmor.yml`.

Štítek dává jen člověk, který změnu viděl. Push nebo znovuotevření PR štítek odebere.

Cesty se čtou z `git diff -z`, takže pravidla platí i pro soubory s diakritikou nebo uvozovkami v názvu.

## Výjimky z nálezů

- Gitleaks: otisk nálezu do `.gitleaksignore` v repu aplikace.
- Semgrep: komentář `nosemgrep: <id pravidla>` na řádku nebo `.semgrepignore`.
- zizmor: komentář `# zizmor: ignore[<audit>]` nebo `.github/zizmor.yml`.

Všechny tyto soubory jsou chráněné; výjimku schvaluje člověk štítkem.

## Dependabot

Dependabot je nastavení repa, recept ho nespouští. Šablona `templates/dependabot.yml` (bezpečnostní opravy, jeden seskupený PR) se kopíruje do `.github/dependabot.yml` a doplní o další adresáře s lockfilem (např. `/apps/web`, `cargo`).

## Změna receptu a nové verze

1. Změna jde přes PR; mergovat smí jen po schválení Honzou.
2. Po merge Honza vytvoří tag `vX.Y.Z` na merge commitu. Tagy jinak nikdo nevytváří.
3. Repa přejdou na novou verzi změnou SHA a komentáře `# vX.Y.Z` ve svém workflow. Je to změna workflow, takže potřebuje štítek `human-approved`.

Kontrola chráněných souborů je v `checker/protected-files.mjs` a do `protected-files.yml` se vkládá příkazem `node scripts/embed-checker.mjs` (reusable workflow si nemůže stáhnout soubory z privátního repa receptu). CI receptu (`self-check.yml`) hlídá, že vložená kopie odpovídá, spouští testy kontroly, actionlint a vlastní Gitleaks, Semgrep a zizmor.

Third-party akce jsou pinnuté plným SHA, binárky (Gitleaks, zizmor, actionlint) ověřeným checksumem. Semgrep se instaluje z PyPI v pevné verzi.
