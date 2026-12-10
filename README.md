# PDF-leser

En PDF-leser for Windows uten reklame. Bygget med Electron, pdf.js (Mozilla), pdf-lib og Tesseract OCR.

## Kom i gang

```
npm install
npm run dev     # utvikling (Vite + Electron)
npm run dist    # bygger installasjonsprogram: release/PDF-leser Setup <versjon>.exe
```

Installasjonsprogrammet lager snarvei på skrivebordet og i Start-menyen, og registrerer PDF-leser som
program for .pdf. Gjør den til standard: høyreklikk en PDF → Åpne med → Velg en annen app → PDF-leser → Alltid.

`npm run install-local` er en reserveløsning for PC-er med Smart App Control på (som blokkerer usignerte
.exe-filer). Den bruker den signerte `electron.exe` uendret.

## Funksjoner

- **Visning:** faner, miniatyrer, bokmerker, vedlegg, zoom (Ctrl+hjul, tilpass bredde/side), rotering,
  kontinuerlig / én side / vannrett / rutenett, oppslag med to sider, lesemoduser (natt, sepia, gråtoner),
  lyst/mørkt tema, presentasjon (F5), fullskjerm, husker side og zoom per fil.
- **Søk** med treffteller, store/små bokstaver, hele ord og aksenter.
- **Markering:** overstrykning (tekst eller frihånd), penn, tekstbokser, bilder/signatur. Lagres som
  vanlige PDF-merknader som andre programmer også kan lese.
- **Sider:** organiser (dra for ny rekkefølge, roter, slett, dupliser, sett inn fra fil/tom side),
  slå sammen (med sideintervaller og bokmerke per fil), del opp (hver side, hver N. side, intervaller,
  etter bokmerker), trekk ut sider.
- **OCR:** gjør skannede sider søkbare med et usynlig tekstlag. Originalbildet beholdes uendret.
  Sider som ligger på skrå/sidelengs blir oppdaget. Språkdata lastes ned første gang og lagres
  i `%APPDATA%\PDF-leser\ocr-sprak`.
- **Utskrift:** velg skriver, sider, eksemplarer, tosidig, farge/svart-hvitt, papir, skalering og
  automatisk rotering. **Masseutskrift** av mange filer i én kø.
- **Egenskaper:** vis og rediger tittel, forfatter, emne og nøkkelord.
- **Høyreklikk** i dokumentet: kopier, overstryk, stryk over, understrek, søk etter markert tekst,
  slett merknad og sideoperasjoner. Høyreklikk på en miniatyr: roter, dupliser, slett, sett inn tom side,
  lagre eller skriv ut siden.
- **Faner gjenopprettes** ved oppstart (kan slås av under Visning). Sidepanelet kan dras bredere.

## Struktur

- `electron/main.cjs` – vindu, meny, filer, utskriftsvindu, OCR (tesseract.js i Node)
- `electron/preload.cjs` – `window.api`
- `src/js/app.js` – faner, verktøylinje, søk, visningsvalg, kommandoer
- `src/js/doc-tab.js` – ett dokument: pdf.js-visning, sidepanel, lagring
- `src/js/tools/` – sideverktøy, OCR, utskrift, egenskaper
- `src/js/print-page.js` – skjult utskriftsvindu som renderer sidene

## Kjente begrensninger

- Krypterte/låste PDF-er kan leses og markeres, men ikke organiseres, slås sammen eller deles opp.
- Stryk over/understrek kan ikke angres med Ctrl+Z (slett dem med høyreklikk i stedet).
