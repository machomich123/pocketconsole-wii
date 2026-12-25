"""Replay a PocketConsole device report on a local Chromium build.
Usage: python replay_run.py report.json --game PATH --chrome PATH --out DIRECTORY
The archive stays on this machine. The optional range control listens on loopback only.
"""
import argparse, json, pathlib, http.server, threading, time, urllib.parse, re, secrets, hashlib
from collections import deque
from playwright.sync_api import Error as PlaywrightError, TimeoutError as PlaywrightTimeout, sync_playwright
SITE=pathlib.Path(__file__).resolve().parents[3]
FLAGS={"profile","racejit","gpsteady","nofastyield","prof","racecheck","ultralow","mem1792","mipdrop","texpool","surface41","transfer","compact","pool","stagedmem","gentlemem","nojit","gpucompat","raceprofile","gputrace","aligntest","nofonts","nonet","mobilelimits","softswizzle","lowcache","lowmem","lazyshader","pacedgpu","leanshaders","shadertrace","attachmentfix","serialcompile","bindingfix","burstguard","viewless","tinycache","freezeinspect","nodrawsync","captureops","queueguard","drawprobe","retireafterfence"}
KEYS={"left","right","up","down","A","B","X","Y","L","R","ZL","ZR","plus","minus","home"}
class Handler(http.server.SimpleHTTPRequestHandler):
 def __init__(self,*a,**kw):super().__init__(*a,directory=str(SITE),**kw)
 def end_headers(self):
  for k,v in [("Cross-Origin-Opener-Policy","same-origin"),("Cross-Origin-Embedder-Policy","require-corp"),("Cross-Origin-Resource-Policy","same-origin")]:self.send_header(k,v)
  super().end_headers()
 def log_message(self,*a):pass
 def translate_path(self,path):
  filename=urllib.parse.urlsplit(path).path
  replacement=getattr(self.server,"runtime_assets",{}).get(filename)
  return str(replacement) if replacement else super().translate_path(path)
 def do_GET(self):
  archive=getattr(self.server,"archive",None)
  parsed=urllib.parse.urlsplit(self.path)
  probe_app=getattr(self.server,"probe_app",None)
  if probe_app is not None and parsed.path=="/wiiu/app.js":
   self.send_response(200)
   self.send_header("Content-Type","text/javascript; charset=utf-8")
   self.send_header("Content-Length",str(len(probe_app)))
   self.send_header("Cache-Control","no-store")
   self.end_headers()
   self.wfile.write(probe_app)
   return
  prefix=getattr(self.server,"archive_prefix",None)
  if archive is None or parsed.path not in (prefix+"/",prefix+"/game.wua"):
   return super().do_GET()
  if parsed.path==prefix+"/" and parsed.query=="list":
   payload=json.dumps({"files":[{"path":"game.wua","size":archive.stat().st_size}]}).encode()
   self.send_response(200)
   self.send_header("Content-Type","application/json")
   self.send_header("Content-Length",str(len(payload)))
   self.end_headers()
   self.wfile.write(payload)
   return
  bounds=re.fullmatch(r"bytes=(\d+)-(\d+)",self.headers.get("Range",""))
  if parsed.path!=prefix+"/game.wua" or not bounds:
   self.send_error(416)
   return
  size=archive.stat().st_size
  start,end=map(int,bounds.groups())
  end=min(end,size-1)
  if start>end or end-start+1>64*1024*1024:
   self.send_error(416)
   return
  length=end-start+1
  self.send_response(206)
  self.send_header("Content-Type","application/octet-stream")
  self.send_header("Content-Range",f"bytes {start}-{end}/{size}")
  self.send_header("Content-Length",str(length))
  self.send_header("Cache-Control","no-store")
  self.end_headers()
  try:
   with archive.open("rb") as stream:
    stream.seek(start)
    while length:
     chunk=stream.read(min(length,1024*1024))
     if not chunk:break
     self.wfile.write(chunk)
     length-=len(chunk)
  except (ConnectionResetError,BrokenPipeError):
   pass
def load_report(path,base_report=None):
 raw=path.read_text(encoding="utf-8-sig").strip()
 if raw.startswith("PCLOG 1 "):
  if base_report is None:raise ValueError("Short log needs --base-report with the original device capability profile")
  compact=json.loads(raw[8:]);base=load_report(base_report);keys=compact["keys"]
  def unpack(x):return {"ms":x[0],"data":dict(zip(keys,x[1:]))} if x else None
  emergency={k:v for k,v in zip(("gpuActivity","gpuBurst"),map(unpack,compact["gpu"])) if v}
  for key,field in (("stats","lastStats"),("memory","lastMemory")):
   if compact.get(field):emergency[key]=compact[field]
  events=[{"ms":ms,"type":"stage","data":data} for ms,data in compact.get("startup",[])]
  if emergency.get("stats"):events.append({"type":"stats",**emergency["stats"]})
  events.extend({"type":"visibility","ms":ms,"data":v} for ms,v in compact.get("visibility",[]))
  return {"schema":1,"build":compact["v"],"device":base["device"],"config":{k:base.get("config",{}).get(k,"") for k in compact["flags"]},"state":compact["state"],"events":events,"inputs":[{"type":"input","ms":ms,"data":{"key":k,"down":bool(down),"frame":frame}} for ms,k,down,frame in compact.get("inputs",[])],"peaks":compact.get("peaks",{}),"emergency":emergency,"firstFault":compact.get("firstFault"),"short_log":True}
 data=json.loads(raw)
 if data.get("schema")!=1:raise ValueError("Unsupported report schema")
 data=data.get("report",data)
 run=data.get("run") or data.get("current") or data.get("previous") or data
 if run.get("kind")=="gpu-lab":
  raise ValueError("GPU lab reports do not contain game input. Use host_lab.py to compare those.")
 if not isinstance(run.get("device"),dict):raise ValueError("Missing device")
 return run
