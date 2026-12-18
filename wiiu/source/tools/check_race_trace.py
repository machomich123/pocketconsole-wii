"""Locate V40's upload + depth pair in a replay trace. No game bytes required."""
import json
import sys

def completed_batches(stream):
    pending = {}
    for line in stream:
        event = json.loads(line)
        if event['type'] != 'gpuOps':
            continue
        d = event['data']
        if 'part' not in d:
            yield d
            continue
        key = d['submit']
        parts = pending.setdefault(key, {})
        if d['part'] in parts or d['dropped']:
            raise ValueError(f'invalid chunk for submit {key}')
        parts[d['part']] = d
        if d['final']:
            if sorted(parts) != list(range(d['part']+1)):
                raise ValueError(f'missing chunk for submit {key}')
            yield dict(d, ops=[op for i in range(len(parts)) for op in parts[i]['ops']])
            del pending[key]
    if pending:
        raise ValueError(f'incomplete submission(s): {list(pending)}')

def find(stream):
    textures = {}
    for batch in completed_batches(stream):
        buffers = {}
        writes = {}
        steps = []
        for index, op in enumerate(batch['ops']):
            if op[0] == 'texture':
                textures[op[1]] = op[2]
            elif op[0] == 'buffer' and op[3] == 12:
                buffers[op[1]] = op[2]
            elif op[0] == 'writeBuffer':
                writes[op[1]] = op[2:]
            elif op[0] == 'bufferToTexture':
                _, b, t, size = op
                texture = textures.get(t,{})
                if size != dict(w=2048,h=2048,z=1) or texture.get('size') != size or texture.get('usage') != 23:
                    continue
                fmt = texture['format']
                expected = {'r32float':16,'rg32float':32}.get(fmt,0) << 20
                if not expected or buffers.get(b) != expected:
                    continue
                if writes.get(b) == [0,expected]:
                    steps.append((fmt,index,t,b))
                elif fmt=='r32float' and index:
                    last=batch['ops'][index-1]
                    if last[0]=='readback' and last[2:]==[b,size] and textures.get(last[1],{}).get('format')=='depth32float':
                        steps.append(('depth',index,t,b))
        for a,b,c in zip(steps,steps[1:],steps[2:]):
            if [a[0],b[0],c[0]] != ['rg32float','r32float','depth'] or b[2]!=c[2]:
                continue
            if batch['dropped'] or len({a[3],b[3],c[3]})!=3:
                continue
            yield {'submit':batch['submit'],'steps':[a,b,c],'bytes':sum(buffers[x[3]] for x in [a,b,c])}

if __name__=='__main__':
    with open(sys.argv[1], encoding='utf8') as f:
        matches=list(find(f))
    print(json.dumps(matches[:3]),'match count',len(matches))
    if not matches: sys.exit(1)
