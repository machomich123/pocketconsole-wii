import json, unittest
from check_race_trace import completed_batches

def chunk(part,final):
    return json.dumps({'type':'gpuOps','data':{'part':part,'final':final,'ops':[part],'submit':1,'dropped':0}})

class Capture(unittest.TestCase):
    def test_valid(self):
        self.assertEqual(list(completed_batches([chunk(0,False),chunk(1,True)]))[0]['ops'],[0,1])
    def test_invalid(self):
        for lines in [[chunk(0,False)],[chunk(1,True)],[chunk(0,False),chunk(0,True)]]:
            with self.assertRaises(ValueError):
                list(completed_batches(lines))
    def test_old(self):
        x={'submit':2,'ops':[],'dropped':0}
        self.assertEqual(list(completed_batches([json.dumps({'type':'gpuOps','data':x})])),[x])

if __name__=='__main__':unittest.main()
