# PocketConsole – testplan for iPhone

Grand Prix med CPU-motstandere er hovedtesten for Mario Kart 8. Målet er 60 FPS uten synlige hakk og stabil innlasting på fysisk iPhone. PC-testene måler innlasting og bildeflyt hver for seg. Time Trials brukes som en egen kontroll når vi undersøker hva CPU-motstanderne endrer.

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

## Automated testing on Windows and on iPhone

For a free Windows baseline, run the synthetic WebGPU workload from the repo root:

    python wiiu/source/tools/host_lab.py --out path-to-local-results

Pass a saved GPU lab upload with `--reference path-to-log.json` to compare workload completion and interval distributions. Use `--backend system` for a separate desktop hardware run. Both reports identify the backend. The tests verify WebGPU operation ordering, bounded workloads and local result recovery. Desktop timings and memory estimates do not certify Metal performance or iOS process limits.

The game-input replay accepts a complete GitHub upload as well as a local full report. It requires a privately available, local WUA. It injects recorded input into Chromium and reports whether the recorded resource counts were reached. A successful input sequence still needs visual confirmation of the game state since a different boot or menu duration can change input meaning.

    python wiiu/source/tools/replay_run.py path-to-log.json --game path-to-local-game.wua --out path-to-local-results --frame-replay --strict-race --race-reference checked-race.png

Use `--thread-check` to request a guest-thread snapshot during a first-draw stall. If the WASM runtime services the request, the app forwards the thread and core rows to `guest-threads.json` through a Playwright binding. A missing snapshot does not identify the blocked guest thread.

On Windows, use `--headed --backend system --host-capabilities` to compare the desktop GPU and compositor with the headless replay. MK8 advanced beyond the initial two-frame stall with these options. The replay still requires a verified race screenshot for a passing result.

If replayed input lands in a first-run game dialog, `--guided-only --race-wait 8 --drive-seconds 60` runs the default menu selections from launch. Inspect the resulting screenshots for the course intro and driving before comparing performance. Keep the same menu path and acceleration duration when comparing pipeline options.

Add `--measure-race --target-fps 30` to record a 512-present window after the acceleration hold. Inspect `race-gas2.png` and `measured-race.png` to confirm the window starts and ends on the track. This window records mean FPS, longest gap and modulo-64 gap counts. The whole-run histogram still includes startup and loading.

Use `--preset smooth` to compare with the report's original preset. For marked measurements the loopback server enables the existing frame probe in either preset. It does not alter checkout files. `chromium-gpu.json` records Chromium's GPU inventory and backend details for each run.

For an opponent-free control, pass `--solo-menu-reference` with a screenshot of MK8's mode menu showing Grand Prix selected and Time Trials beneath it. Use a screenshot from the same replay viewport. The runner checks both menu labels before moving down. Inspect the `time-trial-selected.png` and track screenshots to confirm the mode, course and absence of a ghost. Add `--drive-during-measurement` to hold acceleration during the marked window, and use the same input setting in the corresponding Grand Prix run.

For a longer cadence check, `--race-windows 3` records three 512-frame windows without screenshots between them. Each report is written to `marked-race-windows.jsonl` as soon as that window finishes. The FPS gate evaluates every completed window separately. Compare the modulo-64 counts across windows and inspect scene differences before attributing a frame-rate change to an emulator option.

To check game speed separately from FPS, read the Time Trials HUD in `race-gas2.png` and `measured-race.png`. Pass those clocks to `python wiiu/source/tools/frame_budget.py path-to-run/guided-checkpoints.jsonl 0:44.416 1:11.690`. The result is approximate because the screenshot and wall-clock sample occur in consecutive browser calls.

For repeated Time Trials timing runs, use `--race-hud-reference` with a verified screenshot from the same viewport. The timing gate checks the coin icon and lap flag even as the scenery behind the HUD changes. Use the exact scene comparison and GPU pixel regressions separately to check rendering.

