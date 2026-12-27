// Only Cemu's private stagingTmp handles can take this route. A CPU write
// snapshots its bytes immediately. GPU-only copies remain encoder ordered.
function pcRaceTransfer(device, report, observe = null, reduce = false) {
  let serial=0;
  function mark(phase,bytes,part=0){
    if(observe)observe({serial:++serial,phase,bytes,part});
  }
  const unit = 16 * 1024 * 1024, side = 2048;
  const q = device.queue, states = new WeakMap(), fresh = new WeakSet();
  const stats = {direct:0, depth:0, avoided:0, fallback:0};
  const mem = {pending:0,peak:0,live:0,total:0};
  device.pcTransferDiag = () => ({...stats,snapPending:mem.pending,snapPeak:mem.peak,snapLive:mem.live,snapTotal:mem.total});
  function drop(s){if(s.bytes){mem.pending-=s.bytes.byteLength;mem.live--;}s.bytes=null;}
  const alloc = device.createBuffer.bind(device), write = q.writeBuffer.bind(q);
  const makeTexture = device.createTexture.bind(device);
  const makeEncoder = device.createCommandEncoder.bind(device);
  // Match the four surfaces in the recorded race, not other square textures.
  // The guest retains logical dimensions. Only the host images are reduced.
  const scaled=new WeakSet(), views=new WeakSet();
  const group=['depth32float:23','r32float:6','rg32float:23','r32float:23'];
  let atlas=false, active=false, lastUpload=null;
  const target=side/2;
  function shrink(bytes,pixelBytes,pitch=side*pixelBytes,offset=0) {
    const src=new Uint32Array(bytes.buffer,bytes.byteOffset+offset,
      (bytes.byteLength-offset)>>>2);
    const words=pixelBytes/4, out=new Uint32Array(target*target*words);
    for(let y=0,k=0;y<target;y++) {
      let i=(2*y+1)*(pitch/4)+words;
      for(let x=0;x<target;x++,i+=2*words) {
        out[k++]=src[i];
        if(words===2)out[k++]=src[i+1];
      }
    }
    return new Uint8Array(out.buffer);
  }
  if(reduce) {
    Object.assign(stats,{scaled:0,logical:0,physical:0,hostUploads:0,passes:0});
    const upload=q.writeTexture.bind(q);
    q.writeTexture=(dst,data,layout,size)=>{
      if(scaled.has(dst.texture)&&full(dst,size)) {
        const bpp=dst.texture.format==='rg32float'?8:4;
        const bytes=shrink(data,bpp,layout.bytesPerRow,layout.offset);
        stats.hostUploads+=bytes.length;
        upload(dst,bytes,{bytesPerRow:target*bpp,rowsPerImage:target},[target,target,1]);
        report({...stats});return;
      }
      return upload(dst,data,layout,size);
    };
  }
  let pipeline;
  const full = (v, size) => {
    const o=v.origin || {}, t=v.texture;
    return !v.mipLevel && !(o.x??o[0]) && !(o.y??o[1]) && !(o.z??o[2]) &&
      (scaled.has(t)||(t.width===side && t.height===side)) && t.depthOrArrayLayers===1 &&
      t.mipLevelCount===1 && t.sampleCount===1 && t.dimension==='2d' &&
      (size.width??size[0])===side && (size.height??size[1])===side &&
      (size.depthOrArrayLayers??size[2]??1)===1;
  };
  function real(s) {
    if(s.forTexture)throw new Error("Race surface staging mismatch");
    if (!s.native) {
      s.native=alloc(s.desc);
      if(s.bytes) write(s.native,0,s.bytes);
      drop(s);
      stats.fallback++;
    }
    return s.native;
  }
  device.createTexture = d => {
    const sz=d.size, w=sz?.width??sz?.[0], h=sz?.height??sz?.[1];
    if(reduce && d.format==='bc1-rgba-unorm' && ((h===4096 && (w===4076||w===4092)) || (h===2048 && (w===2036||w===2044)) || (h===1024 && (w===1016||w===1020))))atlas=true;
    const candidate=reduce && atlas && w===side && h===side &&
      (sz.depthOrArrayLayers??sz[2]??1)===1 && (d.mipLevelCount??1)===1 &&
      (d.sampleCount??1)===1 && (d.dimension??'2d')==='2d';
    if(candidate && d.format==='depth32float' && d.usage===23)active=true;
    if(candidate && active && group.includes(d.format+':'+d.usage)){
      const t=makeTexture({...d,size:[target,target,1]});
      scaled.add(t);
      if(d.usage===23 && d.format!=='depth32float'){fresh.add(t);lastUpload=t;}
      const view=t.createView.bind(t);
      t.createView=(...args)=>{const v=view(...args);views.add(v);fresh.delete(t);return v};
      const cost=d.format==='rg32float'?2*unit:unit;
      stats.logical+=cost;stats.physical+=cost/4;stats.scaled++;
      report({...stats});
      return t;
    }
    const t=makeTexture(d);
    if(t.width===side && t.height===side && ['rg32float','r32float'].includes(t.format)) {
      fresh.add(t);
      const view=t.createView.bind(t);
      t.createView=(...args)=>{fresh.delete(t);return view(...args)};
    }
    return t;
  };
  device.createBuffer = d => {
    if (d.label!=='stagingTmp' || d.usage!==12 || d.mappedAtCreation ||
        (d.size!==unit && d.size!==2*unit)) return alloc(d);
    mark('staging',d.size);
    const s={desc:{...d}};
    const handle={size:d.size,usage:d.usage,label:d.label,destroy(){drop(s);s.native?.destroy();}};
    states.set(handle,s);
    return handle;
  };
  q.writeBuffer = (b,off,data,start=0,n) => {
    const s=states.get(b);
    if(!s)return write(b,off,data,start,n);
    if(!s.native && !off && !start && data.BYTES_PER_ELEMENT===1 &&
       (n??data.byteLength)===b.size && data.byteLength===b.size) {
      mark('snapshot.begin',b.size);
      if(lastUpload && fresh.has(lastUpload) && b.size===(lastUpload.format==='rg32float'?2*unit:unit)){
        s.forTexture=lastUpload;lastUpload=null;
        s.bytes=shrink(data,b.size/(side*side));
      }else s.bytes=new Uint8Array(data);
      mem.pending+=s.bytes.byteLength;mem.total+=s.bytes.byteLength;mem.live++;
      if(mem.pending>mem.peak)mem.peak=mem.pending;
      mark('snapshot.end',b.size);
      return;
    }
    return write(real(s),off,data,start,n);
  };
  function depthCopy(enc,src,dst) {
    if(!pipeline) {
      const module=device.createShaderModule({code:`
        @group(0) @binding(0) var src:texture_depth_2d;
        @vertex fn vs(@builtin(vertex_index) i:u32)->@builtin(position) vec4f {
          return vec4f(f32((i<<1u)&2u)*2.-1.,f32(i&2u)*2.-1.,0.,1.);
        }
        @fragment fn fs(@builtin(position)p:vec4f)->@location(0) f32 {
          return textureLoad(src,vec2i(p.xy),0);
        }`});
      pipeline=device.createRenderPipeline({layout:'auto',vertex:{module,entryPoint:'vs'},
        fragment:{module,entryPoint:'fs',targets:[{format:'r32float'}]}});
    }
    const group=device.createBindGroup({layout:pipeline.getBindGroupLayout(0),
      entries:[{binding:0,resource:src.createView({aspect:'depth-only'})}]});
    const pass=enc.beginRenderPass({colorAttachments:[{view:dst.createView(),loadOp:'clear',storeOp:'store'}]});
    pass.setPipeline(pipeline);pass.setBindGroup(0,group);pass.draw(3);pass.end();
  }
  function safeRead(read,src,layout,size){
    const t=src&&src.texture;
    if(!t||!size)return read(src,layout,size);
    const mip=src.mipLevel||0;
    const bw=Math.max(1,(t.width||0)>>mip), bh=Math.max(1,(t.height||0)>>mip), bd=t.depthOrArrayLayers||1;
    const o=src.origin||{}, ox=o.x??o[0]??0, oy=o.y??o[1]??0, oz=o.z??o[2]??0;
    const sw=size.width??size[0]??0, sh=size.height??size[1]??0, sd=size.depthOrArrayLayers??size[2]??1;
    if(sw+ox<=bw&&sh+oy<=bh&&sd+oz<=bd)return read(src,layout,size);
    const nw=Math.max(0,Math.min(sw,bw-ox)), nh=Math.max(0,Math.min(sh,bh-oy)), nd=Math.max(0,Math.min(sd,bd-oz));
    stats.readClamped=(stats.readClamped||0)+1;
    if(!stats.readClamp)stats.readClamp={fmt:String(t.format||''),tex:[t.width,t.height,bd],mip,origin:[ox,oy,oz],size:[sw,sh,sd],clamped:[nw,nh,nd],bpr:layout&&layout.bytesPerRow||null};
    report({...stats});
    if(!nw||!nh||!nd)return;
    const cs=Array.isArray(size)?[nw,nh,nd]:{...size,width:nw,height:nh,depthOrArrayLayers:nd};
    return read(src,layout,cs);
  }
  device.createCommandEncoder = (...args) => {
    const enc=makeEncoder(...args);
    const read=enc.copyTextureToBuffer.bind(enc),copy=enc.copyBufferToTexture.bind(enc);
    let pending;
    function flush(){
      if(!pending)return;
      const {src,layout,size,s}=pending;
      pending=null;
      safeRead(read,src,{...layout,buffer:real(s)},size);
    }
    for(const k of ['finish','beginRenderPass','beginComputePass','copyTextureToTexture','copyBufferToBuffer','clearBuffer']){
      const orig=enc[k].bind(enc);
      enc[k]=(...a)=>{flush();if(k==="copyTextureToTexture")fresh.delete(a[1].texture);return orig(...a)};
    }
    if(reduce){
      const begin=enc.beginRenderPass.bind(enc);
      enc.beginRenderPass=d=>{
        const attachments=[...d.colorAttachments,d.depthStencilAttachment].filter(Boolean);
        const match=a=>views.has(a.view)||scaled.has(a.view);
        if(!attachments.some(match))return begin(d);
        if(!attachments.every(match))throw new Error("Mixed race surface dimensions");
        const pass=begin(d),viewport=pass.setViewport.bind(pass),scissor=pass.setScissorRect.bind(pass);
        stats.passes++;
        pass.setViewport=(x,y,w,h,z0,z1)=>viewport(x/2,y/2,w/2,h/2,z0,z1);
        pass.setScissorRect=(x,y,w,h)=>{
          const left=Math.floor(x/2),top=Math.floor(y/2);
          return scissor(left,top,w?Math.ceil((x+w)/2)-left:0,h?Math.ceil((y+h)/2)-top:0);
        };
        return pass;
      };
    }
    enc.copyTextureToBuffer=(src,layout,size)=>{
      flush();
      const s=states.get(layout.buffer);
      if(!s)return safeRead(read,src,layout,size);
      if(!s.native && !s.bytes && s.desc.size===unit && !layout.offset &&
         layout.bytesPerRow===8192 && full(src,size) &&
         src.texture.format==='depth32float' && (src.texture.usage&4)){
        pending={src,layout,size,s};return;
      }
      return safeRead(read,src,{...layout,buffer:real(s)},size);
    };
    enc.copyBufferToTexture=(layout,dst,size)=>{
      const s=states.get(layout.buffer), t=dst.texture;
      const unused=fresh.delete(t);
      if(pending && pending.s===s && !layout.offset && layout.bytesPerRow===8192 &&
         full(dst,size) && t.format==='r32float' && (t.usage&16)){
        const source=pending.src.texture;
        pending=null;
        mark('depth.begin',unit);
        depthCopy(enc,source,t);
        mark('depth.encoded',unit);
        stats.depth++;stats.avoided+=unit;report({...stats});return;
      }
      flush();
      if(!s)return copy(layout,dst,size);
      if(s.forTexture && s.forTexture===t && unused && !layout.offset && full(dst,size)
         && layout.bytesPerRow===s.desc.size/side) {
        const pitch=layout.bytesPerRow/2, rows=1048576/pitch;
        for(let y=0;y<target;y+=rows){
          mark('stripe.begin',s.desc.size,1+y/rows);
          q.writeTexture({...dst,origin:[0,y,0]},s.bytes.subarray(y*pitch,(y+rows)*pitch),
            {bytesPerRow:pitch,rowsPerImage:rows},[target,rows,1]);
          stats.hostUploads+=rows*pitch;
          mark('stripe.returned',s.desc.size,1+y/rows);
        }
        drop(s);s.forTexture=null;stats.direct++;stats.avoided+=s.desc.size;report({...stats});return;
      }
      if(unused && s.bytes && !layout.offset && full(dst,size) &&
         layout.bytesPerRow===s.desc.size/side && (t.usage&2) &&
         t.format===(s.desc.size===unit?'r32float':'rg32float')){
        // Bound each upload to 1 MiB. The destination has never been exposed as a view.
        const pitch=layout.bytesPerRow, rows=1048576/pitch;
        for(let y=0;y<side;y+=rows) {
          mark('stripe.begin',s.desc.size,1+y/rows);
          q.writeTexture({...dst,origin:[0,y,0]},s.bytes.subarray(y*pitch,(y+rows)*pitch),
            {bytesPerRow:pitch,rowsPerImage:rows},[side,rows,1]);
          mark('stripe.returned',s.desc.size,1+y/rows);
        }
        drop(s);stats.direct++;stats.avoided+=s.desc.size;report({...stats});return;
      }
      return copy({...layout,buffer:real(s)},dst,size);
    };
    return enc;
  };
}
