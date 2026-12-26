# ADR-0003: Jeden recept ve dvou repech, Tempo-Ventures/ci-recipe je zrcadlo

Stav: nahrazen ADR-0004
Datum: 2026-12-23

## Kontext
Osobní repa volala `honzapav/ci-recipe`, repa Tempa `Tempo-Ventures/ci-recipe`. Oba recepty vznikly 8. 12. 2026 jako dvě kopie a změny se do nich psaly zvlášť, takže se rozešly: Tempo recept měl vestavěnou ochranu pojistek agentů, Review a ochranu receptu samotného, osobní ne. Runner AIQ přitom slučuje PR podle jedné kontroly chráněných souborů pro obě organizace.

`honzapav/ci-recipe` musí být veřejný: volají ho veřejná repa a GitHub veřejnému repu nedovolí volat reusable workflow ze soukromého repa. Repa Tempa volají recept v organizaci Tempo-Ventures.

## Rozhodnutí
Recept je jeden standard pro osobní i Tempo repa. Zdrojem je `honzapav/ci-recipe`. `Tempo-Ventures/ci-recipe` má vždy stejný obsah: workflow `mirror.yml` v něm každých 15 minut zkopíruje strom zdroje z `main` a pushne ho. Změny jdou jen přes PR do zdroje. Self-check zrcadla shodí CI, když se obsah od zdroje liší.

Co se mezi organizacemi liší, rozhoduje obsah podle vlastníka volajícího repa, ne rozdílné soubory: výchozí runner je v repech `Tempo-Ventures` Ubicloud, jinde `ubuntu-latest`.

Runner AIQ čte kontrolu chráněných souborů ze zdroje při běhu; kopii nemá.

## Důsledky
- Změna receptu je jeden PR do `honzapav/ci-recipe`. Ve zrcadle platí do 15 minut.
- Zrcadlo potřebuje secret `MIRROR_TOKEN` s právem zápisu obsahu a workflow jen do `Tempo-Ventures/ci-recipe`. Bez něj zrcadlení selže a CI zrcadla po další změně zdroje zčervená.
- Do receptu nepatří tajemství, interní adresy ani názvy neveřejných systémů.
- PR do zrcadla se neotevírají. Guard receptu v zrcadle neběží.
