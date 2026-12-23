# ADR-0001: Vestavěně chráněné cesty: jen pojistky

Stav: přijat
Datum: 2026-12-12

## Kontext

Kontrola `Guard / Protected files` má cesty, které chrání vždy, bez ohledu na seznam repa. Od verze 1.0.0 to jsou workflow, lokální akce, seznam chráněných cest a konfigurace skenerů. Verze 1.4.0 k nim přidala instrukce pro agenty v libovolné hloubce: `CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.md`, `.mcp.json` a vše pod `.claude/`.

Vlastník 12. 12. 2026 rozhodl (ADR-0015 v `ai-queue-runner`), že schválení předem (`human-approved`) je potřeba jen u změn pojistek, podle krátkého seznamu cest. Ostatní se slučuje po zeleném CI a kontrole Review. Migrace dat hlídá pojistka při nasazení, ne cesta.

Vestavěná ochrana instrukcí je s tím v rozporu. PR, který upraví `CLAUDE.md` nebo pravidlo v `.claude/rules/`, má červený Guard, runner ho ke schválení nepošle a PR se vrací agentovi jako selhané CI bez konce.

Zvažované možnosti:

- **Nechat vestavěnou ochranu instrukcí.** Žádná změna receptu. Runner by musel instrukce posílat ke schválení a rozhodnutí vlastníka by neplatilo.
- **Uvolnit instrukce i celé `.claude/`.** Nejméně schvalování. Bez člověka by šla změnit i nastavení, hooky a definice, které určují, co agent spustí a kam dosáhne.
- **Chránit v `.claude/` jen vyjmenované konfigurační cesty** (`settings*.json`, `hooks`, `agents`, `skills`, `commands`). Nová konfigurační cesta nástroje (pluginy, plánované úlohy, spouštění) by byla volná, dokud ji někdo nedoplní.
- **Chránit celé `.claude/` a uvolnit jen text instrukcí.** Výjimka je krátká a vyjmenovaná; co v `.claude/` přibude, je chráněné samo.

## Rozhodnutí

Vestavěně chráněné jsou jen pojistky. O každé cestě rozhoduje otázka, zda soubor může změnit, co smí agent spustit nebo kam dosáhne, ne jeho název. Sada se mění společně s pevným základem runneru AIQ (`src/slouceni.js`, ADR-0015 v `ai-queue-runner`).

Vždy pod `approval`, bez ohledu na velikost písmen, seznam repa je nemůže uvolnit:

- Celé `.github/**`: workflow, lokální akce, skripty volané z workflow, Dependabot, seznam chráněných cest.
- CODEOWNERS na všech třech místech, kde ho GitHub čte: `.github/CODEOWNERS`, `CODEOWNERS`, `docs/CODEOWNERS`.
- `REVIEW.md` v kořeni: pravidla repa pro kontrolu Review.
- Konfigurace skenerů: `.gitleaks.toml`, `.gitleaksignore`, `.semgrepignore`, `.semgrep/**`, `.semgrep.yml`, `.semgrep.yaml`, `zizmor.yml`, `zizmor.yaml` (a `.github/zizmor.yml`, `.github/zizmor.yaml` jako součást `.github/`).
- Konfigurace spouštění a oprávnění agentů, v libovolné hloubce:
  - celé `.claude/**` kromě textu instrukcí: oprávnění, hooky, definice agentů, skillů a příkazů, pluginy, plánované úlohy a vše, co v `.claude/` přibude,
  - `.mcp.json`, `opencode.json`, `opencode.jsonc`, `.opencode/**`: připojené servery, nástroje a pluginy,
  - `.agents/skills/**`: skilly projektu, které načítá opencode, včetně přiložených skriptů,
  - `.sandcastle/**`: sandbox, ve kterém agent běží.