def replay(args):
 if args.jit_limits and any(not 1 <= value <= limit for value,limit in zip(args.jit_limits,(200,9216,255))):
  raise ValueError("JIT limits must be within 1–200 modules, 1–9216 KiB, and 1–255 hits")
 if args.race_hud_reference and not (args.solo_menu_reference or args.grand_prix_menu_reference):
  raise ValueError("--race-hud-reference requires a mode menu reference")
 if args.measure_race and not (args.guided or args.guided_only):
  raise ValueError("--measure-race requires --guided or --guided-only")
 mode_reference=args.solo_menu_reference or args.grand_prix_menu_reference
 if mode_reference and not (args.guided or args.guided_only):
  raise ValueError("A mode menu reference requires --guided or --guided-only")
 if args.host_memory:
  try:import psutil
  except ImportError as failure:raise RuntimeError("--host-memory requires psutil") from failure
 run=load_report(args.report,args.base_report);dev=run["device"];scr=dev.get("screen",{})
 cfg={k:str(v) for k,v in run.get("config",{}).items() if k in FLAGS}
 if args.preset:cfg["profile"]=args.preset
 cfg.update({"nonet":""})
 for flag in getattr(args,"set_flag",[]):cfg[flag]=""
 if getattr(args,"capture_ops",False):cfg.update({"captureops":"","freezeinspect":""})
 if args.raceprofile:cfg["raceprofile"]=""
 if args.no_raceprofile:cfg.pop("raceprofile",None)
 if args.mobilelimits:cfg["mobilelimits"]=""
 if args.softswizzle:cfg["softswizzle"]=""
 if args.lowcache:cfg["lowcache"]=""
 if args.lowmem:cfg["lowmem"]=""
 if args.lazyshader:cfg["lazyshader"]=""
 if args.pacedgpu:cfg["pacedgpu"]=""
 if args.no_pacedgpu:cfg.pop("pacedgpu",None)
 if args.lean:cfg["leanshaders"]=""
 if args.shadertrace:cfg["shadertrace"]=""
 if args.attachmentfix:cfg["attachmentfix"]=""
 # Preserve observed foreground/background transitions in output; Chromium is not iOS lifecycle emulation.
 visibility=[e for e in run.get("events",[]) if e.get("type")=="visibility"]
 if args.native_swizzle:
  # An A/B control on the host, not a claim that iPhone supports this feature.
  dev=dict(dev);gpu=dict(dev.get("gpu") or {});gpu["features"]=sorted(set(gpu.get("features",[]))|{"texture-component-swizzle"});dev["gpu"]=gpu
 size={"width":max(320,min(1920,int(scr.get("viewportWidth",430)))),"height":max(320,min(1600,int(scr.get("viewportHeight",932))))}
 args.out.mkdir(parents=True)
 (args.out/"visibility-target.json").write_text(json.dumps(visibility,indent=2))
 app_overrides=[]
 if args.measure_race:
  app_overrides.append(('window.pcFrameProbe=preset==="safe" && typeof SharedArrayBuffer',
                        'window.pcFrameProbe=typeof SharedArrayBuffer'))
 if args.spin_command_processor:
  setting='m.ENV.CEMU_WEB_VSYNC = String(+settings.vsync || 0);'
  app_overrides.append((setting,setting+'\n      m.ENV.CEMU_WEB_SPIN_CP = "1";'))
 if args.trace_guest_alarms:
  setting='m.ENV.CEMU_WEB_VSYNC = String(+settings.vsync || 0);'
  app_overrides.append((setting,setting+'\n      m.ENV.CEMU_WEB_TRACE_ALARM = "1";'))
 if args.jit_limits:
  setting='const jitCaps = raceJit ? [30,3072,128] : (smooth||preset==="safe") ? [12,768,128] : preset==="medium" ? [180,9216,4] : [150,7168,16];'
  app_overrides.append((setting,"const jitCaps = "+json.dumps(args.jit_limits)+";"))
 probe_app=None
 if app_overrides:
  app=(SITE/"wiiu/app.js").read_text(encoding="utf8")
  for old,new in app_overrides:
   if app.count(old)!=1:raise RuntimeError(f"Cannot locate local app override: {old}")
   app=app.replace(old,new,1)
  probe_app=app.encode("utf8")
 server=http.server.ThreadingHTTPServer(("127.0.0.1",0),Handler)
 server.probe_app=probe_app
 if args.runtime_build:
  names=("cemu_web-mobile.js","cemu_web-1792m.wasm","cemu_web-1792m-microcache.wasm")
  server.runtime_assets={f"/wiiu/build/{name}":(args.runtime_build/name).resolve() for name in names}
  missing=[str(path) for path in server.runtime_assets.values() if not path.is_file()]
  if missing:
   server.server_close()
   raise FileNotFoundError("Missing isolated runtime files: "+", ".join(missing))
  fingerprints={}
  for url,path in server.runtime_assets.items():
   with path.open("rb") as file:fingerprints[url]=hashlib.file_digest(file,"sha256").hexdigest()
  (args.out/"runtime-sha256.json").write_text(json.dumps(fingerprints,indent=2),encoding="utf8")
 if getattr(args,"local_range",False):
  server.archive=args.game.resolve()
  server.archive_prefix="/__pc_replay_"+secrets.token_hex(16)
  cfg["gameurl"]=f"http://127.0.0.1:{server.server_port}"+server.archive_prefix
 else:
  server.archive_prefix=""
 threading.Thread(target=server.serve_forever,daemon=True).start()
 url=f"http://127.0.0.1:{server.server_port}/wiiu/?"+urllib.parse.urlencode(cfg)
 errors=[]
 samples=[]
 try:
  with sync_playwright() as p:
   flags=["--mute-audio","--enable-unsafe-webgpu","--disable-background-timer-throttling","--disable-renderer-backgrounding"]
   if getattr(args,"backend","system")=="software":
    flags.extend(["--use-angle=swiftshader","--enable-unsafe-swiftshader"])
   b=p.chromium.launch(executable_path=str(args.chrome) if args.chrome else None,
                       headless=not getattr(args,"headed",False),args=flags)
   try:
    browser_process=None
    system_session=b.new_browser_cdp_session()
    try:
     gpu_info=system_session.send("SystemInfo.getInfo")["gpu"]
     (args.out/"chromium-gpu.json").write_text(json.dumps(gpu_info,indent=2),encoding="utf8")
     if args.host_memory:
      processes=system_session.send("SystemInfo.getProcessInfo")["processInfo"]
      browser_pid=next(process["id"] for process in processes if process["type"]=="browser")
      browser_process=psutil.Process(browser_pid)
    except PlaywrightError as failure:
     print("Chromium adapter inventory unavailable:",failure,flush=True)
    finally:
     system_session.detach()
    host_capabilities = getattr(args,"host_capabilities",False)
    ctx=b.new_context(viewport=size,has_touch=True,is_mobile=True,device_scale_factor=max(1,min(4,float(scr.get("dpr",1)))),user_agent=None if host_capabilities else dev.get("browser") or None)
    gpu=dict(dev.get("gpu") or {})
    gpu["deviceLimits"]=dev.get("gpuDevice",{}).get("limits",{})
    if not host_capabilities:
     ctx.add_init_script("window.__pcReplayProfile="+json.dumps(gpu)+";")
     ctx.add_init_script("Object.defineProperty(Navigator.prototype,'hardwareConcurrency',{get:()=>"+str(max(1,min(64,int(dev.get("cores",4)))))+"});")
    settings={}
    if args.local_range:settings["httpSource"]=True
    if args.vsync is not None:settings["vsync"]=args.vsync
    if settings:
     ctx.add_init_script("localStorage.setItem('cemu.settings',"+json.dumps(json.dumps(settings))+");")
    page=ctx.new_page()
    next_memory_sample=0
    # Stream tiny samples to disk outside the renderer so a tab crash cannot erase them.
    def capture(source,sample):
     nonlocal next_memory_sample
     samples.append(sample)
     with (args.out/"samples.jsonl").open("a",encoding="utf8") as f:f.write(json.dumps(sample)+"\n")
     if browser_process is not None and sample["ms"]>=next_memory_sample:
      next_memory_sample=sample["ms"]+2000
      observed=[]
      try:procs=[browser_process,*browser_process.children(recursive=True)]
      except psutil.Error:procs=[]
      for process in procs:
       try:
        memory=process.memory_info()
        observed.append({"pid":process.pid,"rssBytes":memory.rss,"privateBytes":getattr(memory,"private",None)})
       except psutil.Error:continue
      with (args.out/"host-memory.jsonl").open("a",encoding="utf8") as f:
       f.write(json.dumps({"ms":sample["ms"],"processes":observed})+"\n")
    (args.out/"samples.jsonl").write_text("",encoding="utf8")
    page.expose_binding("pcReplayCapture",capture)
    tracepath=args.out/"native-trace.jsonl"
    tracepath.write_text("",encoding="utf8")
    def trace(source,point):
     with tracepath.open("a",encoding="utf8") as f:f.write(json.dumps(point)+"\n")
    page.expose_binding("pcReplayTrace",trace)
    if args.measure_race:
     def capture_stall(source,probe):
      with (args.out/"stall-thread-probes.jsonl").open("a",encoding="utf8") as f:
       f.write(json.dumps(probe)+"\n")
     page.expose_binding("pcReplayStall",capture_stall)
    threads=[]
    if getattr(args,"thread_check",False):
     def capture_thread(source,line):
      threads.append(line)
      if len(threads)>120:threads.pop(0)
      (args.out/"guest-threads.json").write_text(json.dumps(threads,indent=2),encoding="utf8")
     page.expose_binding("pcReplayThreadLine",capture_thread)
     page.add_init_script("window.pcRaceThreads=line=>{window.pcReplayThreadLine(line).catch(()=>{});return true;};")
    page.on("pageerror",lambda e:errors.append(str(e)))
    page.on("crash",lambda:errors.append("Browser tab crashed"))
    page.goto(url,wait_until="domcontentloaded",timeout=30000)
    page.wait_for_function("window.pcRunReport && window.cemuLogLines",timeout=30000)
    if not getattr(args,"local_range",False):
     page.locator("#wuaFileInput").set_input_files(str(args.game.resolve()))
    page.wait_for_function('!document.querySelector("#pcPlay").disabled',timeout=30000)
    page.evaluate("""() => {
     let previousProbe, previousLineCount=0;
     setInterval(() => {
      const r=window.pcRunReport?.()?.current;
      if(!r)return;
      window.pcReplayCapture({ms:Math.round(performance.now()),started:r.started,stage:document.querySelector("#pcLastStage")?.textContent,stats:window.cemuStats,peaks:r.peaks,gpuActivity:r.gpuActivity,emergency:{gpuBurst:r.emergency?.gpuBurst},firstFault:r.firstFault}).catch(()=>{});
      const probe=r.emergency?.raceCheckThreadProbes?.data?.at(-1);
      const lineCount=probe?.data?.lines?.length;
      if(lineCount && window.pcReplayStall && (probe!==previousProbe || lineCount!==previousLineCount)){
       previousProbe=probe;
       previousLineCount=lineCount;
       window.pcReplayStall(probe).catch(()=>{});
      }
     },500);
    }""")
    page.locator("#pcPlay").click()
    if getattr(args,"thread_check",False):
     page.wait_for_function("window.cemuStats?.frames>0 || window.pcRunReport?.()?.current?.firstFault",
                            timeout=1000*getattr(args,"startup_seconds",120))
     page.evaluate("""()=>{
       setTimeout(()=>{
        if((window.cemuStats?.draws||0)===0)window.pcRequestRaceThreads?.();
       },8000);
     }""")
    page.wait_for_function("""()=>window.cemuStats?.draws>0 || window.pcRunReport?.()?.current?.firstFault""",
                           timeout=1000*getattr(args,"startup_seconds",120))
    startup_fault = page.evaluate("window.pcRunReport()?.current?.firstFault?.data")
    if startup_fault:
     raise RuntimeError(f"First-draw gate failed: {startup_fault}")
    if args.measure_race and not page.evaluate("(window.pcFrameProbe?.byteLength??0)>=52"):
     raise RuntimeError("The loopback frame probe was unavailable after first game draw")
    print("First game draw",page.evaluate("window.cemuStats"),flush=True)
    cdp=ctx.new_cdp_session(page); held={}
    # Use recorded button identities, not absolute coordinates. Resolve current DOM positions.
    # Replay delays relative to the first input; a slower simulation can still differ in game state.
    events=[e for e in run.get("inputs",[]) if e.get("type")=="input" and e.get("data",{}).get("key") in KEYS]
    # Preserve the original delay from the first game draw where available.
    draw=next((e["ms"] for e in run.get("events",[]) if e.get("data")=="First game draw submitted"),None)
    offset=draw if draw is not None else (events[0]["ms"] if events else 0)
    start=time.monotonic()
    first_actual=page.evaluate("window.cemuStats?.frames||0")
    first_target=next((e.get("data",{}).get("frames",0) for e in run.get("events",[]) if e.get("type")=="stats" and e.get("ms",0)>=offset),0)
    input_results=[]
    down_at={}
    for e in ([] if args.guided_only else events[:2000]):
     due=(e["ms"]-offset)/1000
     if due>args.seconds:break
     d=e["data"];key=d["key"]
     if args.frame_replay and not run.get("short_log") and d.get("down") and first_target and d.get("frame"):
      # Phone frame snapshots are sampled, not exact input frames. Anchor down events
      # to relative frame progress, but preserve original press durations.
      goal=first_actual+max(0,int(d["frame"])-first_target)
      while True:
       previous=page.evaluate("window.cemuStats?.frames||0")
       try:
        page.wait_for_function("(n)=>window.cemuStats?.frames>=n",arg=goal,timeout=20000)
        break
       except PlaywrightTimeout as failure:
        current=page.evaluate("window.cemuStats?.frames||0")
        if current<=previous:
         raise RuntimeError(f"Replay stalled at frame {current} while waiting for {goal}") from failure
     elif args.frame_replay and not d.get("down") and key in down_at:
      t,recorded=down_at[key]
      page.wait_for_timeout(max(0,int(e["ms"]-recorded-(time.monotonic()-t)*1000)))
     else:page.wait_for_timeout(max(0,int((due-(time.monotonic()-start))*1000)))
     if d.get("down"):down_at[key]=(time.monotonic(),e["ms"])
     else:down_at.pop(key,None)
     input_results.append({"targetMs":e["ms"],"targetFrame":d.get("frame"),"actual":page.evaluate("window.cemuStats"),"key":key,"down":d.get("down")})
     if d.get("down"):
      button=page.locator('[data-pad="'+key+'"]')
      button.scroll_into_view_if_needed()
      box=button.bounding_box()
      if not box:raise RuntimeError("Missing button "+key)
      held[key]={"x":box["x"]+box["width"]/2,"y":box["y"]+box["height"]/2,"id":sorted(KEYS).index(key)}
      typ="touchStart"
     else:
      held.pop(key,None);typ="touchMove" if held else "touchEnd"
     cdp.send("Input.dispatchTouchEvent",{"type":typ,"touchPoints":list(held.values())})
    if held:cdp.send("Input.dispatchTouchEvent",{"type":"touchEnd","touchPoints":[]})
    # Observe the original post-input window, including the reported loading failure.
    recorded_end=max([0]+[int(e.get("ms",0)) for e in run.get("events",[])]+[int(e.get("ms",0)) for e in run.get("emergency",{}).values() if isinstance(e,dict)])
    remaining=max(6,min(90,(recorded_end-offset)/1000-(time.monotonic()-start)+5))
    if not args.guided_only:page.wait_for_timeout(int(remaining*1000))
    (args.out/"input-replay.json").write_text(json.dumps(input_results,indent=2),encoding="utf8")
    marked_windows=[]
    if args.guided or args.guided_only:
     def snap(label):
      page.screenshot(path=str(args.out/(label+".png")))
      point=page.evaluate("() => ({ms: Math.round(performance.now()), stats: window.cemuStats})")
      with (args.out/"guided-checkpoints.jsonl").open("a",encoding="utf8") as checkpoint:
       checkpoint.write(json.dumps({"label":label,**point})+"\n")
      print(label,point.get("stats"),flush=True)
      return args.out/(label+".png")
     def press(key,ms=450,until=None):
      button=page.locator('[data-pad="'+key+'"]');button.scroll_into_view_if_needed();box=button.bounding_box()
      cdp.send("Input.dispatchTouchEvent",{"type":"touchStart","touchPoints":[{"x":box["x"]+box["width"]/2,"y":box["y"]+box["height"]/2,"id":0}]})
      try:
       if until:until()
       else:page.wait_for_timeout(ms)
      finally:
       cdp.send("Input.dispatchTouchEvent",{"type":"touchEnd","touchPoints":[]})
     snap("before-guided")
     selected_mode=False
     for i in range(22):
      press("A",650);page.wait_for_timeout(2800);shot=snap("guided-"+str(i))
      if mode_reference and not selected_mode and matches_solo_menu(mode_reference,shot):
       if args.solo_menu_reference:
        press("down",130)
        page.wait_for_timeout(500)
        snap("time-trial-selected")
       else:
        snap("grand-prix-selected")
       selected_mode=True
     if mode_reference and not selected_mode:
      raise RuntimeError("The mode selection menu did not match its visual reference")
     for i in range(args.race_wait):
      page.wait_for_timeout(5000);snap("race-wait-"+str(i))
     if args.race_warmup_frames:
      frame=page.evaluate("window.cemuStats?.frames ?? 0")
      page.wait_for_function("target => (window.cemuStats?.frames ?? 0) >= target",
                             arg=frame+args.race_warmup_frames,polling=500,timeout=120000)
      snap("race-warmup-complete")
     press("A",10000);snap("race-gas")
     press("right",1800);snap("race-right")
     press("A",args.drive_seconds*1000);snap("race-gas2")
     if args.measure_race:
      def collect_marked_windows():
       for _ in range(args.race_windows):
        marker=page.evaluate("""() => Atomics.add(new Int32Array(window.pcFrameProbe),12,1)+1""")
        result=page.wait_for_function("""id => {
        const r=window.pcRunReport()?.current;
        const measurement=r?.emergency?.gpuActivity?.data?.intervals?.raceCheck;
        return r?.firstFault ? {fault:r.firstFault} : (measurement?.id===id && measurement.done && measurement);
        }""",arg=marker,timeout=90000,polling=500).json_value()
        with (args.out/"marked-race-windows.jsonl").open("a",encoding="utf8") as artifact:
         artifact.write(json.dumps(result)+"\n")
        if result.get("fault"):raise RuntimeError("Core fault during marked frame measurement")
        marked_windows.append(result)
      if args.drive_during_measurement:press("A",until=collect_marked_windows)
      else:collect_marked_windows()
      snap("measured-race")

    screenshot=args.out/"replay.png"
    page.screenshot(path=str(screenshot))
    actual=page.evaluate("window.pcRunReport()")
    envelope=compare_envelope(run,actual.get("current") or {},samples)
    (args.out/"envelope-comparison.json").write_text(json.dumps(envelope,indent=2),encoding="utf8")
    (args.out/"report.json").write_text(json.dumps(actual,indent=2),encoding="utf8")
    (args.out/"errors.json").write_text(json.dumps(errors,indent=2),encoding="utf8")
    target=dev.get("gpuDevice",{}).get("limits",{})
    got=(actual.get("current") or {}).get("device",{}).get("gpuDevice",{}).get("limits",{})
    diff={k:{"target":v,"actual":got.get(k)} for k,v in target.items() if got.get(k)!=v}
    (args.out/"device-limit-differences.json").write_text(json.dumps(diff,indent=2),encoding="utf8")
    trace_points=[json.loads(line) for line in tracepath.read_text(encoding="utf8").splitlines() if line.strip()]
    burst=compare_burst(run,trace_points)
    (args.out/"burst-comparison.json").write_text(json.dumps(burst,indent=2),encoding="utf8")
    verdict=quality_gate(run,actual.get("current") or {},samples,errors,burst)
    if mode_reference:
     verdict["guided_mode"]="time-trials" if args.solo_menu_reference else "grand-prix"
    if args.require_load_envelope and not envelope["loading"]["matched"]:
     verdict["reasons"].append("phone loading envelope was not reached during a PC presentation gap")
     verdict["passed"]=False
    if args.measure_race:
     verdict["measured_race"]=marked_windows[-1]
     verdict["measured_windows"]=[]
     for measurement in marked_windows:
      fps,failures=score_marked_race(measurement,args.target_fps)
      verdict["measured_windows"].append({"id":measurement["id"],"meanFps":fps,"failures":failures})
      for failure in failures:
       if failure not in verdict["reasons"]:verdict["reasons"].append(failure)
     verdict["measured_mean_fps"]=fps
     verdict["periodic_stall_probes"]=periodic_stall_probes(actual.get("current") or {},marked_windows)
     captured=(actual.get("current") or {}).get("emergency",{}).get("raceCheckThreads",{})
     thread_data=captured.get("data",{})
     if thread_data.get("lines"):
      verdict["first_thread_line_delay_ms"]=thread_data["lines"][0][0]-captured["ms"]
     captured_probes=(actual.get("current") or {}).get("emergency",{}).get("raceCheckThreadProbes",{}).get("data",[])
     if captured_probes:
      verdict["thread_probe_delivery"]=[summarize_thread_probe(probe) for probe in captured_probes]
     verdict["passed"]=not verdict["reasons"]
    if getattr(args,"race_reference",None):
     verdict["visual"]=compare_reference(args.race_reference,screenshot)
     verdict["visual_race_confirmation_required"]=not verdict["visual"]["matched"]
     if verdict["visual_race_confirmation_required"]:
      verdict["passed"]=False
      verdict["reasons"].append("screenshot differs from the verified race reference")
    elif args.race_hud_reference:
     verdict["visual"]=compare_time_trial_hud(args.race_hud_reference,screenshot)
     if args.grand_prix_menu_reference:
      verdict["visual"]["scope"]="grand-prix-race-hud"
     verdict["visual_race_confirmation_required"]=not verdict["visual"]["matched"]
     if verdict["visual_race_confirmation_required"]:
      verdict["passed"]=False
      verdict["reasons"].append("the race HUD did not match the verified screenshot")
    if args.strict_race and verdict["visual_race_confirmation_required"]:
     verdict["passed"]=False
     verdict["reasons"].append("race scene has no matching verified screenshot")
    (args.out/"quality-gate.json").write_text(json.dumps(verdict,indent=2),encoding="utf8")
    print("Quality gate:",verdict,flush=True)
    if args.verify_stop:
     checks=verify_game_stop(page,actual["current"]["started"])
     (args.out/"stop-check.json").write_text(json.dumps(checks,indent=2),encoding="utf8")
     print("Stop check:",checks,flush=True)
    if args.strict_race and not verdict["passed"]:raise RuntimeError("Race replay failed quality gate")
    print("Replay complete; inputs:",len(events),"errors:",errors,"stats:",page.evaluate("window.cemuStats"),"device limit differences:",len(diff),flush=True)
    if errors:raise RuntimeError("Replay encountered browser errors")
   except Exception as failure:
    # Try to recover the last persisted report on a fresh page after renderer failure.
    try:
     (args.out/"last-stage.txt").write_text(page.locator("#pcLastStage").inner_text(timeout=2000),encoding="utf8")
    except Exception:pass
    try:
     log=page.evaluate("window.cemuLogLines?.slice(-300) ?? []")
     (args.out/"last-core.log").write_text("\n".join(log),encoding="utf8")
    except Exception:pass
    try:
     page.screenshot(path=str(args.out/"last-screen.png"),timeout=3000)
    except Exception:pass
    try:
     page.reload(wait_until="domcontentloaded",timeout=15000)
     page.wait_for_function("window.pcRunReport",timeout=15000)
     (args.out/"recovered.json").write_text(json.dumps(page.evaluate("window.pcRunReport()"),indent=2),encoding="utf8")
    except Exception:pass
    (args.out/"errors.json").write_text(json.dumps(errors,indent=2),encoding="utf8")
    envelope_path=args.out/"envelope-comparison.json"
    if not envelope_path.exists():
     envelope_path.write_text(json.dumps(compare_envelope(run,{},samples),indent=2),encoding="utf8")
    result_path=args.out/"quality-gate.json"
    if not result_path.exists():
     observed=max(((sample.get("stats") or {}).get("frames",0) for sample in samples),default=0)
     result_path.write_text(json.dumps({"passed":False,"lastObservedFrame":observed,
      "reasons":["replay ended before the race comparison was complete"],
      "failure":str(failure)},indent=2),encoding="utf8")
    raise
   finally:b.close()
 finally:server.shutdown();server.server_close()
