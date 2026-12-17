"""Measure real macOS process footprint, not estimated GPU descriptor sizes."""
import json, pathlib, subprocess, threading, time, sys
ROOT=pathlib.Path(__file__).resolve().parent
subprocess.run(['clang','-O2',str(ROOT/'pc_footprint.c'),'-o','/tmp/pc-footprint'],check=True)
def sample():
 rows=[]
 for line in subprocess.check_output(['/tmp/pc-footprint'],text=True).splitlines():
  pid,name,physical,rss,peak=line.split('\t');rows.append(dict(pid=int(pid),name=name,physical=int(physical),rss=int(rss),lifetimePeak=int(peak)))
 return rows
summaries=[]
for mode in ['baseline','viewless','tinycache']:
 records=[];start=time.monotonic();log=pathlib.Path('footprint-'+mode+'.jsonl')
 proc=subprocess.Popen([sys.executable,str(ROOT/'apple_pressure_lab.py'),'--mode',mode,'--rounds','3'])
 with log.open('w') as f:
  while proc.poll() is None:
   try:
    row={'seconds':time.monotonic()-start,'processes':sample()};records.append(row);f.write(json.dumps(row)+'\n');f.flush()
   except subprocess.CalledProcessError:pass
   time.sleep(.12)
 groups={}
 for row in records:
  for item in row['processes']:
   name=item['name'];g=groups.setdefault(name,{'physicalPeak':0,'rssPeak':0,'lifetimePeak':0,'samples':0});g['physicalPeak']=max(g['physicalPeak'],item['physical']);g['rssPeak']=max(g['rssPeak'],item['rss']);g['lifetimePeak']=max(g['lifetimePeak'],item['lifetimePeak']);g['samples']+=1
 summary={'mode':mode,'exit':proc.returncode,'samples':len(records),'processes':groups};summaries.append(summary);print('FOOTPRINT '+json.dumps(summary),flush=True)
pathlib.Path('footprint-summary.json').write_text(json.dumps(summaries,indent=2));assert all(r['exit']==0 for r in summaries);assert all(r['processes'] for r in summaries),'No accessible WebKit process measurements'
