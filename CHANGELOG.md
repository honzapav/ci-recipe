# Changelog

Verze označuje tag `vX.Y.Z`, který vytváří Honza po merge.

## v2.1.0

- Recept se edituje v `Tempo-Ventures/ci-recipe`; workflow `publish.yml` ho po každé změně a každou hodinu kopíruje do veřejného `honzapav/ci-recipe` (ADR-0004). Workflow `mirror.yml` zaniká. PR do veřejné kopie shodí Self-check.

## v2.0.0

- `honzapav/ci-recipe` a `Tempo-Ventures/ci-recipe` mají stejný obsah. Zdrojem je `honzapav/ci-recipe`, Tempo recept je zrcadlo: workflow `mirror.yml` do něj každých 15 minut zkopíruje `main` zdroje a self-check zrcadla shodí CI, když se obsah liší (ADR-0003). Historie verzí níže je historie Tempo receptu; osobní recept měl do v1.7.0 vlastní číslování a je jejím podmnožinou.
- Vstupy `runner`, `runner-small` a `runner` u Review a kontroly chráněných souborů mají výchozí hodnotu prázdnou: v repech `Tempo-Ventures` znamená Ubicloud jako dřív, jinde `ubuntu-latest`.
- Standard review je `review/standard-review.md` v receptu.
- Výpis rozhodnutí o schválení (`--approval-carries`), změněných generovaných kopií a chyby seznamu chráněných cest kóduje konce řádků, takže cesta z PR nezačne příkaz workflow.

## v1.14.0

- Job Workflows (zizmor) shodí CI repa, které volá recept na jiném odkazu než `@main`.

## v1.13.0

- Protected files neshodí PR, kterému chybí jen schválení `human-approved`. Job projde, chráněné cesty hlásí jako varování, souhrn běhu říká „Waiting for human approval“ a krok Human approval se přeskočí. Červená zůstává jen u skutečného nálezu (`never`, `generated`, chyba nastavení). Protected files proto není brána sloučení; sloučení bez schválení hlídá runner AIQ.
- Revoke approval drží schválení po pushi jen z běhu, ve kterém krok Human approval prošel; běh, který jen čekal na člověka, schválení nenese. Běh starší verze receptu bez toho kroku se hodnotí jako dosud.
- Kontrola vrací kód 3 (`WAITING_FOR_APPROVAL`), když chybí jen schválení; `checker/protected-files.mjs` exportuje `exitCode`.
- Repa s receptem `@main` změnu dostanou hned po sloučení.

## v1.12.0

- Review: výchozí model je `claude-opus-5-6` místo `claude-opus-5-5`, za stejnou cenu. Model vyžaduje, aby organizace API uchovávala data 30 dní; bez toho API požadavek odmítne a review neproběhne.
- Review: odpověď, která neodpovídá schématu (`schema_enforcement_failed`), se jednou vyžádá znovu. Napodruhé skončí jako `Review neproběhla: výstup modelu neodpovídá schématu`.

## v1.11.0

- Fallow audit: Fallow, který repo instaluje (devDependency `fallow`), má přednost před vstupem `fallow-version`, stejně jako u Oxlintu. Výchozí verze pro repo bez něj je 3.57.0 místo 3.28.0. Verze 3.28.0 hlásila na PR všechny nálezy ve změněných souborech, ne jen ty, které PR přidal, takže PR s velkým rozsahem padal na cizím dluhu, zatímco lokální audit novější verzí prošel.
- Šablona `templates/dependabot.yml`: `cooldown` 7 dní v každém bloku. Nová verze balíčku se navrhne až týden po vydání; bezpečnostních aktualizací se odklad netýká. Repa šablonu přebírají vlastním PR, spolu s `minimumReleaseAge` (pnpm) nebo `min-release-age` (npm) v repu.

## v1.10.0