With `psutil` installed, `--host-memory` samples the Chromium process tree every two seconds and writes per-process resident and private bytes to `host-memory.jsonl`. Resident pages can be shared across processes. These samples do not include the iPhone process model or Metal memory accounting.

`--vsync 0` and `--vsync 1` select the desktop Cemu presentation setting. `--spin-command-processor` selects the existing command processor test mode through the loopback app and is for an isolated PC comparison. In a WASM build with the expanded command processor markers, `nativeZone` values 1–4 distinguish an empty command ring, `WAIT_REG_MEM`, a memory semaphore and HLE flip wait. Older WASM builds report 1 for all four.

`--runtime-build` accepts an isolated directory containing `cemu_web-mobile.js`, `cemu_web-1792m.wasm` and `cemu_web-1792m-microcache.wasm`. The loopback server serves those three files in place of the checkout copies. The JavaScript bundle must retain the mobile shims and match the binary's imports, exports and Emscripten `ASM_CONSTS` addresses. Run the first-draw and marked-race checks before using a rebuilt pair for comparisons.

    python wiiu/source/tools/prepare_runtime_replay.py build-output/cemu_web.js build-output/cemu_web.wasm --out new-isolated-runtime

The preparation command checks the WASM import and export names against the existing build, keeps the mobile shims and updates the known `ASM_CONSTS` address. It also prepares the 16 MiB cache variant. An unexpected runtime layout fails preparation and requires updated mobile glue.

The replay verdict includes `periodic_stall_probes` for matching gaps still in the bounded slow-frame history. A probe after frame N describes the gap before frame N+1. `first_thread_line_delay_ms` measures when the first guest-thread row reached the page after a request. Compare that delay with the remaining gap before treating the dump as evidence of what happened during the stall.

Use `--grand-prix-menu-reference` with a screenshot of the mode menu showing Grand Prix selected. This confirms the mode menu before advancing. For interrupted phone reports with `loadTail`, `--require-load-envelope` also requires one sampled PC presentation gap to reach both the recorded pipeline increase and the estimated live texture size. `envelope-comparison.json` reports the closest PC gap. This measures workload coverage separately from race pacing. A matching load envelope measures WebGPU resource estimates and cannot confirm an iOS termination reason.

Run `python wiiu/source/tools/host_lab.py --race-load --backend system --out race-load.json` to exercise the V118 phone counters with synthetic WebGPU work. The test initializes 71 MiB of textures, then increases the allocation to 145 MiB and builds 379 unique pipelines within a planned 6.8-second burst without presenting a frame. It streams checkpoints to `race-load.progress.jsonl`. The shader workload uses synthetic shaders and targets resource-count coverage.

With a newer diagnostic kernel, `--trace-guest-alarms` adds the active guest alarm callback and the default Core 1 `OSSleepTicks` deadline to each thread snapshot. A negative `remainingTicks` means the requested guest-time deadline has passed. `--verify-stop` tests opening and cancelling the in-game Stop dialog, then confirming and recovering the saved stopped report after reload. Its result is written separately to `stop-check.json`.

Use `--jit-limits MODULES KIB HITS` to compare budgets without changing the preset, the release assets, or deferred JIT activation. Verify `actualConfig.jitCaps` and the native limits in the saved report before comparing results. Run each budget alone and check both the periodic gaps and game-clock speed.

The `racejit` URL flag enables the targeted MK8 comparison with `profile=smooth`. It keeps the existing load gate, uses a 30-module and 3072 KiB budget, and queues the measured recorder routine first if its instruction fingerprint matches. The run report records `jit.focusMatched`. In the replay runner, pass `--preset smooth --set-flag racejit` to exercise the release configuration.