def matches_solo_menu(reference,actual):
 # Limit matching to the two mode labels. The preview animation is unrelated.
 for region,tolerance in (((.19,.299,.46,.322),.42),((.19,.347,.46,.367),.1)):
  result=compare_reference(reference,actual,region)
  if result.get("differentPixelFraction",1)>tolerance:
   return False
 return True

def compare_time_trial_hud(reference,actual):
 from PIL import Image

 def bright_pixels(image,region,keep):
  box=tuple(round(value*image.size[i%2]) for i,value in enumerate(region))
  pixels=image.crop(box).convert("RGB").tobytes()
  return {i for i,pixel in enumerate(zip(pixels[::3],pixels[1::3],pixels[2::3])) if keep(*pixel)}

 # Match opaque glyphs so translucent HUD backgrounds can vary with the track.
 regions={"coinIcon":((.060,.517,.090,.539),lambda r,g,b:r>=160 and g>=108 and b<=125 and r-b>=75),
          "lapFlag":((.146,.519,.175,.539),lambda r,g,b:min(r,g,b)>=192)}
 with Image.open(reference) as before, Image.open(actual) as after:
  if before.size!=after.size:
   return {"matched":False,"scope":"time-trial-hud","reason":"size mismatch"}
  matches={}
  for name,(region,keep) in regions.items():
   expected=bright_pixels(before,region,keep)
   observed=bright_pixels(after,region,keep)
   matches[name]=round(len(expected&observed)/max(1,len(expected|observed)),6)
 return {"matched":all(value>=.85 for value in matches.values()),"scope":"time-trial-hud","glyphOverlap":matches}

