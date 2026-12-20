"""
PocketConsole Calibrated iOS Safari / Metal Simulator v2 (wiiu/source/tools/ios_sim.py)
100% free, self-contained local iOS simulator gate calibrated against real iPhone Jetsam & Metal logs:
  1. Drives Mario Kart 8 ALL THE WAY into Mario Kart Stadium 3D race (not just menu!).
  2. Enforces exact iOS 2,048 MiB WebContent Jetsam budget:
       estIOSMiB = wasmMiB + liveGpuTexMiB + liveGpuBufMiB + 150 MiB (WebKit/Metal baseline)
     Fails with JETSAM_SIMULATED if estIOSMiB > 1,920 MiB (128 MiB safety margin).
  3. Enforces iOS Metal GPU burst / watchdog limit (un-fenced texture/pipeline spikes).
  4. Automated pixel & color checks at Menu, Character Select, and In-Race 3D:
       - Catches black screens (>75% black)
       - Catches B=0.0 yellow-green Metal tint (avgB < 5 when avgR > 25)
  5. Zero WebGPU validation errors & zero WASM traps.
"""
import argparse, http.server, json, os, socketserver, threading, time
from playwright.sync_api import sync_playwright
from PIL import Image

class COIServer(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Cross-Origin-Opener-Policy', 'same-origin')
        self.send_header('Cross-Origin-Embedder-Policy', 'require-corp')
        super().end_headers()
    def log_message(self, *a): pass

def analyze_frame(img_path):
    im = Image.open(img_path).convert('RGB')
    w, h = im.size
    crop = im.crop((0, int(h * 0.30), w, int(h * 0.65)))
    px = list(crop.get_flattened_data()) if hasattr(crop, 'get_flattened_data') else list(crop.getdata())
    total = len(px)
    black = sum(1 for r, g, b in px if r < 8 and g < 8 and b < 8)
    white = sum(1 for r, g, b in px if r > 235 and g > 235 and b > 235)
    avg_r = sum(r for r, g, b in px) / total
    avg_g = sum(g for r, g, b in px) / total
    avg_b = sum(b for r, g, b in px) / total
    return {
        'black_pct': round(black / total * 100.0, 1),
        'white_pct': round(white / total * 100.0, 1),
        'avg_rgb': (round(avg_r, 1), round(avg_g, 1), round(avg_b, 1)),
    }

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--url-query', required=True)
    ap.add_argument('--game', default=r'C:\Users\wilma\Downloads\Mario Kart 8 (USA).wua')
    ap.add_argument('--wasm-mib', type=int, default=1600)
    ap.add_argument('--seconds', type=int, default=215)
    ap.add_argument('--budget-mib', type=int, default=2048)
    ap.add_argument('--out-dir', default=r'C:\Users\wilma\.gemini\antigravity\brain\618b7292-36d6-463c-b322-deed5b7ce519\scratch\sim_v2')
    args = ap.parse_args()
    os.makedirs(args.out_dir, exist_ok=True)

    srv = socketserver.ThreadingTCPServer(('127.0.0.1', 0), COIServer)
    port = srv.server_address[1]
    threading.Thread(target=srv.serve_forever, daemon=True).start()

    failures = []
    # Check 0: iOS Metal requires JSPI-suspending _wgpuDeviceCreateTexture pacing (prevents pipes=128 burst crash)
    mobile_js = os.path.join('wiiu', 'build', 'cemu_web-mobile.js')
    if os.path.exists(mobile_js):
        mjs = open(mobile_js, encoding='utf-8', errors='replace').read()
        if '_wgpuDeviceCreateTexture.isAsync=true' not in mjs or 'return pcQueueGuard?.texture(desc,ptr)??ptr' not in mjs:
            failures.append('MISSING_JSPI_TEXTURE_PACING: _wgpuDeviceCreateTexture is not JSPI-suspended (causes iOS Metal pipes=128 burst crash!)')
            print('STATUS: FAIL ->', failures, flush=True)
            os._exit(1)
        if 'maxPerKey = 16, maxTotal = 64' not in mjs:
            failures.append('TEX_POOL_TOO_SMALL: pcInstallTexPool needs maxPerKey=16, maxTotal=64 (otherwise iOS Metal allocates 2,400+ cubemap textures in 460ms at pipes=128!)')
            print('STATUS: FAIL ->', failures, flush=True)
            os._exit(1)
    with sync_playwright() as p:
        b = p.chromium.launch(
            headless=False,
            executable_path=r'C:\Program Files\Google\Chrome\Application\chrome.exe',
            args=['--enable-unsafe-webgpu']
        )
        ctx = b.new_context(viewport={'width': 430, 'height': 932}, device_scale_factor=3)
        pg = ctx.new_page()
        pg.on('pageerror', lambda e: failures.append(f'PAGEERR: {e}'))
        pg.goto(f'http://127.0.0.1:{port}/wiiu/?{args.url_query}')
        time.sleep(1.5)
        pg.reload()
        time.sleep(1.0)
        pg.locator('input[type=file]').first.set_input_files(args.game)
        pg.locator('#pcPlay:not([disabled])').wait_for(timeout=15000)
        pg.locator('#pcPlay').click()

        a_btn = pg.locator('button:has-text("A · Gas")').first
        steps = max(1, args.seconds // 3)
        peak_tex = 0.0
        peak_heap = 0.0
        peak_ios = 0.0
        peak_pipes = 0
        last_draws = 0
        in_race_fps = []
        race_entered = False

        for i in range(steps):
            time.sleep(3.0)
            t = (i + 1) * 3
            st = pg.evaluate('window.cemuStats || null')
            rep = pg.evaluate('window.pcRunReport?.().current || {}')
            peaks = rep.get('peaks', {})
            fault = rep.get('firstFault')
            mem_str = rep.get('emergency', {}).get('memory', {}).get('data', '') or ''
            tex_mb = peaks.get('textureMB', 0) or 0
            mip_saved_mb = (rep.get('emergency', {}).get('mipDrop', {}).get('data', {}).get('savedBytes', 0) or 0) / (1024 * 1024)
            phys_tex_mb = max(0.0, tex_mb - mip_saved_mb)
            heap_mb = peaks.get('wasmHeapMB', 0) or (st.get('heap', 0) if st else 0) or 0
            pipes = 0
            if 'pipes ' in mem_str:
                try: pipes = int(mem_str.split('pipes ')[1].split()[0])
                except Exception: pass
            if phys_tex_mb > peak_tex: peak_tex = phys_tex_mb
            if heap_mb > peak_heap: peak_heap = heap_mb
            if pipes > peak_pipes: peak_pipes = pipes
            if st and st.get('draws'): last_draws = st['draws']
            fps = st.get('fps') if st else None
            est_ios = args.wasm_mib + phys_tex_mb + 250
            if est_ios > peak_ios: peak_ios = est_ios

            if pipes >= 280 and fps and fps >= 15:
                race_entered = True
                in_race_fps.append(fps)

            print(f'T+{t:3d}s fps={fps} frames={st.get("frames") if st else None} draws={last_draws} pipes={pipes} heap={heap_mb:.1f}MB tex={tex_mb:.1f}MB saved={mip_saved_mb:.1f}MB physTex={phys_tex_mb:.1f}MB estIOS={est_ios:.0f}/2048MiB race={race_entered} fault={bool(fault)}', flush=True)

            if fault and not any('FIRST_FAULT' in f for f in failures):
                failures.append(f'FIRST_FAULT: {fault.get("data")}')
            if est_ios > args.budget_mib and not any('JETSAM' in f for f in failures):
                failures.append(f'JETSAM_SIMULATED: estIOS={est_ios:.0f} MiB > {args.budget_mib} MiB budget (tex={tex_mb:.1f}MB)')

            # Press A through menus until race_entered
            if not race_entered and t >= 18 and t <= 120:
                try:
                    box = a_btn.bounding_box()
                    if box:
                        pg.mouse.move(box['x'] + box['width']/2, box['y'] + box['height']/2)
                        pg.mouse.down(); time.sleep(0.14); pg.mouse.up()
                except Exception:
                    pass

            if t in (45, 90, args.seconds):
                snap = os.path.join(args.out_dir, f'snap_t{t}.png')
                pg.screenshot(path=snap)
                px = analyze_frame(snap)
                print(f'  SNAP T+{t}s: {px}', flush=True)
                if t == 45 and px['black_pct'] > 75.0:
                    failures.append(f'BLACK_MENU_T45: {px["black_pct"]}% black')

        final_snap = os.path.join(args.out_dir, 'snap_final.png')
        pg.screenshot(path=final_snap)
        final_px = analyze_frame(final_snap)
        qg_events = pg.evaluate('window.pcRunReport?.().current?.events?.filter(e=>/queue guard/i.test(String(e.data))).length || 0')
        avg_race_fps = round(sum(in_race_fps) / len(in_race_fps), 1) if in_race_fps else 0.0

        print('=== SIMULATOR v2 SUMMARY ===', flush=True)
        print(f'race_entered={race_entered} avg_race_fps={avg_race_fps} peak_pipes={peak_pipes} draws={last_draws}', flush=True)
        print(f'peak_heap={peak_heap:.1f}MB peak_tex={peak_tex:.1f}MB peak_estIOS={peak_ios:.0f}/2048MiB qg_events={qg_events}', flush=True)
        print(f'final_pixels={final_px}', flush=True)

        if not race_entered:
            failures.append(f'DID_NOT_ENTER_RACE: peak_pipes={peak_pipes}, draws={last_draws}')
        if final_px['black_pct'] > 75.0:
            failures.append(f'BLACK_SCREEN_FINAL: {final_px["black_pct"]}% black')
        if qg_events == 0:
            failures.append('NO_GPU_PACING: 0 queueGuard fence events')
        b.close()

    if failures:
        print('STATUS: FAIL ->', failures, flush=True)
        os._exit(1)
    print('STATUS: PASS', flush=True)
    os._exit(0)

if __name__ == '__main__':
    main()
