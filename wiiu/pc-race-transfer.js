// Only Cemu's private stagingTmp handles can take this route. A CPU write
// snapshots its bytes immediately. GPU-only copies remain encoder ordered.
function pcRaceTransfer(device, report, observe = null) {
  let serial=0;
  function mark(phase,bytes,part=0){
    if(observe)observe({serial:++serial,phase,bytes,part});
  }
  const unit = 16 * 1024 * 1024, side = 2048;
  const q = device.queue, states = new WeakMap(), fresh = new WeakSet();
  const stats = {direct:0, depth:0, avoided:0, fallback:0};
  const alloc = device.createBuffer.bind(device), write = q.writeBuffer.bind(q);
  const makeTexture = device.createTexture.bind(device);
  const makeEncoder = device.createCommandEncoder.bind(device);
  let pipeline;
  const full = (v, size) => {
    const o=v.origin || {}, t=v.texture;
    return !v.mipLevel && !(o.x??o[0]) && !(o.y??o[1]) && !(o.z??o[2]) &&
      t.width===side && t.height===side && t.depthOrArrayLayers===1 &&
      t.mipLevelCount===1 && t.sampleCount===1 && t.dimension==='2d' &&
      (size.width??size[0])===side && (size.height??size[1])===side &&
      (size.depthOrArrayLayers??size[2]??1)===1;
  };
  function real(s) {
    if (!s.native) {
      s.native=alloc(s.desc);
      if(s.bytes) write(s.native,0,s.bytes);
      s.bytes=null;
      stats.fallback++;
    }
    return s.native;
  }
  device.createTexture = d => {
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
    const handle={size:d.size,usage:d.usage,label:d.label,destroy(){s.bytes=null;s.native?.destroy();}};
    states.set(handle,s);
    return handle;
  };
  q.writeBuffer = (b,off,data,start=0,n) => {
    const s=states.get(b);
    if(!s)return write(b,off,data,start,n);
    if(!s.native && !off && !start && data.BYTES_PER_ELEMENT===1 &&
       (n??data.byteLength)===b.size && data.byteLength===b.size) {
      mark('snapshot.begin',b.size);
      s.bytes=new Uint8Array(data);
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
  device.createCommandEncoder = (...args) => {
    const enc=makeEncoder(...args);
    const read=enc.copyTextureToBuffer.bind(enc),copy=enc.copyBufferToTexture.bind(enc);
    let pending;
    function flush(){
      if(!pending)return;
      const {src,layout,size,s}=pending;
      pending=null;
      read(src,{...layout,buffer:real(s)},size);
    }
    for(const k of ['finish','beginRenderPass','beginComputePass','copyTextureToTexture','copyBufferToBuffer','clearBuffer']){
      const orig=enc[k].bind(enc);
      enc[k]=(...a)=>{flush();if(k==="copyTextureToTexture")fresh.delete(a[1].texture);return orig(...a)};
    }
    enc.copyTextureToBuffer=(src,layout,size)=>{
      flush();
      const s=states.get(layout.buffer);
      if(!s)return read(src,layout,size);
      if(!s.native && !s.bytes && s.desc.size===unit && !layout.offset &&
         layout.bytesPerRow===8192 && full(src,size) &&
         src.texture.format==='depth32float' && (src.texture.usage&4)){
        pending={src,layout,size,s};return;
      }
      return read(src,{...layout,buffer:real(s)},size);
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
        s.bytes=null;stats.direct++;stats.avoided+=s.desc.size;report({...stats});return;
      }
      return copy({...layout,buffer:real(s)},dst,size);
    };
    return enc;
  };
}