def compare_reference(reference, actual, region=None):
 from PIL import Image, ImageChops
 with Image.open(reference) as rf, Image.open(actual) as af:
  before,after=rf.convert("RGB"),af.convert("RGB")
  if before.size!=after.size:
   return {"matched":False,"reason":"size mismatch","expected":before.size,"actual":after.size}
  if region:
   box=tuple(round(value*before.size[i%2]) for i,value in enumerate(region))
   before,after=before.crop(box),after.crop(box)
  red,green,blue=ImageChops.difference(before,after).split()
  changed=ImageChops.lighter(ImageChops.lighter(red,green),blue).histogram()
  fraction=sum(changed[17:])/(before.width*before.height)
  return {"matched":fraction<=0.02,"differentPixelFraction":round(fraction,6),
          "channelTolerance":16,"maxDifferentPixelFraction":0.02}

def compare_loading_envelope(target,samples):
 # The last phone loading segment must be compared to a single PC presentation gap.
 tail=target.get("emergency",{}).get("loadTail") or []
 best=None
 for end in tail[1:]:
  if len(end)<13 or end[12] is None or end[12]<2000:
   continue
  origin=next((row for row in reversed(tail) if len(row)>=13 and row[0]<=end[0]-end[12]),None)
  if origin and (best is None or end[6]-origin[6]>best[1][6]-best[0][6]):
   best=(origin,end)
 if best is None:
  return {"available":False,"matched":False}
 start,end=best
 goal={"pipelines":end[6]-start[6],"liveTextureMiB":end[5],"windowMs":end[0]-start[0]}
 previous=None
 gap_start=None
 recent=deque()
 closest=None
 matched=False
 for sample in samples:
  gpu=sample.get("gpuActivity") or {}
  frame=((gpu.get("queueGuard") or {}).get("presentation") or {}).get("presented")
  if frame is None or frame<=1 or not all(key in gpu for key in ("pipelinesCreated","textureBytesEstimated","textureBytesDestroyed")):
   continue
  point={"ms":sample["ms"],"frame":frame,"pipelines":gpu["pipelinesCreated"],
         "liveTextureMiB":(gpu["textureBytesEstimated"]-gpu["textureBytesDestroyed"])/1048576}
  if previous is not None and frame==previous["frame"]:
   gap_start=gap_start or previous
   observation={"ms":point["ms"],"frame":frame,"gapMs":point["ms"]-gap_start["ms"],
                "pipelines":point["pipelines"]-gap_start["pipelines"],"liveTextureMiB":round(point["liveTextureMiB"],2)}
   if closest is None or observation["pipelines"]>closest["pipelines"]:
    closest=observation
   while recent and point["ms"]-recent[0]["ms"]>goal["windowMs"]+1000:
    recent.popleft()
   if recent and point["pipelines"]-recent[0]["pipelines"]>=goal["pipelines"] and point["liveTextureMiB"]>=goal["liveTextureMiB"]-.5:
    matched=True
  else:
   gap_start=None
   recent.clear()
  recent.append(point)
  previous=point
 return {"available":True,"matched":matched,"phone":goal,"pcPeakCompileGap":closest,
         "scope":"Presentation gaps and estimated resources only"}