- `.github`, `.semgrep`, `.claude`, `.claude/rules`, `.opencode`, `.agents`, `.agents/skills` a `.sandcastle` jako symlink nebo soubor, aby je nešlo přesměrovat na nechráněné místo.
- Každá cesta s řídicím znakem nebo oddělovačem řádků (U+0000–U+001F, U+007F–U+009F, U+2028, U+2029), v každém repu a před seznamem repa.
- Každá cesta se segmentem, který normalizace NFKC změní na oddělovač nebo tečkový segment (obsahuje pak `/` nebo `\`, nebo je `.` či `..`; například U+FF0F, U+FF3C, U+FF0E, U+2024), v každém repu a před seznamem repa. Taková cesta by po normalizaci měla jiné segmenty než ve skutečnosti a mohla by spadnout do výjimky pro instrukce.

Vestavěně chráněný není text instrukcí: `CLAUDE.md`, `CLAUDE.local.md` a `AGENTS.md` kdekoli mimo cesty výše, obsah `.claude/rules/` a `CLAUDE.md` přímo v `.claude/`. O výjimce v `.claude/` rozhoduje poslední `.claude` v cestě: `.claude/rules/.claude/settings.json`, `.claude/rules/.mcp.json` a `.claude/x/CLAUDE.md` jsou chráněné. Repo, které chce instrukce chránit, je uvede ve svém `.github/protected-files.json`.

Porovnávání cest:

- Cesta se rozdělí na segmenty podle `/` a normalizuje se každý segment zvlášť.
- Cesty i vzory se porovnávají po normalizaci Unicode NFKC, vestavěné cesty navíc malými písmeny. APFS zapíše `.claude/ſettings.json`, `.mcp.jſon` a `.sandcaﬆle/x` při checkoutu na skutečná jména, proto jsou chráněné.
- `*` a `**` ve vzorech pokrývají každý znak včetně konce řádku.

Seznam repa se dál čte ze základní větve.

Tento ADR nenahrazuje žádný přijatý ADR. Pravidlo z verze 1.4.0 „instrukce pro agenty mění jen člověk“ ADR nemělo; přestává platit pro text instrukcí uvedený výše. ADR-0010 v `ai-queue-runner` (vazba schválení na chráněnou část změny) platí beze změny, chráněná část se počítá z této sady cest.

## Důsledky

- Instrukce pro agenty hlídá jen kontrola Review. Agent může v PR změnit pravidla, kterými se řídí on i další agenti, a člověk změnu předem nevidí.
- Review má pro instrukce tři opatření:
  - soubor uvede mezi citlivými s důvodem „instrukce agentů, Guard nehlídá“ a čte ho v hluboké review,
  - komentář review na PR začíná řádkem, který změněné instrukce jmenuje a říká, že je Guard nehlídá; řádek sestavuje kód z cest a zapíše se i bez nálezu,
  - standard review hodnotí odebrání nebo oslabení pravidla či pojistky jako `major` s citací odebraného pravidla; doplnění a upřesnění se nehlásí.
- Posouzení obsahu instrukcí je úsudek modelu, ne deterministická pojistka. Nález `major` sloučení nebrání.
- Seznam cest pro hlubokou review bere Review z kontroly Guard (`protectedByGuard`, `isInstructionFile`). Vlastní seznam Review nemá, takže se oba nerozejdou.
- Proti verzi 1.4.0 až 1.7.1 ubývá schvalování u `CLAUDE.md`, `AGENTS.md` a pravidel v `.claude/rules/`.
- Přibývá schvalování u zbytku `.github/` (například `dependabot.yml`, šablony issues a PR), `REVIEW.md`, CODEOWNERS, variant konfigurace Semgrep a zizmor, konfigurace opencode, `.agents/skills/` a `.sandcastle/`.
- Volající repa přejdou změnou SHA; vstupy, oprávnění a názvy kontrol se nemění. Repo, které chce instrukce chránit, doplní svůj seznam.
- Runner AIQ obnoví kopii kontroly v `src/vendor/ci-recipe/`, jinak se jeho pravidlo a Guard rozejdou.
- Standard review je `review/standard-review.md`.

## Co rozhodnutí znovu otevře

- Změna instrukcí, která oslabí pojistku nebo pravidlo, projde přes Review bez nálezu.
- Formát instrukcí začne nést oprávnění nebo spouštěný kód (například hlavička pravidla s povolením nástrojů).
- Schválení změn v `.claude/` mimo oprávnění a hooky nebo ve zbytku `.github/` bude převážně zbytečné.
- Nástroj začne číst instrukce z další cesty v `.claude/` nebo konfiguraci z cesty mimo tuto sadu.
