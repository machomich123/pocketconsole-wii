# PocketConsole – testplan for iPhone

Dette er en testgren basert på V40. Ingen endringer i produksjon. Målet er å identifisere årsaken til avbruddet ved baneinnlasting med så få forsøk på telefonen som mulig.

## 1. Opptak og kontroll

- [x] Bekreft at det gamle Windows-opptaket viser 32 + 16 + 16 MiB i samme innsending (11962).
- [x] Aktiver lokal registrering med --capture-ops. Flagg uten verdi skal fungere.
- [x] Send delopptak hver 256. operasjon. Avvis manglende og uferdige grupper ved analyse.
- [x] Merk start og retur for deloverføringer. Skil mellom injiserte feil på 1, 16 og 32.
- [ ] Bekreft at markeringsdata kommer helt frem til disk under et faktisk prosessavbrudd. De siste 255 operasjonene i en ufullstendig gruppe og asynkrone meldinger kan fortsatt gå tapt.
- [ ] Kontrollmål med og uten opptak. Dersom én av variantene alene feiler, må opptakets påvirkning undersøkes.

Kjør fra wiiu med Node og Python. Bruk en ny lokal resultatmappe per kjøring. Ingen spillfiler, shaderinnhold eller enhetslogger skal legges i Git.

```sh
python source/tools/lab_preflight.py
node source/tools/test_lab.mjs
python source/tools/test_chunks.py
python source/tools/check_race_trace.py PATH_TO_NATIVE_TRACE_JSONL
```

## 2. Gjør PC-testen selvstendig

- [ ] Sammenlign samme oppstart på V35 og testgrenen. Registrer maskinbelastning, grafikkadapter, oppstartstrinn og tid til første tegning. En treg oppstart er ikke en reproduksjon av iPhone-feilen.
- [ ] Erstatt tidsstyrte trykk med kontrollerte tilstander fra bilde og emulator. Stopp ved ukjent skjerm. Bekreft løp med synlig bane og fremdrift etter gass.
- [ ] Krev fem løpsstarter på rad før en endring vurderes i hele spillet. Ingen ubevoktet gjentakelse ved feil. Stopp etter tre mislykkede oppstarter med samme årsak.

## 3. Lag et lite reproduksjonsprogram

- [ ] Ta opp avhengigheter, shaderkode, bindinger, data og levetid lokalt. Dagens metadata alene kan ikke spille av GPU-arbeidet.
- [ ] Sammenlign kontroll og kandidat med identiske data. Verifiser utdata og vent på fullført GPU-arbeid separat fra retur fra JavaScript.
- [ ] Test også tidligere belastning frem til overgangen. Et kaldt enkeltbilde kan gå glipp av opparbeidet ressursbruk.
- [ ] Reduser bare en sekvens som gjenskaper symptomet. Behold alle avhengigheter. Avvis ugyldige GPU-kall.

## 4. Kalibrer mot Apple

- [ ] Prøv WebKit med funksjonskontroll i en worker. Manglende adapter, JSPI eller annen nødvendig funksjon betyr at testen ikke støttes.
- [ ] Prøv pymobiledevice3 lokalt dersom en godkjent telefon blir tilgjengelig. Sjekk Safari først. Edge må selv eksponere innholdet for inspeksjon. Ikke kjør enhetstester uten tilkobling.
- [ ] Match tid, prosess og årsak med systemdata. Skill mellom WebContent, GPU-prosess, app og en fane som bare henger.
- [ ] Krev at kontrollen feiler og kandidaten passerer på samme målmiljø, med riktig bilde og respons. Ingen ny spillversjon på grunnlag av bare PC-tall.

Verktøy som vurderes er WebGPU Inspector, gpuweb/cts, pymobiledevice3 og libimobiledevice. Simulator og PC kan teste funksjon, men kan ikke bekrefte et fysisk Apple GPU-minnetak.