def compare_envelope(target,actual,samples):
 # Compare observed resource envelopes, not process RSS or a guessed iOS memory cap.
 end=max([0]+[v.get("ms",0) for v in target.get("emergency",{}).values() if isinstance(v,dict)])
 goal=target.get("emergency",{}).get("gpuBurst",target.get("emergency",{}).get("gpuActivity",{})).get("data",target.get("gpuActivity",{}))
 def snapshots(s):
  e=s.get("emergency") or {}
  return [s.get("gpuActivity") or {}, (e.get("gpuBurst") or {}).get("data") or {}]
 observed=[v for s in samples for v in snapshots(s)]+snapshots(actual)
 metrics={}
 for name in ("pipelinesCreated","texturesCreated","textureBytesEstimated","buffersCreated","bufferBytesCreated","viewsCreated","submits"):
  if name in goal:
   peak=max([v.get(name,0) or 0 for v in observed]);g=goal[name]
   metrics[name]={"phone_last":g,"pc_peak":peak,"reached":peak>=g}
 crossing=next((s for s in samples if metrics and any(all(snap.get(k,0)>=v["phone_last"] for k,v in metrics.items()) for snap in snapshots(s))),None)
 return {"phone_last_checkpoint_ms":end,"phone_state":target.get("state"),"metrics":metrics,"all_counts_reached_in_one_sample":crossing is not None,"first_crossing":crossing,"phone_peaks":target.get("peaks"),"pc_peaks":actual.get("peaks"),"pc_first_fault":actual.get("firstFault"),"sample_count":len(samples),"loading":compare_loading_envelope(target,samples),"scope":"Resource-count envelope only; not physical iOS memory or equivalent driver execution."}
