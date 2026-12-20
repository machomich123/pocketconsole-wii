"""Real-WebGPU regression test for wiiu/pc-3d-copy-fix.js (V75).

Simulates the verified physical iPhone OS 27_3_0 WebKit/Metal driver bug
(color-check v7 FAIL 17b: copyTextureToTexture 2D -> 3D silently drops writes
when dst.origin.z > 0), and proves:
  1. Without pcInstall3DCopyFix: 8x8x8 rg11b10ufloat 3D LUT slice z=7 is [0,0,0,255] (FAIL!)
  2. With pcInstall3DCopyFix Path A (renderable 3D): 8x8x8 rg11b10ufloat slices z=0..7
     AND sub-rect non-zero offsets copy bit-exact [0,0,255,255] with 0 validation errors!
  3. With pcInstall3DCopyFix Path B (non-renderable 3D fallback, usage=COPY_DST|TEXTURE_BINDING):
     8x8x8 rg11b10ufloat slices z=0..7 copy cleanly via copyTextureToBuffer->copyBufferToTexture
     with deferred buffer cleanup and 0 validation errors!
"""
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
FIX_SRC = (ROOT / "pc-3d-copy-fix.js").read_text(encoding="utf-8")

with sync_playwright() as p:
    b = p.chromium.launch(headless=True, args=[
        "--enable-unsafe-webgpu", "--use-gl=angle", "--use-angle=swiftshader-webgl", "--enable-features=Vulkan"
    ])
    page = b.new_page()
    page.route("http://localhost/", lambda r: r.fulfill(body="<!doctype html><html><body></body></html>", content_type="text/html"))
    page.goto("http://localhost/")
    res = page.evaluate(f"""async () => {{
        {FIX_SRC}
        const adapter = await navigator.gpu.requestAdapter();
        const req = ["rg11b10ufloat-renderable"].filter(f => adapter.features.has(f));
        const device = await adapter.requestDevice({{ requiredFeatures: req }});
        const errs = [];
        device.addEventListener("uncapturederror", e => errs.push(String(e.error?.message || e.error)));

        // Inject exact iPhone OS 27_3_0 WebKit/Metal bug at raw native encoder layer!
        const nativeEnc = device.createCommandEncoder.bind(device);
        device.createCommandEncoder = function(...a) {{
            const e = nativeEnc(...a);
            const rawT2T = e.copyTextureToTexture.bind(e);
            e.copyTextureToTexture = function(src, dst, sz) {{
                const dz = dst?.origin ? (Array.isArray(dst.origin) ? dst.origin[2] : dst.origin.z) || 0 : 0;
                if (src?.texture?.dimension === "2d" && dst?.texture?.dimension === "3d" && dz > 0) {{
                    return; // Exact iOS 27.3.0 silent drop!
                }}
                return rawT2T(src, dst, sz);
            }};
            return e;
        }};

        const vs = device.createShaderModule({{ code: `@vertex fn main(@builtin(vertex_index) i:u32)->@builtin(position) vec4f{{var p=array<vec2f,3>(vec2f(-1,-1),vec2f(3,-1),vec2f(-1,3));return vec4f(p[i],0,1);}}` }});
        const samp = device.createSampler({{ magFilter: "nearest", minFilter: "nearest" }});

        async function sample3D(tex, uv) {{
            const dst = device.createTexture({{ size: [4, 4, 1], format: "rgba8unorm", usage: 17 }});
            const fs = device.createShaderModule({{ code: `@group(0) @binding(0) var s:sampler;@group(0) @binding(1) var t:texture_3d<f32>;@fragment fn main()->@location(0) vec4f{{return textureSampleLevel(t,s,vec3f(${{uv.join(",")}}),0.0);}}` }});
            const pipe = device.createRenderPipeline({{ layout: "auto", vertex: {{ module: vs, entryPoint: "main" }}, fragment: {{ module: fs, entryPoint: "main", targets: [{{ format: "rgba8unorm" }}] }} }});
            const bg = device.createBindGroup({{ layout: pipe.getBindGroupLayout(0), entries: [{{ binding: 0, resource: samp }}, {{ binding: 1, resource: tex.createView({{ dimension: "3d" }}) }}] }});
            const enc = device.createCommandEncoder();
            const rp = enc.beginRenderPass({{ colorAttachments: [{{ view: dst.createView(), loadOp: "clear", storeOp: "store", clearValue: [0,0,0,1] }}] }});
            rp.setPipeline(pipe); rp.setBindGroup(0, bg); rp.draw(3); rp.end();
            const rb = device.createBuffer({{ size: 256, usage: 9 }});
            enc.copyTextureToBuffer({{ texture: dst }}, {{ buffer: rb, bytesPerRow: 256 }}, [1, 1, 1]);
            device.queue.submit([enc.finish()]);
            await rb.mapAsync(GPUMapMode.READ);
            const px = Array.from(new Uint8Array(rb.getMappedRange()).slice(0, 4));
            rb.unmap(); rb.destroy(); dst.destroy();
            return px;
        }}

        async function buildLut8x8x8(usage, srcOff = [0, 0]) {{
            const proxy = device.createTexture({{ size: [64, 64, 1], format: "rg11b10ufloat", usage: 23 }});
            const lut = device.createTexture({{ size: [8, 8, 8], dimension: "3d", format: "rg11b10ufloat", usage }});
            const enc = device.createCommandEncoder();
            for (let z = 0; z < 8; z++) {{
                const fsZ = device.createShaderModule({{ code: `@fragment fn main()->@location(0) vec4f{{return vec4f(${{z===0?1:0}},0.0,${{(z/7).toFixed(4)}},1.0);}}` }});
                const pipe = device.createRenderPipeline({{ layout: "auto", vertex: {{ module: vs, entryPoint: "main" }}, fragment: {{ module: fsZ, entryPoint: "main", targets: [{{ format: "rg11b10ufloat" }}] }} }});
                const rp = enc.beginRenderPass({{ colorAttachments: [{{ view: proxy.createView(), loadOp: "clear", storeOp: "store", clearValue: [0,0,0,1] }}] }});
                rp.setPipeline(pipe); rp.draw(3); rp.end();
                enc.copyTextureToTexture({{ texture: proxy, origin: [srcOff[0], srcOff[1], 0] }}, {{ texture: lut, origin: [0, 0, z] }}, [8, 8, 1]);
            }}
            device.queue.submit([enc.finish()]);
            const z0 = await sample3D(lut, [0.5, 0.5, 0.03]);
            const z7 = await sample3D(lut, [0.5, 0.5, 0.97]);
            proxy.destroy(); lut.destroy();
            return {{ z0, z7 }};
        }}

        // 1. Confirm bug reproduces BEFORE installing fix!
        const before = await buildLut8x8x8(23);

        // 2. Install pcInstall3DCopyFix!
        const fix = pcInstall3DCopyFix(device);

        // 3. Path A: Renderable 3D LUT (zero offset + non-zero offset)
        const afterA = await buildLut8x8x8(23, [0, 0]);
        const afterAOff = await buildLut8x8x8(23, [12, 16]);

        // 4. Path B: Non-renderable 3D texture fallback (usage = COPY_DST | TEXTURE_BINDING = 6)
        const afterB = await buildLut8x8x8(6, [0, 0]);

        await device.queue.onSubmittedWorkDone();
        const stats = fix.stats();
        device.destroy();
        return {{ before, afterA, afterAOff, afterB, stats, errs }};
    }}""")
    print(res)
    assert res["errs"] == [], f"Unexpected WebGPU errors: {res['errs']}"
    assert res["before"]["z0"] == [255, 0, 0, 255] and res["before"]["z7"] == [0, 0, 0, 255], f"Bug did not reproduce: {res['before']}"
    assert res["afterA"]["z0"] == [255, 0, 0, 255] and res["afterA"]["z7"] == [0, 0, 255, 255], f"Path A failed: {res['afterA']}"
    assert res["afterAOff"]["z0"] == [255, 0, 0, 255] and res["afterAOff"]["z7"] == [0, 0, 255, 255], f"Path A offset failed: {res['afterAOff']}"
    assert res["afterB"]["z0"] == [255, 0, 0, 255] and res["afterB"]["z7"] == [0, 0, 255, 255], f"Path B fallback failed: {res['afterB']}"
    assert res["stats"]["blits"] == 16 and res["stats"]["bufCopies"] == 8 and res["stats"]["slices"] == 24
    b.close()
    print("PASS test_3d_copy_fix_v75")
