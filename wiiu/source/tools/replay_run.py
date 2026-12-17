"""Replay a PocketConsole device report on a local Chromium build.
Usage: python replay_run.py report.json --game PATH --chrome PATH --out DIRECTORY
Never serves the game over the network: Playwright selects it locally.
"""
import argparse, json, pathlib, http.server, threading, time, urllib.parse
from playwright.sync_api import sync_playwright
SITE=pathlib.Path(__file__).resolve().parents[3]
FLAGS={"compact","pool","stagedmem","gentlemem","nojit","gpucompat","raceprofile","gputrace","aligntest","nofonts","nonet","mobilelimits","softswizzle","lowcache","lowmem","lazyshader"}
KEYS={"left","right","up","down","A","B","X","Y","L","R","ZL","ZR","plus","minus","home"}
class Handler(http.server.SimpleHTTPRequestHandler):
 def __init__(self,*a,**kw):super().__init__(*a,directory=str(SITE),**kw)
 def end_headers(self):
  for k,v in [("Cross-Origin-Opener-Policy","same-origin"),("Cross-Origin-Embedder-Policy","require-corp"),("Cross-Origin-Resource-Policy","same-origin")]:self.send_header(k,v)
  super().end_headers()
 def log_message(self,*a):pass
def load_report(path):
 data=json.loads(path.read_text(encoding="utf-8-sig"))
 if data.get("schema")!=1:raise ValueError("Unsupported report schema")
 run=data.get("current") or data.get("previous") or data
 if not isinstance(run.get("device"),dict):raise ValueError("Missing device")
 return run
def replay(args):
 run=load_report(args.report);dev=run["device"];scr=dev.get("screen",{})
 cfg={k:str(v) for k,v in run.get("config",{}).items() if k in FLAGS}
 cfg.update({"nonet":"","v":"21"})
 if args.raceprofile:cfg["raceprofile"]=""
 if args.no_raceprofile:cfg.pop("raceprofile",None)
 if args.mobilelimits:cfg["mobilelimits"]=""
 if args.softswizzle:cfg["softswizzle"]=""
 if args.lowcache:cfg["lowcache"]=""
 if args.lowmem:cfg["lowmem"]=""
 if args.lazyshader:cfg["lazyshader"]=""
 if args.native_swizzle:
  # An A/B control on the host, not a claim that iPhone supports this feature.
  dev=dict(dev);gpu=dict(dev.get("gpu") or {});gpu["features"]=sorted(set(gpu.get("features",[]))|{"texture-component-swizzle"});dev["gpu"]=gpu
 size={"width":max(320,min(1920,int(scr.get("viewportWidth",430)))),"height":max(320,min(1600,int(scr.get("viewportHeight",932))))}
 args.out.mkdir(parents=True,exist_ok=True)
 server=http.server.ThreadingHTTPServer(("127.0.0.1",0),Handler)
 threading.Thread(target=server.serve_forever,daemon=True).start()
 url=f"http://127.0.0.1:{server.server_port}/wiiu/?"+urllib.parse.urlencode(cfg)
 errors=[]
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
    page.on("pageerror",lambda e:errors.append(str(e)))
    page.on("crash",lambda:errors.append("Browser tab crashed"))
    page.goto(url,wait_until="domcontentloaded",timeout=30000)
    page.wait_for_function("window.pcRunReport && window.cemuLogLines",timeout=30000)
    page.locator("#wuaFileInput").set_input_files(str(args.game.resolve()))
    page.wait_for_function('!document.querySelector("#pcPlay").disabled',timeout=30000)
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
    for e in events[:2000]:
     due=(e["ms"]-offset)/1000
     if due>args.seconds:break
     page.wait_for_timeout(max(0,int((due-(time.monotonic()-start))*1000)))
     d=e["data"];key=d["key"]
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
    recorded_end=max((int(e.get("ms",0)) for e in run.get("events",[])),default=0)
    remaining=max(6,min(90,(recorded_end-offset)/1000-(time.monotonic()-start)+5))
    page.wait_for_timeout(int(remaining*1000))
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
    (args.out/"report.json").write_text(json.dumps(actual,indent=2),encoding="utf8")
    (args.out/"errors.json").write_text(json.dumps(errors,indent=2),encoding="utf8")
    target=dev.get("gpuDevice",{}).get("limits",{})
    got=(actual.get("current") or {}).get("device",{}).get("gpuDevice",{}).get("limits",{})
    diff={k:{"target":v,"actual":got.get(k)} for k,v in target.items() if got.get(k)!=v}
    (args.out/"device-limit-differences.json").write_text(json.dumps(diff,indent=2),encoding="utf8")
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
if __name__=="__main__":
 p=argparse.ArgumentParser(description=__doc__)
 p.add_argument("report",type=pathlib.Path);p.add_argument("--game",required=True,type=pathlib.Path);p.add_argument("--chrome",type=pathlib.Path);p.add_argument("--out",required=True,type=pathlib.Path);p.add_argument("--seconds",type=int,default=300);p.add_argument("--raceprofile",action="store_true");p.add_argument("--no-raceprofile",action="store_true");p.add_argument("--mobilelimits",action="store_true");p.add_argument("--native-swizzle",action="store_true");p.add_argument("--softswizzle",action="store_true");p.add_argument("--guided",action="store_true");p.add_argument("--lowcache",action="store_true");p.add_argument("--lowmem",action="store_true");p.add_argument("--lazyshader",action="store_true");p.add_argument("--race-wait",type=int,default=24)
 replay(p.parse_args())