Add `gpsteady` to that profile to exercise the Grand Prix candidate. During steady drawing it starts a background fence below the existing submission limit. Loading keeps the ordinary queue waits and can trigger additional 48 ms breaks between pipeline batches. The report includes `backgroundFences`, `steadyWaits`, and `loadPauses` so each path can be checked separately. For a Grand Prix comparison use the same game, cup, engine class, warm-up frames and host configuration for each version.

The closest hardware comparison uses a real iPhone with Safari, ideally the same software version and hardware. Apple's supported Safari WebDriver setup uses a connected Mac. The free pymobiledevice3 CDP bridge is a Windows candidate with a compatible Apple Mobile Device Service, USB pairing and Web Inspector enabled. Verify device discovery and accessibility with a Safari tab on the connected device before depending on the bridge. Third-party browser tabs may require their app to expose inspectable WebKit targets. Verify native file selection separately and use PocketConsole's locally saved game where possible. No real-device session was available for verification in this workspace.

Use `python -m playwright install webkit` followed by `python wiiu/source/tools/webkit_preflight.py` to check the Windows WebKit port. Playwright WebKit 27.2 exposed shared memory and both WASM JSPI APIs on this PC. It exposed no `navigator.gpu` in either browser mode. Use it for browser compatibility checks that can run without WebGPU.

When that device path is available, start with the short GPU suite, capture the app's private log and the relevant device termination report, then automate repeated game-state checkpoints. Keep the local archive and device diagnostics outside Git. Use iPhone evidence for Jetsam, thermals, driver regressions and actual frame pacing. Apple explicitly documents that Xcode Simulator uses the Mac GPU and does not reproduce the device memory and CPU limits.

### Parallel Windows regression runs

Run a batch of independent checks on Windows. The output folder must be new so its result files describe exactly one batch.

    python wiiu/source/tools/test_matrix.py --workers 4 --out path-to-new-results

Add two browser workloads with `--gpu-runs 2 --browser-workers 2`. Use `--gpu-backend software` to request SwiftShader or leave the default system adapter selection. Both workers use isolated Chromium instances and produce individual logs and full local reports. Concurrent runs check correctness and bounded work. For timing, run `host_lab.py` alone.

With a locally available game archive and a saved report, add `--game game.wua --report run.json`. This replays the same input sequence in the logged configuration and in two comparisons with serial pipeline compilation or the fast-yield shortcut disabled. Restrict the batch with `--case baseline`, `--case serial` or `--case no-fast-yield`. The runner does not fetch or upload game data, and the current reports do not prove that a replay drove the exact same race section. Check the screenshots and progress evidence.

Recommended order: run local regressions for each change, run an isolated measurement on the host for shortlisted changes, and use a real iPhone only to confirm hardware differences. Host profiles simulate capabilities, load and fault scenarios. They do not reproduce Apple's proprietary driver, system memory pressure or Jetsam.

### Release checks and negative controls

    python wiiu/source/tools/test_matrix.py --workers 4 --device-checks --out path-to-new-results

This runs a real, disposable Chromium renderer termination and reopens the PocketConsole recorder to verify that its last saved run is still readable. It also injects a quarter-size canvas copy and a missing 3D slice copy, then checks that the negative controls fail at the relevant pixels. Normal pixels and compressed atlas rendering are compared by GPU readback.

The frame-budget test rejects a marked 512-frame window with one 170 ms gap every 64 frames, even when mean FPS exceeds 30. The GPU lab reports 30 and 60 FPS budgets independently from whether the GPU work completed. Run host timing alone. A synthetic timing result cannot pass a game release check.

When a race gap triggers a native thread snapshot, the verdict includes the guest core 1 state and saved return address. GPU probe windows also report the latest fence target and completed submission serial. These are the existing queue guard fences, so a completed serial only covers submissions up to that point. The probe does not schedule extra fences.

Keep the game replay and device verification separate from these test results. A real game replay must reach a visually confirmed race. A passing local test does not establish that iPhone graphics, memory pressure, or frame pacing pass.
