import pathlib
from playwright.sync_api import sync_playwright

MIP_JS = (pathlib.Path(__file__).resolve().parents[2] / "pc-mip-drop.js").read_text(encoding="utf8")

with sync_playwright() as p:
    b = p.chromium.launch(headless=True, args=["--enable-unsafe-webgpu", "--enable-unsafe-swiftshader"])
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
        // 1. 1024x1024 BC1 with 11 mips -> should drop 2 mips (256x256, 9 mips)
        const t1 = d.createTexture({{
            size: [1024, 1024, 1],
            format: "bc1-rgba-unorm",
            mipLevelCount: 11,
            usage: 7
        }});
        // Upload all 11 mips (mips 0 and 1 should be skipped cleanly, mips 2..10 shifted to 0..8)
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

        // 2. 256x256 BC5 with 9 mips -> should drop 1 mip (128x128, 8 mips)
        const t2 = d.createTexture({{
            size: [256, 256, 1],
            format: "bc5-rg-snorm",
            mipLevelCount: 9,
            usage: 7
        }});
        // Test explicit createView with baseMipLevel/mipLevelCount
        const v1 = t1.createView({{ baseMipLevel: 0, mipLevelCount: 11 }});
        const v2 = t1.createView({{ baseMipLevel: 1, mipLevelCount: 4 }});
        const v3 = t2.createView({{ baseMipLevel: 0, mipLevelCount: 1 }});
        const v4 = t1.createView();

        // Test copyBufferToTexture on dropped mip 0 (skipped) and kept mip 2 (shifted to 0)
        const enc = d.createCommandEncoder();
        const buf0 = d.createBuffer({{ size: 256 * 256 * 8, usage: 12 }});
        enc.copyBufferToTexture({{ buffer: buf0, bytesPerRow: 2048 }}, {{ texture: t1, mipLevel: 0 }}, [1024, 1024, 1]);
        enc.copyBufferToTexture({{ buffer: buf0, bytesPerRow: 512 }}, {{ texture: t1, mipLevel: 2 }}, [256, 256, 1]);
        q.submit([enc.finish()]);
        await q.onSubmittedWorkDone();

        const err = await d.popErrorScope();
        t1.destroy(); t2.destroy(); buf0.destroy();
        return {{ err: err ? err.message : null, stats: md.stats(), t1w: t1.width, t1m: t1.mipLevelCount, t2w: t2.width, t2m: t2.mipLevelCount }};
    }}""")
    print(res)
    assert res["err"] is None, f"WebGPU validation error: {res['err']}"
    assert res["t1w"] == 256 and res["t1m"] == 9
    assert res["t2w"] == 128 and res["t2m"] == 8
    assert res["stats"]["count"] == 2
    assert res["stats"]["skippedUploads"] == 3 # mip 0 + mip 1 writeTexture + mip 0 copyBufferToTexture
    assert res["stats"]["savedBytes"] > 600000
    b.close()
    print("PASS test_mip_drop_v43")
