"""Compare the last two phone GPU snapshots with a local replay, without game data."""
import json
import sys
from pathlib import Path

def compare(phone, trace):
    fields = ['texturesCreated','texturesDestroyed','textureBytesEstimated','viewsCreated','pipelinesCreated','submits']
    first, last = phone['gpu'][-2:]
    if first[0] > last[0]:
        first, last = last, first
    dt = last[0] - first[0]
    if not 0 < dt <= 2000:
        raise ValueError('Need two distinct nearby GPU snapshots')
    idx = [1+phone['keys'].index(k) for k in fields]
    target = [last[i]-first[i] for i in idx]
    if min(target)<0:
        raise ValueError('Counters reset within the window')
    points = sorted((p for p in trace if p['type'] in ('gpuActivity','gpuBurst') and
                     all(k in p['data'] for k in fields)), key=lambda p:p['ms'])
    best = None
    for i, a in enumerate(points):
        for j in range(i+1,len(points)):
            b=points[j]
            elapsed=b['ms']-a['ms']
            if elapsed>dt*1.25:
                break
            if elapsed<dt*.75:
                continue
            delta=[b['data'][k]-a['data'][k] for k in fields]
            # Normalize counter errors. Include ending allocation count to align loading phases.
            score=sum(abs(x-y)/max(1,y) for x,y in zip(delta,target))
            score+=abs(elapsed-dt)/dt+abs(b['data']['texturesCreated']-last[idx[0]])/256
            if best is None or score<best[0]:
                best=(score,elapsed,delta,b)
    result={'fields':fields,'phoneMs':dt,'phone':target,'nearest':None}
    if best:
        _,elapsed,delta,b=best
        result['nearest']={'ms':elapsed,'delta':delta,'at':b['ms'],'endTextures':b['data']['texturesCreated']}
    return result

if __name__=='__main__':
    phone=Path(sys.argv[1]).read_text(encoding='utf-8-sig').strip().removeprefix('PCLOG 1 ')
    with Path(sys.argv[2]).open(encoding='utf-8-sig') as stream:
        print(json.dumps(compare(json.loads(phone),map(json.loads,stream)),indent=2))
