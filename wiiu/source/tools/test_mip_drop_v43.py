import pathlib
from playwright.sync_api import sync_playwright

MIP_JS = (pathlib.Path(__file__).resolve().parents[2] / "pc-mip-drop.js").read_text(encoding="utf8")

with sync_playwright() as p:
    b = p.chromium.launch(headless=True, args=["--enable-unsafe-webgpu", "--enable-unsafe-swiftshader", "--use-gl=angle", "--use-angle=swiftshader"])
    page = b.new_page()
    page.route("http://127.0.0.1/**", lambda route: route.fulfill(content_type="text/html", body="<title>mipdrop</title>"))
    page.goto("http://127.0.0.1/")
    res = page.evaluate(f"""async () => {{
        {MIP_JS}
        const a = await navigator.gpu.requestAdapter();
        if (!a) return "no adapter";
        if (!a.features.has("texture-compression-bc")) return "no bc";
        const d = await a.requestDevice({{ requiredFeatures: ["texture-compression-bc"] }});
        const q = d.queue;
        const md = pcInstallMipDrop(d);

        d.pushErrorScope("validation");
        // 1. 1024x1024 BC1 with 11 mips -> V52.3/V71 drops 4 mips -> 64x64, 7 mips
        const t1 = d.createTexture({{
            size: [1024, 1024, 1],
            format: "bc1-rgba-unorm",
            mipLevelCount: 11,
            usage: 7
        }});
        for (let lvl = 0; lvl < 11; lvl++) {{
            const mw = Math.max(1, 1024 >> lvl), mh = Math.max(1, 1024 >> lvl);
            const bw = Math.ceil(mw / 4), bh = Math.ceil(mh / 4);
            const bytesPerRow = bw * 8;
            q.writeTexture(
                {{ texture: t1, mipLevel: lvl }},
                new Uint8Array(bytesPerRow * bh),
                {{ bytesPerRow, rowsPerImage: bh }},
                [bw * 4, bh * 4, 1]
            );
        }}

        // 2. 256x256 BC5 normal/mask -> drops 2 mips -> 64x64, 7 mips; 128x128 BC5 eye map -> preserved 128x128!
        const t2 = d.createTexture({{ size: [256, 256, 1], format: "bc5-rg-snorm", mipLevelCount: 9, usage: 7 }});
        const tEye = d.createTexture({{ size: [128, 128, 1], format: "bc5-rg-snorm", mipLevelCount: 8, usage: 7 }});
        const v1 = t1.createView({{ baseMipLevel: 0, mipLevelCount: 11 }});
        const v2 = t1.createView({{ baseMipLevel: 1, mipLevelCount: 4 }});
        const v3 = t2.createView({{ baseMipLevel: 0, mipLevelCount: 1 }});
        const v4 = t1.createView();

        // 3. Giant 1-mip 4092x4096 BC1 atlas uploaded via Cemu's >4 MiB stagingTmp -> halved to 2044x2048 + valid green pixels!
        const tAtlas = d.createTexture({{ size: [4092, 4096, 1], format: "bc1-rgba-unorm", mipLevelCount: 1, usage: 7 }});
        const bwA = Math.ceil(4092 / 4), bhA = 1024, rowPitchA = ((bwA * 8) + 255) & ~255;
        const stg = d.createBuffer({{ label: "stagingTmp", size: rowPitchA * bhA, usage: 12 }});
        const bc1Green = new Uint8Array(rowPitchA * bhA);
        // Fill every 4x4 BC1 block with pure green (RGB565 0x07E0 = [0xE0, 0x07, 0xE0, 0x07, 0, 0, 0, 0])
        const u32 = new Uint32Array(bc1Green.buffer);
        for (let y = 0; y < bhA; y++) {{
            const base = (y * rowPitchA) >>> 2;
            for (let x = 0; x < bwA; x++) {{
                u32[base + x * 2] = 0x07E007E0;
                u32[base + x * 2 + 1] = 0;
            }}
        }}
        q.writeBuffer(stg, 0, bc1Green);

        const enc = d.createCommandEncoder();
        const buf0 = d.createBuffer({{ size: 256 * 256 * 8, usage: 12 }});
        enc.copyBufferToTexture({{ buffer: buf0, bytesPerRow: 2048 }}, {{ texture: t1, mipLevel: 0 }}, [1024, 1024, 1]);
        enc.copyBufferToTexture({{ buffer: buf0, bytesPerRow: 256 }}, {{ texture: t1, mipLevel: 5 }}, [32, 32, 1]);
        enc.copyBufferToTexture({{ buffer: stg, offset: 0, bytesPerRow: rowPitchA, rowsPerImage: bhA }}, {{ texture: tAtlas, mipLevel: 0 }}, [4092, 4096, 1]);

        // Sample tAtlas into a 4x4 RGBA8 render target and read back exact pixel!
        const outTex = d.createTexture({{ size: [4, 4, 1], format: "rgba8unorm", usage: 16 | 1 }});
        const mod = d.createShaderModule({{ code: `
            @vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {{
                var p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
                return vec4f(p[i], 0.0, 1.0);
            }}
            @group(0) @binding(0) var s: sampler;
            @group(0) @binding(1) var t: texture_2d<f32>;
            @fragment fn fs() -> @location(0) vec4f {{ return textureSample(t, s, vec2f(0.5, 0.5)); }}
        ` }});
        const pipe = d.createRenderPipeline({{
            layout: "auto",
            vertex: {{ module: mod, entryPoint: "vs" }},
            fragment: {{ module: mod, entryPoint: "fs", targets: [{{ format: "rgba8unorm" }}] }}
        }});
        const bg = d.createBindGroup({{
            layout: pipe.getBindGroupLayout(0),
            entries: [{{ binding: 0, resource: d.createSampler() }}, {{ binding: 1, resource: tAtlas.createView() }}]
        }});
        const rp = enc.beginRenderPass({{ colorAttachments: [{{ view: outTex.createView(), loadOp: "clear", storeOp: "store", clearValue: [0,0,0,0] }}] }});
        rp.setPipeline(pipe); rp.setBindGroup(0, bg); rp.draw(3); rp.end();
        const readBuf = d.createBuffer({{ size: 256 * 4, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }});
        enc.copyTextureToBuffer({{ texture: outTex }}, {{ buffer: readBuf, bytesPerRow: 256 }}, [1, 1, 1]);
        q.submit([enc.finish()]);
        await q.onSubmittedWorkDone();
        await readBuf.mapAsync(GPUMapMode.READ);
        const atlasPx = Array.from(new Uint8Array(readBuf.getMappedRange()).slice(0, 4));
        readBuf.unmap();

        const liveBeforeDestroy = md.stats().liveSavedBytes;
        const err = await d.popErrorScope();
        t1.destroy(); t2.destroy(); tEye.destroy(); tAtlas.destroy(); stg.destroy(); buf0.destroy(); outTex.destroy(); readBuf.destroy();
        return {{
            err: err ? err.message : null, stats: md.stats(), liveBeforeDestroy,
            t1w: t1.width, t1m: t1.mipLevelCount, t2w: t2.width, t2m: t2.mipLevelCount,
            eyeW: tEye.width, atlasW: tAtlas.width, atlasH: tAtlas.height, atlasPx
        }};
    }}""")
    print(res)
    assert res["err"] is None, f"WebGPU validation error: {res['err']}"
    assert res["t1w"] == 32 and res["t1m"] == 6
    assert res["t2w"] == 32 and res["t2m"] == 6
    assert res["eyeW"] == 128
    assert res["atlasW"] == 1020 and res["atlasH"] == 1024
    assert res["atlasPx"] == [0, 255, 0, 255], f"Bad atlas pixel: {res['atlasPx']}"
    assert res["stats"]["count"] == 3
    assert res["stats"]["halvedCount"] == 1
    assert res["stats"]["halvedUploads"] == 1
    assert res["stats"]["skippedUploads"] == 6 # mip 0..4 writeTexture + mip 0 copyBufferToTexture
    assert res["liveBeforeDestroy"] > 8_500_000
    assert res["stats"]["liveSavedBytes"] == 0
    b.close()
    print("PASS test_mip_drop_v43")