def compare_burst(target,trace):
 e=target.get("emergency",{});a=e.get("gpuActivity",{});b=e.get("gpuBurst",{});dt=b.get("ms",0)-a.get("ms",0)
 fields=("texturesCreated","textureBytesEstimated","texturesDestroyed","viewsCreated")
 if dt<=0:return {"available":False}
 goal={k:b.get("data",{}).get(k,0)-a.get("data",{}).get(k,0) for k in fields}
 points=sorted([p for p in trace if p.get("type")=="gpuBurst"],key=lambda p:p["ms"])
 j=0;best={k:0 for k in fields};crossed=False
 for i,p in enumerate(points):
  while j<i and p["ms"]-points[j]["ms"]>dt:j+=1
  delta={k:p["data"].get(k,0)-points[j]["data"].get(k,0) for k in fields}
  best={k:max(best[k],delta[k]) for k in fields}
  if all(delta[k]>=goal[k] for k in fields):crossed=True
 return {"available":bool(points),"window_ms":dt,"phone_delta":goal,"pc_peak_delta":best,"same_window_crossed":crossed,"note":"Sampled resource counters; no equivalence to Metal process memory."}
def verify_game_stop(page,started):
 dialog=page.locator("#pcStopDialog")
 page.locator("#pcStop").click(timeout=10000)
 dialog.wait_for(state="visible",timeout=10000)
 frames=page.evaluate("window.cemuStats?.frames||0")
 dialog.locator('button[value="cancel"]').click(timeout=10000)
 dialog.wait_for(state="hidden",timeout=10000)
 page.wait_for_function("n=>window.cemuStats?.frames>n && window.pcRunReport()?.current?.state==='running'",
                        arg=frames,timeout=15000)
 page.locator("#pcStop").click(timeout=10000)
 dialog.locator('button[value="stop"]').click(timeout=10000)
 page.wait_for_function("started=>{const run=window.pcRunReport?.()?.previous;return run?.started===started&&run.state==='stopped';}",
                        arg=started,timeout=15000)
 found=page.evaluate("window.pcRunReport().previous.events.filter(e=>e.type==='stopPrompt'||e.type==='stop').map(e=>e.data)")
 if found[-4:]!=["opened","cancelled","opened","User stopped"]:
  raise RuntimeError(f"Missing Stop events after reload: {found}")
 return {"passed":True,"stateAfterReload":"stopped","events":found[-4:]}

