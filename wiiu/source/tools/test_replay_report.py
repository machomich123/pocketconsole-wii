import json,tempfile,pathlib,unittest
from replay_run import load_report,compare_envelope,compare_burst,compare_loading_envelope,quality_gate,compare_reference,compare_time_trial_hud,score_marked_race,matches_solo_menu,periodic_stall_probes,summarize_thread_probe
class ReplayTest(unittest.TestCase):
 def test_phone_load_requires_peak_in_one_stalled_frame(self):
  target={"emergency":{"loadTail":[[0,10,None,None,None,71,160,0,0,0,0,0,0],
   [6000,10,None,None,None,145,539,0,0,0,0,0,6000]]}}
  def sample(ms,frame,pipelines,mib):
   return {"ms":ms,"gpuActivity":{"pipelinesCreated":pipelines,"textureBytesEstimated":mib*1048576,
    "textureBytesDestroyed":0,"queueGuard":{"presentation":{"presented":frame}}}}
  baseline=sample(100,20,150,71)
  self.assertTrue(compare_loading_envelope(target,[baseline,sample(6500,20,540,145)])["matched"])
  self.assertFalse(compare_loading_envelope(target,[baseline,sample(6500,20,540,130),sample(7000,21,550,145)])["matched"])
  self.assertFalse(compare_loading_envelope(target,[baseline,sample(20000,20,540,145)])["matched"])
  self.assertTrue(compare_loading_envelope(target,[baseline,sample(14500,20,150,71),sample(20000,20,540,145)])["matched"])
 def test_thread_probe_keeps_signed_sleep_deadline(self):
  result=summarize_thread_probe({"ms":290,"data":{"id":2,"frame":7990,"gap":114,"lines":[
   [291,"  alarm callback: 00000000 sequence=312"],
   [292,"  sleep deadline: active=1 ticks=6215625 remainingTicks=-5625"],
   [293,"  thread 01000000 Default Core 1 state=4 suspend=0 pc=00e009ec (coreinit.OSSleepTicks) lr=02000040"],
   [293,"    wait-site: 02000000 60000000"],
   [294,"    bt: 02000104 02000204"],
   [295,"  thread 01000008 RecorderThread state=2 suspend=0 pc=02000304 () lr=02000404"]]}})
  self.assertEqual(result["firstLineDelayMs"],1)
  self.assertEqual(result["guestSleep"],{"active":True,"requestedTicks":6215625,"remainingTicks":-5625})
  self.assertEqual(result["guestAlarm"],{"handler":"00000000","sequence":312})
  self.assertEqual(result["guestCoreOne"]["stack"],["02000104","02000204"])
  self.assertEqual(result["otherRunningGuestThreads"],[{"name":"RecorderThread","pc":"02000304","symbol":""}])
 def test_periodic_probe_matches_frame_before_present(self):
  phases=[0]*64;phases[3]=1
  windows=[{"id":1,"firstFrame":60,"frames":70,"phaseCounts":phases}]
  rows=[[3,120,0,0,0,0,0],[67,143,0,0,0,0,0],[131,120,0,0,0,0,0]]
  snapshots=[{"afterFrame":66,"samples":[[800,105,4,None,None,0,None,0,541,None,0,541]]},
             {"afterFrame":67,"samples":[[900,110,2,None,None,0]]}]
  report={"emergency":{"gpuActivity":{"data":{"intervals":{"slow":rows}}},
                       "frameGapProbe":{"data":{"windows":snapshots}}}}
  self.assertEqual(periodic_stall_probes(report,windows),[
   {"window":1,"frame":67,"gapMs":143,"samples":[{"gapAtSampleMs":105,"nativeZone":4,"asyncPipelines":0,"queueFenceTarget":0,"queueCompleted":541,"totalSubmits":541}]}])
 def test_marked_window_requires_full_sample_and_rejects_stalls(self):
  sample={"done":True,"frames":512,"totalMs":12800,"maxMs":44}
  self.assertEqual(score_marked_race(sample,30),(40.0,[]))
  self.assertIn("marked window ran below target FPS",score_marked_race(sample,60)[1])
  self.assertIn("visible stall in marked window",score_marked_race({**sample,"maxMs":100},30)[1])
  self.assertIsNone(score_marked_race({**sample,"frames":510},30)[0])
 def test_solo_menu_match_ignores_preview_but_requires_both_labels(self):
  from PIL import Image
  with tempfile.TemporaryDirectory() as d:
   reference=pathlib.Path(d)/"menu.png";current=pathlib.Path(d)/"current.png"
   menu=Image.new("RGB",(1000,1000),(230,230,230))
   menu.save(reference)
   menu.paste((0,0,0),(500,0,1000,1000));menu.save(current)
   self.assertTrue(matches_solo_menu(reference,current))
   menu.paste((0,0,0),(190,299,285,322));menu.save(current)
   self.assertTrue(matches_solo_menu(reference,current))
   menu.paste((0,0,0),(190,347,460,367));menu.save(current)
   self.assertFalse(matches_solo_menu(reference,current))
 def test_time_trial_hud_confirmation_ignores_scenery_but_rejects_missing_labels(self):
  from PIL import Image
  with tempfile.TemporaryDirectory() as d:
   reference=pathlib.Path(d)/"race.png";current=pathlib.Path(d)/"current.png"
   frame=Image.new("RGB",(1000,1000),(60,80,20))
   frame.paste((255,230,35),(65,520,83,535))
   frame.paste((230,230,230),(149,520,170,535))
   frame.save(reference)
   frame.paste((0,0,0),(300,230,1000,560));frame.save(current)
   self.assertTrue(compare_time_trial_hud(reference,current)["matched"])
   frame.paste((0,0,0),(146,519,176,540));frame.save(current)
   self.assertFalse(compare_time_trial_hud(reference,current)["matched"])
 def test_envelope_and_crossing(self):
  run={"device":{"cores":4},"state":"interrupted","inputs":[{"type":"input","ms":1}],"emergency":{"gpuActivity":{"ms":45000,"data":{"pipelinesCreated":161,"texturesCreated":1392}}}}
  with tempfile.TemporaryDirectory() as d:
   p=pathlib.Path(d)/"logs.json"
   for obj in (run,{"schema":1,"run":run},{"schema":1,"previous":run},{"schema":1,"format":"PocketConsole all logs","report":{"schema":1,"previous":run}}):
    p.write_text(json.dumps({"schema":1,**obj}))
    self.assertEqual(load_report(p)["inputs"],run["inputs"])
  samples=[{"gpuActivity":{"pipelinesCreated":160,"texturesCreated":1393}},{"gpuActivity":{"pipelinesCreated":162,"texturesCreated":1393}}]
  comp=compare_envelope(run,{},samples)
  self.assertTrue(comp["all_counts_reached_in_one_sample"])
  self.assertEqual(comp["first_crossing"],samples[1])
  self.assertFalse(compare_envelope(run,{},samples[:1])["all_counts_reached_in_one_sample"])
 def test_burst_and_failed_race(self):
  t={"emergency":{"gpuActivity":{"ms":1000,"data":{"texturesCreated":100}},"gpuBurst":{"ms":1880,"data":{"texturesCreated":2830}}}}
  points=[{"type":"gpuBurst","ms":1000,"data":{"texturesCreated":100}},{"type":"gpuBurst","ms":1880,"data":{"texturesCreated":2830}}]
  b=compare_burst(t,points);self.assertTrue(b["same_window_crossed"])
  self.assertFalse(quality_gate(t,{},[{"stats":{"frames":500,"fps":0}}]*20,[],b)["passed"])
  self.assertTrue(quality_gate(t,{},[{"stats":{"frames":i*30,"fps":60}} for i in range(20)],[],b)["passed"])
 def test_visual_reference_detects_dark_quadrants(self):
  from PIL import Image
  with tempfile.TemporaryDirectory() as d:
   ref=pathlib.Path(d)/"reference.png";got=pathlib.Path(d)/"actual.png"
   Image.new("RGB",(64,64),(120,200,100)).save(ref)
   Image.new("RGB",(64,64),(121,200,100)).save(got)
   self.assertTrue(compare_reference(ref,got)["matched"])
   with Image.open(got) as image:
    bad=image.copy()
   bad.paste((0,0,0),(32,32,64,64))
   bad.save(got)
   self.assertEqual(compare_reference(ref,got)["differentPixelFraction"], .25)

 def test_short_log(self):
  with tempfile.TemporaryDirectory() as d:
   base=pathlib.Path(d)/"base.json";base.write_text(json.dumps({"schema":1,"device":{"cores":4},"config":{"pool":"1"}}))
   p=pathlib.Path(d)/"short.txt";p.write_text("PCLOG 1 "+json.dumps({"v":26,"state":"interrupted","keys":["texturesCreated"],"gpu":[[1000,100],[1880,2830]],"flags":["pool","bindingfix"],"inputs":[[123,"A",1,30]]}))
   r=load_report(p,base);self.assertEqual(r["emergency"]["gpuBurst"]["data"]["texturesCreated"],2830);self.assertTrue(r["inputs"][0]["data"]["down"]);self.assertEqual(r["config"]["pool"],"1")
if __name__=="__main__":unittest.main()
