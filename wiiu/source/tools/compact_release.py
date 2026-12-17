from pathlib import Path
import hashlib
site=Path(__file__).resolve().parents[2]
src=site/'build/cemu_web.wasm'
b=bytearray(src.read_bytes())
assert hashlib.sha256(b).hexdigest()=='29d62cac07dbe18edbed14ca16f1ffd8522280b533e187dda8b239e66826e541'
def sleb(n,bits=32):
 if n>=1<<(bits-1):n-=1<<bits
 out=bytearray()
 while True:
  x=n&127;n>>=7
  done=(n==0 and not x&64) or (n==-1 and x&64)
  out.append(x if done else x|128)
  if done:return bytes(out)
def uleb(n):
 out=bytearray()
 while True:
  x=n&127;n>>=7;out.append(x|(128 if n else 0))
  if not n:return bytes(out)
def readu(pos):
 v=0;shift=0
 while True:
  x=b[pos];pos+=1;v|=(x&127)<<shift;shift+=7
  if not x&128:return v,pos
host=0x0fff0000
base=0x2fff0000
end=0x80000000
changes=[
 (0x0c03f1,0x23ff0000,host),
 (0x0c0436,0x23ff0000,host),
 (0x0c0444,0x23ff0001,host+1),
 (0x0c0481,0x24000000,host+65536),
 (0x0c0496,0x23ff0000,host),
 (0x3194e5,0x43ff0000,base),
 (0x4632f5,0x23feffff,host-1),
 (0x4636f8,0x23feffff,host-1),
 (0x61ab04,0x93ffffff,end-1),
 (0x61ab0d,0x94000000,end),
 (0x61ab20,0x23ff0000,host),
 (0x61ab3b,0x43ff0000,base),
]
for pos,old,new in changes:
 a=bytes([0x41])+sleb(old);z=bytes([0x41])+sleb(new)
 assert b[pos:pos+len(a)]==a,(hex(pos),a.hex(),b[pos:pos+len(a)].hex())
 assert len(a)==len(z),(hex(pos),len(a),len(z))
 b[pos:pos+len(a)]=z
# sbrk: check new absolute program break in i64 before atomic update. Fail safely with ENOMEM if host heap exceeds limit.
pos=0x0a2b7e
a=bytes([0x42])+sleb(0xffffffff,64);z=bytes([0x42])+sleb(host,64)
assert b[pos:pos+len(a)]==a and len(a)==len(z)
b[pos:pos+len(a)]=z
# import section: exact shared env.memory limits (3, min37888, max65535).
p=8;found=0
while p<len(b):
 sid=b[p];n,start=readu(p+1);stop=start+n
 if sid==2:
  needle=b'\x03env\x06memory\x02\x03'+uleb(37888)+uleb(65535)
  idx=b.find(needle,start,stop)
  assert idx>=0 and b.find(needle,idx+1,stop)<0
  repl=b'\x03env\x06memory\x02\x03'+uleb(32768)+uleb(32768)
  assert len(repl)==len(needle)
  b[idx:idx+len(needle)]=repl;found+=1
 p=stop
assert found==1
out=site/'build/cemu_web-compact.wasm'
out.write_bytes(b)
print('Candidate:',len(b),'bytes; initial/max 2048 MiB; host heap hard limit',hex(host),'SHA256',hashlib.sha256(b).hexdigest())