- Release PR z release-please (větev `release-please--*` ve stejném repu, autor z `releasePleaseAuthors`, výchozí `github-actions[bot]`) projde Protected files bez štítku `human-approved`, když soubory pod `approval` ze seznamu repa mění jen verzi (`version` nejvyšší úrovně v JSON, `version` v `[package]` nebo `[workspace.package]` v TOML). Vestavěně chráněné cesty, přidání a smazání souboru dál potřebují štítek. Popis v README, Release PR z release-please.
- Nový klíč `releasePleaseAuthors` v `.github/protected-files.json`. Sémantika je stejná jako v `honzapav/ci-recipe` 1.4.0, takže seznam platný v jednom receptu platí i v druhém.
- `checker/protected-files.mjs` exportuje `isReleasePullRequest`, `versionOnly`, `RELEASE_BRANCH_PREFIX` a `DEFAULT_RELEASE_AUTHORS`; `parseConfig` vrací `releasePleaseAuthors`; `evaluate` přijímá příznak release PR a vrací `releaseVersions`. Otisk chráněné části (`fingerprint`) se nemění.
- Volající repa nic nemění: identitu PR (`HEAD_REF`, `PR_AUTHOR`, `HEAD_REPO`, `REPO`) předává kontrole reusable workflow.
- Po vydání runner AIQ obnoví kopii kontroly v `src/vendor/ci-recipe/`. Dokud to neudělá, nesmí žádné repo přidat `releasePleaseAuthors` do svého seznamu: starší kopie neznámý klíč odmítne a runner v takovém repu přestane slučovat.

## v1.9.0

- Volající repa odkazují na workflows receptu jako `@main`, bez SHA a bez komentáře verze (ADR-0002). Merge do `main` receptu je okamžitě účinný ve všech volajících repech; tagy zůstávají jako značky.
- Přechod: v každém `uses: Tempo-Ventures/ci-recipe/.github/workflows/…` nahradit `@<SHA> # vX.Y.Z` za `@main` a přidat do `.github/zizmor.yml` výjimku `unpinned-uses` pro volané workflows receptu (README, Jak repo recept volá). Vstupy, oprávnění ani názvy kontrol se nemění.
- Chráněné soubory, volající workflow: skupina `concurrency` dává běhům po změně štítku vlastní skupinu, ve které běží po sobě (README, Jak repo recept volá). Dřív běh po změně štítku zrušil rozběhnutý běh po pushi dřív, než rozhodl o odebrání schválení, a sám prošel se štítkem z doby před pushem. Reusable workflow skupinu nemá, opravu potřebuje `protected-files.yml` každého volajícího repa. Běh po změně štítku a běh po pushi se už navzájem neruší.
- Každá změna receptu potřebuje štítek `human-approved`: `.github/protected-files.json` uvádí pod `approval` všechny cesty a nový workflow `guard.yml` pouští na PR receptu kontrolu `Guard / Protected files` ve verzi z `main`.

## v1.8.0

- Chráněné soubory: vestavěně chráněné jsou jen pojistky (ADR-0001). Text instrukcí pro agenty štítek `human-approved` sám od sebe nevyžaduje: `CLAUDE.md`, `CLAUDE.local.md` a `AGENTS.md` kdekoli, obsah `.claude/rules/` a `CLAUDE.md` přímo v `.claude/`. Jejich změnu posuzuje jen kontrola Review.
- Vestavěně chráněné, bez ohledu na velikost písmen a seznam repa:
  - celé `.github/**` (dřív jen `workflows/`, `actions/`, `protected-files.json` a `zizmor.yml`),
  - `CODEOWNERS`, `docs/CODEOWNERS`, `REVIEW.md` v kořeni,
  - `.gitleaks.toml`, `.gitleaksignore`, `.semgrepignore`, `.semgrep/**`, `.semgrep.yml`, `.semgrep.yaml`, `zizmor.yml`, `zizmor.yaml`,
  - v libovolné hloubce celé `.claude/**` kromě textu instrukcí, `.mcp.json`, `opencode.json`, `opencode.jsonc`, `.opencode/**`, `.agents/skills/**`, `.sandcastle/**`,
  - `.github`, `.semgrep`, `.claude`, `.claude/rules`, `.opencode`, `.agents`, `.agents/skills` a `.sandcastle` jako soubor nebo symlink.
