# PDF-leser

PDF-leser for Windows og nettleser: les, overstrek og kommenter PDF-er, fyll ut skjema, sladd, slå sammen og del opp,
og gjør skannede dokumenter søkbare med OCR. Bygget med Electron, pdf.js (Mozilla),
pdf-lib, Tesseract OCR og MuPDF.

## Bruk i nettleseren

**[pdf.ak-kreativ.no](https://pdf.ak-kreativ.no)** har de fleste funksjonene, uten installasjon. Den passer
for PC-er der installasjon av programmer er sperret. PDF-ene behandles i nettleseren og lastes ikke opp noe sted.

Nettversjonen virker i Firefox, Edge og Chrome. Forskjellen ligger i hvordan filer lagres:

- **Edge og Chrome:** «Lagre» skriver rett tilbake til filen, og «Del opp» kan lagre i en mappe du velger.
- **Firefox:** «Lagre» laster ned en ny kopi, og «Del opp» legger filene i nedlastingsmappen. En kopi av
  filene du åpner, blir også lagret i nettleseren. Derfor virker «Nylig åpnet», og fanene kommer tilbake neste
  gang du åpner siden. Kopiene slettes når filen fjernes fra «Nylig åpnet».

Ellers er dette annerledes enn i Windows-appen:

- Du velger skriver og tosidig utskrift i nettleserens utskriftsvindu.
- Språkdata til OCR hentes fra jsDelivr første gang du bruker OCR.
- Etter første besøk virker siden også uten nett, inkludert OCR med språk du har brukt før.

I Edge og Chrome kan nettversjonen installeres som app fra adresselinjen («Installer PDF-leser»). Da kan den
åpne .pdf-filer direkte.

## Last ned Windows-appen

Hent `PDF-leser-Setup.exe` under [Releases](https://github.com/Arildkr/pdfleser/releases/latest)
og kjør den. Installasjonsprogrammet er ikke kodesignert, så Windows viser «Windows beskyttet PC-en».
Trykk **Flere opplysninger → Kjør likevel**.

Appen ser etter nye versjoner på GitHub og laster dem ned i bakgrunnen. Oppdateringen installeres
når du lukker appen, eller med en gang hvis du trykker «Start på nytt nå».

Laget av [AK-Kreativ](https://ak-kreativ.no). Kontakt: post@ak-kreativ.no

## Bygge selv

```
npm install
npm run dev     # utvikling (Vite + Electron)
npm run dist    # bygger installasjonsprogram: release/PDF-leser-Setup.exe
npm run dev:web    # nettversjonen i utviklingsmodus
npm run build:web  # bygger nettversjonen til dist-web/ (Firebase Hosting, se firebase.json)
npm test           # enhetstester (hefte, passord, komprimering, utflating)
npm run test:web   # nettlesertest av dist-web/ (PW_CHANNEL=msedge for å bruke Edge)
```

Installasjonsprogrammet lager snarvei på skrivebordet og i Start-menyen, og registrerer PDF-leser som
program for .pdf. Gjør den til standard: høyreklikk en PDF → Åpne med → Velg en annen app → PDF-leser → Alltid.

`npm run install-local` er en reserveløsning for PC-er med Smart App Control på (som blokkerer usignerte
.exe-filer). Den bruker den signerte `electron.exe` uendret.

## Funksjoner

- **Utseende:** faner i tittellinjen, samlet verktøygruppe, søkefelt alltid synlig, og en flytende linje
  nederst med sidetall, zoom og visningsvalg. Skrift: Inter (følger med appen).
- **Visning:** faner, miniatyrer, bokmerker, vedlegg, zoom (Ctrl+hjul, tilpass bredde/side), rotering,
  kontinuerlig / én side / vannrett / rutenett, oppslag med to sider, lesemoduser (natt, sepia, gråtoner),
  lyst/mørkt tema (knappen øverst til høyre bytter med ett klikk), presentasjon (F5), fullskjerm, husker side og zoom per fil.
- **Merknader** i sidepanelet: alle merknader med sitert tekst, kommentar og forfatter. Klikk for å
  hoppe dit, søppelbøtte for å slette.
- **Søk** med treffteller, store/små bokstaver, hele ord og aksenter.
- **Markering:** overstrykning (tekst eller frihånd), penn, tekstbokser, bilder/signatur. Lagres som
  vanlige PDF-merknader som andre programmer også kan lese.
- **Sladding:** dra felt over det som skal bort, merk tekst og velg «Merk for sladding», eller søk og
  merk alle forekomster av et ord. «Bruk sladding» fjerner tekst, bildepiksler og streker under feltene
  permanent (MuPDF), og kan fjerne metadata. Bokmerketitler og vedlegg endres ikke.
- **Skjema:** utfyllbare PDF-skjema kan fylles ut og lagres (tekst, avkrysning, lister). Skript i
  skjemaet kjøres ikke.
- **Sider:** dra miniatyrene i sidepanelet for å flytte sider, eller organiser (dra for ny rekkefølge, roter, slett, dupliser, sett inn fra fil/tom side),
  slå sammen (med sideintervaller og bokmerke per fil), del opp (hver side, hver N. side, intervaller,
  etter bokmerker), trekk ut sider.
- **OCR:** gjør skannede sider søkbare med et usynlig tekstlag. Originalbildet beholdes uendret.
  Sider som ligger på skrå/sidelengs blir oppdaget. Språkdata lastes ned første gang og lagres
  i `%APPDATA%\PDF-leser\ocr-sprak`.
- **Utskrift:** velg skriver, sider, eksemplarer, tosidig, farge/svart-hvitt, papir, skalering og
  automatisk rotering, med forhåndsvisning av hvert ark. **Masseutskrift** av mange filer i én kø.
  **2 eller 4 sider per ark**, og **hefte**: sidene ordnes slik at arkene kan brettes på midten og stiftes
  (skrives ut tosidig, vend på kortsiden). Arkene kan også lagres som PDF.
- **Gjør filen mindre:** bilder skaleres ned og komprimeres, og skrifter kuttes til tegnene som brukes.
  Tre nivåer, og du ser ny størrelse før du lagrer.
- **Lag PDF av bilder:** velg eller dra inn bilder (f.eks. bilder av ark tatt med mobilen), sorter dem og velg
  papirstørrelse. «Dokumentmodus» fjerner skygger og gjør bakgrunnen hvit.
- **Sidetall, topptekst og vannmerke:** sidetall i flere formater og plasseringer, egen tekst øverst/nederst
  (med dato og filnavn), og diagonalt vannmerke (f.eks. UTKAST).
- **Beskjær sider:** dra rammen eller la appen finne margene, for alle sider eller hver side for seg.
- **Lagre sider som bilder:** PNG eller JPG i 96, 150 eller 300 ppi.
- **Passord og beskyttelse:** lag en kopi med passord for å åpne, eller som hindrer utskrift, kopiering eller
  endring (AES-256). Låste filer kan låses opp. «Flat ut» gjør merknader og skjemafelt til en fast del av siden.
- **Les høyt:** leser dokumentet side for side, med naturlige norske stemmer (Piper, kjører lokalt på PC-en).
  Stemmen lastes ned første gang (ca. 80 MB) og virker deretter uten nett. Windows-stemmene og Edges
  nettstemmer kan også velges. Fart kan justeres.
- **Leselinjal:** demper alt utenom en smal stripe som følger musen.
- **Angre:** Ctrl+Z / Ctrl+Y angrer også endringer i selve filen (sider, overstrykninger, sidetall,
  beskjæring osv.), de 20 siste.
- **Eksporter til Word (.docx):** teksten flyter som vanlige avsnitt (ikke tekstbokser), med overskrifter,
  fet/kursiv, farger, punktlister og bilder. Bokser og rutenett i PDF-en blir Word-tabeller med samme farge
  og ramme; bokser side om side blir én tabellrad. Topp-/bunntekst og sidetall fjernes. Skannede sider
  må kjøres gjennom OCR først (appen tilbyr det).
- **Egenskaper:** vis og rediger tittel, forfatter, emne og nøkkelord.
- **Høyreklikk** i dokumentet: kopier, overstryk, stryk over, understrek, søk etter markert tekst,
  slett merknad og sideoperasjoner. Høyreklikk på en miniatyr: roter, dupliser, slett, sett inn tom side,
  lagre eller skriv ut siden.
- **Endret av et annet program:** filen lastes inn på nytt automatisk; har du ulagrede endringer,
  får du velge. Du får også beskjed hvis filen blir slettet eller flyttet.
- **Faner gjenopprettes** ved oppstart (kan slås av under Visning). Sidepanelet kan dras bredere.

## Struktur

- `electron/main.cjs` – vindu, meny, filer, utskriftsvindu, OCR (tesseract.js i Node)
- `electron/redact.mjs` – sladding med MuPDF (lastes ved behov)
- `electron/docx-export.mjs` – eksport til Word (MuPDF leser tekst/vektorer, `docx` skriver filen)
- `electron/pdf-tools.mjs` – komprimering, passord og utflating med MuPDF
- `electron/preload.cjs` – `window.api`
- `src/js/app.js` – faner, verktøylinje, søk, visningsvalg, kommandoer
- `src/js/doc-tab.js` – ett dokument: pdf.js-visning, sidepanel, lagring
- `src/js/annot-panel.js` – merknadspanelet
- `src/js/tools/` – sideverktøy, OCR, utskrift, egenskaper, sladding, høytlesning m.m.
- `src/js/imposition.js` – flere sider per ark og hefte
- `src/js/print-page.js` – skjult utskriftsvindu som renderer sidene

## Kjente begrensninger

- Når du endrer sider i en passordbeskyttet fil, lagres resultatet uten passord. Legg på passordet igjen
  under «Passord og beskyttelse» om du trenger det.

## Lisens

PDF-leser er fri programvare under **GNU Affero General Public License v3.0 eller nyere**
(se [LICENSE](LICENSE)), fordi sladdingen bruker MuPDF (AGPL-3.0). Andre biblioteker: pdf.js og
tesseract.js (Apache-2.0), pdf-lib, docx og onnxruntime-web (MIT), Inter (SIL OFL). Høytlesningen bruker
Piper-uttale med eSpeak NG (GPL-3.0, lastes ned ved behov) og stemmene «Vox» (rasmusjs/nb_NO-vox-medium)
og «Talesyntese» (Piper, data fra Språkbanken), begge CC0.
