"""Replay a PocketConsole device report on a local Chromium build.
Usage: python replay_run.py report.json --game PATH --chrome PATH --out DIRECTORY
Never serves the game over the network: Playwright selects it locally.
"""
import argparse, json, pathlib, http.server, threading, time, urllib.parse
from playwright.sync_api import sync_playwright
SITE=pathlib.Path(__file__).resolve().parents[3]
FLAGS={"ultralow","mem1792","mipdrop","texpool","surface41","transfer","compact","pool","stagedmem","gentlemem","nojit","gpucompat","raceprofile","gputrace","aligntest","nofonts","nonet","mobilelimits","softswizzle","lowcache","lowmem","lazyshader","pacedgpu","leanshaders","shadertrace","attachmentfix","serialcompile","bindingfix","burstguard","viewless","tinycache","freezeinspect","nodrawsync","captureops","queueguard","drawprobe","retireafterfence"}
KEYS={"left","right","up","down","A","B","X","Y","L","R","ZL","ZR","plus","minus","home"}
class Handler(http.server.SimpleHTTPRequestHandler):
 def __init__(self,*a,**kw):super().__init__(*a,directory=str(SITE),**kw)
 def end_headers(self):
  for k,v in [("Cross-Origin-Opener-Policy","same-origin"),("Cross-Origin-Embedder-Policy","require-corp"),("Cross-Origin-Resource-Policy","same-origin")]:self.send_header(k,v)
  super().end_headers()
 def log_message(self,*a):pass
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
 run=data.get("current") or data.get("previous") or data
 if not isinstance(run.get("device"),dict):raise ValueError("Missing device")
 return run