def summarize_thread_probe(probe):
 data=probe["data"]
 lines=data["lines"]
 summary={"window":data["id"],"afterFrame":data["frame"],"requestedAtGapMs":data["gap"],
          "firstLineDelayMs":lines[0][0]-probe["ms"] if lines else None}
 for index,(_,line) in enumerate(lines):
  sleep=re.fullmatch(r"\s+sleep deadline: active=([01]) ticks=(\d+) remainingTicks=(-?\d+)",line)
  if sleep:
   active,requested,remaining=map(int,sleep.groups())
   summary["guestSleep"]={"active":bool(active),"requestedTicks":requested,"remainingTicks":remaining}
  alarm=re.fullmatch(r"\s+alarm callback: ([0-9a-f]{8}) sequence=(\d+)",line)
  if alarm:
   summary["guestAlarm"]={"handler":alarm[1],"sequence":int(alarm[2])}
  thread=re.fullmatch(r"\s+thread [0-9a-f]{8} (.+?)\s+state=(\d+) suspend=\d+ pc=([0-9a-f]{8}) \(([^)]*)\) lr=([0-9a-f]{8})",line)
  if not thread:continue
  name,state,pc,symbol,lr=thread.groups()
  if state=="2" and name!="Default Core 1":
   summary.setdefault("otherRunningGuestThreads",[]).append({"name":name,"pc":pc,"symbol":symbol})
  if name=="Default Core 1":
   summary["guestCoreOne"]={"state":int(state),"pc":pc,"symbol":symbol,"returnAddress":lr}
   for _,detail in lines[index+1:]:
    if detail.lstrip().startswith("wait-site:"):continue
    stack=re.fullmatch(r"\s+bt:((?: [0-9a-f]{8})+)",detail)
    if stack:summary["guestCoreOne"]["stack"]=stack[1].split()
    break
 return summary

def periodic_stall_probes(report,measurements):
 emergency=report.get("emergency",{})
 intervals=emergency.get("gpuActivity",{}).get("data",{}).get("intervals",{})
 probes={probe["afterFrame"]:probe["samples"] for probe in
         emergency.get("frameGapProbe",{}).get("data",{}).get("windows",[])}
 matches=[]
 for row in intervals.get("slow",[]):
  frame,gap,compiles,pace,queue,browser,canvas=row[:7]
  if not (100<=gap<=250 and compiles==pace==0 and queue+browser+canvas<=10):continue
  measurement=next((w for w in measurements if w["firstFrame"]<frame<=w["firstFrame"]+w["frames"]),None)
  if not measurement or not measurement["phaseCounts"][frame%64]:continue
  samples=[]
  for sample in probes.get(frame-1,[]):
   item={"gapAtSampleMs":sample[1],"nativeZone":sample[2],"asyncPipelines":sample[5]}
   if len(sample)>=12 and sample[10] is not None:
    item.update(queueFenceTarget=sample[10],queueCompleted=sample[11],totalSubmits=sample[8])
   samples.append(item)
  matches.append({"window":measurement["id"],"frame":frame,"gapMs":gap,"samples":samples})
 return matches

