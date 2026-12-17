import json,tempfile,pathlib,unittest
from replay_run import load_report,compare_envelope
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
if __name__=="__main__":unittest.main()