def replay(args):
 run=load_report(args.report,args.base_report);dev=run["device"];scr=dev.get("screen",{})
 cfg={k:str(v) for k,v in run.get("config",{}).items() if k in FLAGS}
 cfg.update({"nonet":"","v":"41"})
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
 args.out.mkdir(parents=True,exist_ok=True)
 (args.out/"visibility-target.json").write_text(json.dumps(visibility,indent=2))
 server=http.server.ThreadingHTTPServer(("127.0.0.1",0),Handler)
 threading.Thread(target=server.serve_forever,daemon=True).start()
 url=f"http://127.0.0.1:{server.server_port}/wiiu/?"+urllib.parse.urlencode(cfg)
 errors=[]
 samples=[]
 try:
  with sync_playwright() as p:
   b=p.chromium.launch(executable_path=str(args.chrome) if args.chrome else None,headless=True,args=["--enable-unsafe-webgpu","--disable-background-timer-throttling","--disable-renderer-backgrounding"])
   try:
    ctx=b.new_context(viewport=size,has_touch=True,is_mobile=True,device_scale_factor=max(1,min(4,float(scr.get("dpr",1)))),user_agent=dev.get("browser") or None)
    gpu=dict(dev.get("gpu") or {})
    gpu["deviceLimits"]=dev.get("gpuDevice",{}).get("limits",{})
    ctx.add_init_script("window.__pcReplayProfile="+json.dumps(gpu)+";")
    ctx.add_init_script("Object.defineProperty(Navigator.prototype,'hardwareConcurrency',{get:()=>"+str(max(1,min(64,int(dev.get("cores",4)))))+"});")
    page=ctx.new_page()
    # Stream tiny samples to disk outside the renderer so a tab crash cannot erase them.
    def capture(source,sample):
     samples.append(sample)
     with (args.out/"samples.jsonl").open("a",encoding="utf8") as f:f.write(json.dumps(sample)+"\n")
    (args.out/"samples.jsonl").write_text("",encoding="utf8")
    page.expose_binding("pcReplayCapture",capture)
    tracepath=args.out/"native-trace.jsonl"
    tracepath.write_text("",encoding="utf8")
    def trace(source,point):
     with tracepath.open("a",encoding="utf8") as f:f.write(json.dumps(point)+"\n")
    page.expose_binding("pcReplayTrace",trace)
    page.on("pageerror",lambda e:errors.append(str(e)))
    page.on("crash",lambda:errors.append("Browser tab crashed"))
    page.goto(url,wait_until="domcontentloaded",timeout=30000)
    page.wait_for_function("window.pcRunReport && window.cemuLogLines",timeout=30000)
    page.locator("#wuaFileInput").set_input_files(str(args.game.resolve()))
    page.wait_for_function('!document.querySelector("#pcPlay").disabled',timeout=30000)
    page.evaluate("""() => {setInterval(()=>{const r=window.pcRunReport?.()?.current;if(r)window.pcReplayCapture({ms:Math.round(performance.now()),started:r.started,stats:window.cemuStats,peaks:r.peaks,emergency:r.emergency,gpuActivity:r.gpuActivity,firstFault:r.firstFault}).catch(()=>{});},500)}""")
    page.locator("#pcPlay").click()
    page.wait_for_function("window.cemuStats?.draws>0",timeout=120000)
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
    for e in events[:2000]:
     due=(e["ms"]-offset)/1000
     if due>args.seconds:break
     d=e["data"];key=d["key"]
     if args.frame_replay and not run.get("short_log") and d.get("down") and first_target and d.get("frame"):
      # Phone frame snapshots are sampled, not exact input frames. Anchor down events
      # to relative frame progress, but preserve original press durations.
      goal=first_actual+max(0,int(d["frame"])-first_target)
      try:page.wait_for_function("(n)=>window.cemuStats?.frames>=n",arg=goal,timeout=20000)
      except Exception:print("Frame checkpoint timeout",goal,flush=True)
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
    page.wait_for_timeout(int(remaining*1000))
    (args.out/"input-replay.json").write_text(json.dumps(input_results,indent=2),encoding="utf8")
    if args.guided:
     def snap(label):
      page.screenshot(path=str(args.out/(label+".png")))
      print(label,page.evaluate("window.cemuStats"),flush=True)
     def press(key,ms=450):
      button=page.locator('[data-pad="'+key+'"]');button.scroll_into_view_if_needed();box=button.bounding_box()
      cdp.send("Input.dispatchTouchEvent",{"type":"touchStart","touchPoints":[{"x":box["x"]+box["width"]/2,"y":box["y"]+box["height"]/2,"id":0}]})
      page.wait_for_timeout(ms)
      cdp.send("Input.dispatchTouchEvent",{"type":"touchEnd","touchPoints":[]})
     snap("before-guided")
     for i in range(22):
      press("A",650);page.wait_for_timeout(2800);snap("guided-"+str(i))
     for i in range(args.race_wait):
      page.wait_for_timeout(5000);snap("race-wait-"+str(i))
     press("A",10000);snap("race-gas")
     press("right",1800);snap("race-right")
     press("A",10000);snap("race-gas2")

    page.screenshot(path=str(args.out/"replay.png"))
    actual=page.evaluate("window.pcRunReport()")
    (args.out/"envelope-comparison.json").write_text(json.dumps(compare_envelope(run,actual.get("current") or {},samples),indent=2),encoding="utf8")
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
    (args.out/"quality-gate.json").write_text(json.dumps(verdict,indent=2),encoding="utf8")
    print("Quality gate:",verdict,flush=True)
    if args.strict_race and not verdict["passed"]:raise RuntimeError("Race replay failed quality gate")
    print("Replay complete; inputs:",len(events),"errors:",errors,"stats:",page.evaluate("window.cemuStats"),"device limit differences:",len(diff),flush=True)
    if errors:raise RuntimeError("Replay encountered browser errors")
   except Exception:
    # Try to recover the last persisted report on a fresh page after renderer failure.
    try:
     page.reload(wait_until="domcontentloaded",timeout=15000)
     page.wait_for_function("window.pcRunReport",timeout=15000)
     (args.out/"recovered.json").write_text(json.dumps(page.evaluate("window.pcRunReport()"),indent=2),encoding="utf8")
    except Exception:pass
    (args.out/"errors.json").write_text(json.dumps(errors,indent=2),encoding="utf8")
    raise
   finally:b.close()
 finally:server.shutdown();server.server_close()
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
 return {"phone_last_checkpoint_ms":end,"phone_state":target.get("state"),"metrics":metrics,"all_counts_reached_in_one_sample":crossing is not None,"first_crossing":crossing,"phone_peaks":target.get("peaks"),"pc_peaks":actual.get("peaks"),"pc_first_fault":actual.get("firstFault"),"sample_count":len(samples),"scope":"Resource-count envelope only; not physical iOS memory or equivalent driver execution."}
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
 p.add_argument("report",type=pathlib.Path);p.add_argument("--game",required=True,type=pathlib.Path);p.add_argument("--chrome",type=pathlib.Path);p.add_argument("--out",required=True,type=pathlib.Path);p.add_argument("--seconds",type=int,default=300);p.add_argument("--raceprofile",action="store_true");p.add_argument("--no-raceprofile",action="store_true");p.add_argument("--mobilelimits",action="store_true");p.add_argument("--native-swizzle",action="store_true");p.add_argument("--softswizzle",action="store_true");p.add_argument("--guided",action="store_true");p.add_argument("--lowcache",action="store_true");p.add_argument("--lowmem",action="store_true");p.add_argument("--lazyshader",action="store_true");p.add_argument("--race-wait",type=int,default=24);p.add_argument("--frame-replay",action="store_true");p.add_argument("--pacedgpu",action="store_true");p.add_argument("--no-pacedgpu",action="store_true");p.add_argument("--lean",action="store_true");p.add_argument("--shadertrace",action="store_true");p.add_argument("--attachmentfix",action="store_true");p.add_argument("--base-report",type=pathlib.Path);p.add_argument("--capture-ops",action="store_true");p.add_argument("--strict-race",action="store_true")
 replay(p.parse_args())