def score_marked_race(measurement,target_fps):
 if not measurement or not measurement.get("done") or measurement.get("frames")!=512:
  return None,["512-frame measurement did not finish"]
 if measurement["totalMs"]<=0:
  return None,["marked window has no elapsed time"]
 fps=1000*measurement["frames"]/measurement["totalMs"]
 failures=[]
 if fps<target_fps*.95:failures.append("marked window ran below target FPS")
 if measurement.get("p95Ms",0)>1100/target_fps:failures.append("marked p95 frame interval above budget")
 if measurement.get("p99Ms",0)>1500/target_fps:failures.append("marked p99 frame interval above budget")
 if measurement["maxMs"]>=100:failures.append("visible stall in marked window")
 return round(fps,2),failures

def quality_gate(target,actual,samples,errors,burst):
 # A live browser and high cumulative allocation count alone are not success.
 tail=[s.get("stats") or {} for s in samples[-20:]]
 frames=[s.get("frames",0) for s in tail];advanced=max(frames,default=0)-min(frames,default=0)
 last_fps=tail[-1].get("fps",0) if tail else 0
 reasons=[]
 if errors or actual.get("firstFault"):reasons.append("browser/core fault")
 if last_fps<10 or advanced<60:reasons.append("no sustained frame progress at end")
 if burst.get("available") and not burst.get("same_window_crossed"):reasons.append("phone allocation burst not reproduced")
 return {"passed":not reasons,"reasons":reasons,"last_fps":last_fps,"last_20_sample_frame_advance":advanced,"visual_race_confirmation_required":True}
if __name__=="__main__":
 p=argparse.ArgumentParser(description=__doc__)
 p.add_argument("--thread-check",action="store_true",help="Request a native guest-thread dump if game drawing stalls")
 p.add_argument("--headed",action="store_true",help="Use a visible Chromium window to compare compositor behavior")
 p.add_argument("--host-memory",action="store_true",help="Sample the Chromium process tree with psutil")
 p.add_argument("--vsync",choices=(0,1),type=int,help="Override the local Cemu VSync setting for a pacing comparison")
 p.add_argument("--spin-command-processor",action="store_true",help="Use Cemu's non-sleeping command processor on this PC only")
 p.add_argument("--trace-guest-alarms",action="store_true",help="Capture active guest alarm callbacks when the runtime supports it")
 p.add_argument("--runtime-build",type=pathlib.Path,help="Serve a prepared JS/WASM runtime from a local scratch directory")
 p.add_argument("--jit-limits",nargs=3,type=int,metavar=("MODULES","KIB","HITS"),help="Override JIT limits in the loopback app for a controlled comparison")
 p.add_argument("--guided-only",action="store_true",help="Start with guided menu presses instead of recorded inputs")
 p.add_argument("--measure-race",action="store_true",help="Measure a marked 512-frame window after guided acceleration")
 p.add_argument("--drive-during-measurement",action="store_true",help="Hold accelerate throughout the marked window")
 p.add_argument("--race-windows",choices=(1,2,3,4),type=int,default=1,help="Number of consecutive 512-frame measurements")
 p.add_argument("--verify-stop",action="store_true",help="Exercise Stop cancel and confirm after capturing replay measurements")
 p.add_argument("--race-warmup-frames",type=int,choices=range(0,601),default=0,metavar="0..600",help="Wait for this many additional emulated frames after the guided loading wait")
 p.add_argument("--target-fps",choices=(30,60),type=int,default=30,help="Minimum pacing target for the marked window")
 p.add_argument("--preset",choices=("safe","smooth","medium"),help="Compare a different PocketConsole preset")
 mode=p.add_mutually_exclusive_group()
 mode.add_argument("--solo-menu-reference",type=pathlib.Path,help="Select Time Trials when the visually checked mode menu appears")
 mode.add_argument("--grand-prix-menu-reference",type=pathlib.Path,help="Confirm Grand Prix at the visually checked mode menu")
 p.add_argument("--drive-seconds",type=int,choices=range(1,121),default=10,metavar="1..120",help="Length of the final guided acceleration hold")
 visual=p.add_mutually_exclusive_group()
 visual.add_argument("--race-reference",type=pathlib.Path,help="Checked race screenshot at the same deterministic checkpoint (requires Pillow)")
 visual.add_argument("--race-hud-reference",type=pathlib.Path,help="Confirm an MK8 Time Trial by its HUD when nearby race scenery varies")
 p.add_argument("--local-range",action="store_true",help="Read the archive through a private loopback range control")
 p.add_argument("--host-capabilities",action="store_true",help="Use host browser identity, GPU limits and core count")
 p.add_argument("--require-load-envelope",action="store_true",help="Require the logged phone allocation and compile burst within a single PC presentation gap")
 p.add_argument("--startup-seconds",type=int,default=120)
 p.add_argument("--backend",choices=("system","software"),default="system")
 p.add_argument("--set-flag",action="append",choices=("serialcompile","nofastyield","racejit","gpsteady"),default=[])
 p.add_argument("report",type=pathlib.Path);p.add_argument("--game",required=True,type=pathlib.Path);p.add_argument("--chrome",type=pathlib.Path);p.add_argument("--out",required=True,type=pathlib.Path);p.add_argument("--seconds",type=int,default=300);p.add_argument("--raceprofile",action="store_true");p.add_argument("--no-raceprofile",action="store_true");p.add_argument("--mobilelimits",action="store_true");p.add_argument("--native-swizzle",action="store_true");p.add_argument("--softswizzle",action="store_true");p.add_argument("--guided",action="store_true");p.add_argument("--lowcache",action="store_true");p.add_argument("--lowmem",action="store_true");p.add_argument("--lazyshader",action="store_true");p.add_argument("--race-wait",type=int,default=24);p.add_argument("--frame-replay",action="store_true");p.add_argument("--pacedgpu",action="store_true");p.add_argument("--no-pacedgpu",action="store_true");p.add_argument("--lean",action="store_true");p.add_argument("--shadertrace",action="store_true");p.add_argument("--attachmentfix",action="store_true");p.add_argument("--base-report",type=pathlib.Path);p.add_argument("--capture-ops",action="store_true");p.add_argument("--strict-race",action="store_true")
 replay(p.parse_args())
