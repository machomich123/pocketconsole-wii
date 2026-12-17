import json,tempfile,pathlib,unittest
from replay_run import load_report,compare_envelope,compare_burst,quality_gate
class ReplayTest(unittest.TestCase):
 def test_envelope_and_crossing(self):
  run={"device":{"cores":4},"state":"interrupted","inputs":[{"type":"input","ms":1}],"emergency":{"gpuActivity":{"ms":45000,"data":{"pipelinesCreated":161,"texturesCreated":1392}}}}
  with tempfile.TemporaryDirectory() as d:
   p=pathlib.Path(d)/"logs.json"
   for obj in (run,{"schema":1,"previous":run},{"schema":1,"format":"PocketConsole all logs","report":{"schema":1,"previous":run}}):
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
 def test_short_log(self):
  with tempfile.TemporaryDirectory() as d:
   base=pathlib.Path(d)/"base.json";base.write_text(json.dumps({"schema":1,"device":{"cores":4},"config":{"pool":"1"}}))
   p=pathlib.Path(d)/"short.txt";p.write_text("PCLOG 1 "+json.dumps({"v":26,"state":"interrupted","keys":["texturesCreated"],"gpu":[[1000,100],[1880,2830]],"flags":["pool","bindingfix"],"inputs":[[123,"A",1,30]]}))
   r=load_report(p,base);self.assertEqual(r["emergency"]["gpuBurst"]["data"]["texturesCreated"],2830);self.assertTrue(r["inputs"][0]["data"]["down"]);self.assertEqual(r["config"]["pool"],"1")
if __name__=="__main__":unittest.main()