- O výjimce pro instrukce v `.claude/` rozhoduje poslední `.claude` v cestě: `.claude/rules/.claude/settings.json`, `.claude/rules/.mcp.json` a `.claude/x/CLAUDE.md` zůstávají chráněné.
- Nově potřebuje štítek PR, který mění cokoli dalšího v `.github/` (například `dependabot.yml`, šablony issues), `REVIEW.md`, CODEOWNERS, varianty konfigurace Semgrep a zizmor, konfiguraci opencode, `.agents/skills/` nebo `.sandcastle/`.
- Porovnávání cest: cesty i vzory po normalizaci Unicode NFKC, vestavěné cesty navíc malými písmeny. `.claude/ſettings.json`, `.mcp.jſon` a `.sandcaﬆle/x` jsou chráněné. `*` a `**` pokrývají každý znak včetně konce řádku.
- Cesta s řídicím znakem nebo oddělovačem řádků (U+0000–U+001F, U+007F–U+009F, U+2028, U+2029) potřebuje štítek v každém repu.
- Cesta se normalizuje po segmentech. Cesta se segmentem, který normalizace NFKC změní na oddělovač nebo tečkový segment (obsahuje pak `/` nebo `\`, nebo je `.` či `..`; například U+FF0F, U+FF3C, U+FF0E, U+2024), potřebuje štítek v každém repu.
- Repo, které chce instrukce agentů chránit dál, je uvede pod `approval` ve svém `.github/protected-files.json`, například `**/CLAUDE.md`, `**/AGENTS.md`, `**/.claude/rules/**`. Příklad je v README, Chráněné soubory.
- Přechod z 1.6.0 a novějších: stačí změnit SHA a komentář verze. Vstupy, oprávnění ani názvy kontrol se nemění.
- Review: chráněné cesty pro hloubku review určuje `protectedByGuard` z `checker/protected-files.mjs`, stejný kód jako Guard, včetně cest pod klíčem `generated`. Volající `review.yml` změní SHA.
- Review: instrukce agentů, které Guard nechrání, mají mezi citlivými soubory důvod „instrukce agentů, Guard nehlídá“ a vedou k hluboké review. Když je PR mění, komentář review na PR začíná řádkem, který je jmenuje; komentář se zapíše i bez nálezu a řádek je i v souhrnu kontroly za prvním řádkem.
- Standard review (`review/standard-review.md`): odebrání nebo oslabení pravidla či pojistky v instrukcích agentů je `major` s citací odebraného pravidla; doplnění a upřesnění se nehlásí. Stejnou změnu potřebuje `docs/standard-review.md` v `tempo-infrastructure-management`.
- `checker/protected-files.mjs` exportuje `AGENT_CONFIG_FILES`, `INSTRUCTION_FILES`, `isAgentConfig`, `isClaudeConfig`, `isAlwaysApproval`, `isBuiltIn`, `isInstructionFile`, `hasControlChar`, `hasUnsafeSegment`, `protectedByGuard` a `protectedForReview`. `parseConfig` už vestavěné cesty do `approval` nepřidává; uplatňuje je `evaluate`.
- Výpis kontroly Protected files kóduje cestu a zprávu v příkazech workflow (`::error file=…`), takže konec řádku v cestě nezačne nový příkaz.
- Po vydání runner AIQ obnoví kopii kontroly v `src/vendor/ci-recipe/`.

## v1.7.1

- Review: nález se souborem, který nejde zařadit, už neshodí celou review jako „Review neproběhla“. Model dostane výčet takových nálezů jednou zpět k opravě. Co zůstane, kontrola zařadí sama: nález v PR k nezměněnému souboru je veden jako nález k celému PR, nález mimo změnu k souboru, který na hlavě PR není, jako nález v PR. Závažnost se nemění a žádný nález se neztrácí, blokující nález dál blokuje. Úpravy jsou v souhrnu pod nadpisem „Úpravy nálezů“.

## v1.7.0

- Nové reusable workflow `review.yml` s jobem `Review` (ADR-0047 a ADR-0049 v tempo-infrastructure-management): review PR modelem Claude přes API Anthropic podle `docs/standard-review.md`. Volání, vstupy a výsledky popisuje README, Review.
- Repo přidá `.github/workflows/review.yml` na `pull_request_target` s oprávněními `contents: read`, `pull-requests: write`, `issues: write`, `checks: write` a předá secret `ANTHROPIC_API_KEY`. Kontrola se jmenuje `Review / Review`.
- Závěr kontroly: bez blokujícího nálezu úspěch; blokující nález selhání s komentáři na PR; nález mimo změnu issue `needs-triage`; neprovedená review selhání se souhrnem začínajícím `Review neproběhla: <příčina>`.
- Ruční workflow `Review live` pro jedno skutečné volání modelu nad ukázkovým PR.
- `scripts/embed-checker.mjs` vkládá i kontrolu Review do `review.yml`.

## v1.6.0

- Schválení `human-approved` se váže na chráněnou část změny (ADR-0010 v `ai-queue-runner`): push štítek odebere, jen když se změní seznam chráněných cest, které PR mění, nebo jejich obsah na společném předkovi se základní větví či na commitu PR. Push mimo chráněné cesty a sloučení základní větve do větve PR štítek nechají. Force-push, neúspěšný nebo nedoběhlý běh na předchozí hlavě a nečitelný seznam chráněných cest štítek odeberou; znovuotevření PR vždy. Popis v README, Schválení a jeho odebrání.
- Revoke approval běží před Protected files a rozhoduje za oba joby.
- Volající job musí přidat `actions: read`; bez něj workflow neprojde validací.
- `checker/protected-files.mjs` exportuje `fingerprint`, `sameFingerprint`, `fingerprintAt` a `approvalCarries`; `scripts/embed-checker.mjs` vkládá kontrolu do obou jobů.

## v1.5.0

- Joby běží na runnerech Ubicloud (ADR-0048 v tempo-infrastructure-management): Build and test na `ubicloud-standard-4`, skeny a chráněné soubory na `ubicloud-standard-2`. Vstupy `runner` a `runner-small` (`ci.yml`) a `runner` (`protected-files.yml`) runner přepíšou; `ubuntu-latest` vrátí GitHub.

## v1.4.0

- Chráněné soubory: instrukce pro agenty (`CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.md`, `.mcp.json`, `.claude` i `.claude/**`, v libovolné hloubce, bez ohledu na velikost písmen) potřebují vždy štítek `human-approved`. Seznam repa je nemůže uvolnit. Hláška agentovi řekne, ať změnu vrátí a návrh pravidla napíše do popisu PR pod nadpis „Návrh pravidla“.

## v1.3.0

- Build and test na push do výchozí větve převezme výsledek PR se stejným stromem a přeskočí instalaci, Biome, typecheck, testy, build a Oxlint. Podmínky a ověření popisuje README, Převzetí výsledku z PR.
- Nové vstupy `reuse-pr-result` (výchozí `true`) a `reuse-workflow`.
- Volající job musí přidat `actions: read`; bez něj workflow neprojde validací.

## v1.2.0

- Gitleaks a Semgrep na push skenují jen pushnuté commity (`github.event.before`..pushnutý commit) a padají jen na nálezech, které přidají. Dřív na push Gitleaks skenoval celou historii a Semgrep celé repo, takže staré nálezy shodily main hned po merge.
- Push nové větve nebo force-push: skenují se commity, které nejsou na výchozí větvi. Push nové nebo force-pushnuté výchozí větve: celá historie pushnutého commitu s varováním.
- Nový vstup `full-scan`: úplný sken (Gitleaks přes celou historii všech větví, Semgrep přes celé repo) pro samostatné workflow (`workflow_dispatch`, `schedule`). Nálezy hlásí, job neshodí.
- Nový vstup `gitleaks-config`: cesta ke konfiguraci Gitleaks. Prázdné = automatické hledání jako dosud.

## v1.1.0

- Chráněné soubory: `shrinkOnly` pro YAML a pro jeden klíč souboru, cesty z `git diff -z`.

## v1.0.0

- Reusable workflow `ci.yml` (build a testy, Gitleaks, Semgrep, zizmor) a `protected-files.yml` (chráněné soubory).
