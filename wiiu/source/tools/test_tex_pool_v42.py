import pathlib
from playwright.sync_api import sync_playwright

POOL_JS = (pathlib.Path(__file__).resolve().parents[2] / "pc-tex-pool.js").read_text(encoding="utf8")

with sync_playwright() as p:
    b = p.chromium.launch(headless=True, args=["--enable-unsafe-webgpu", "--enable-unsafe-swiftshader"])
    page = b.new_page()
    page.route("http://127.0.0.1/**", lambda route: route.fulfill(content_type="text/html", body="<title>texpool</title>"))
    page.goto("http://127.0.0.1/")
    res = page.evaluate(f"""async () => {{
        {POOL_JS}
        const a = await navigator.gpu.requestAdapter();
        if (!a) return "no adapter";
        const d = await a.requestDevice({{ requiredFeatures: ["rg11b10ufloat-renderable"] }});
        const q = d.queue;
        let nativeCreates = 0;
        const origCreate = d.createTexture.bind(d);
        d.createTexture = desc => {{ nativeCreates++; return origCreate(desc); }};
        const pool = pcInstallTexPool(d);

        d.pushErrorScope("validation");
        // Simulate 5 submits of cubemap growth (z=1..5 created and destroyed, z=6 kept)
        const kept = [];
        for (let round = 0; round < 5; round++) {{
            const enc = d.createCommandEncoder();
            for (let c = 0; c < 10; c++) {{
                let prev = null;
                for (let z = 1; z <= 6; z++) {{
                    const t = d.createTexture({{
                        size: [32, 32, z],
                        format: "rg11b10ufloat",
                        usage: 23
                    }});
                    const pass = enc.beginRenderPass({{
                        colorAttachments: [{{
                            view: t.createView({{ dimension: "2d", baseArrayLayer: z - 1, arrayLayerCount: 1 }}),
                            clearValue: {{ r: round * 0.1, g: z * 0.1, b: 0.5, a: 1 }},
                            loadOp: "clear",
                            storeOp: "store"
                        }}]
                    }});
                    pass.end();
                    if (prev) {{
                        enc.copyTextureToTexture({{ texture: prev }}, {{ texture: t }}, [32, 32, z - 1]);
                        prev.destroy();
                        prev.destroy(); // double-destroy must be safe no-op
                    }}
                    prev = t;
                }}
                kept.push(prev);
            }}
            q.submit([enc.finish()]);
            await q.onSubmittedWorkDone();
        }}
        const err = await d.popErrorScope();
        for (const t of kept) t.destroy();
        pool.destroyAll();
        return {{ err: err ? err.message : null, nativeCreates, stats: pool.stats() }};
    }}""")
    print(res)
    assert res["err"] is None, f"WebGPU validation error: {res['err']}"
    # 5 rounds * 10 cubemaps:
    # z=6 (not pooled): 50 native creates
    # z=1..5: 50 native creates on round 0, then 200 pool hits on rounds 1..4!
    assert res["stats"]["hits"] == 200, f"Expected 200 hits, got {res['stats']}"
    assert res["stats"]["misses"] == 50, f"Expected 50 misses, got {res['stats']}"
    assert res["nativeCreates"] == 100, f"Expected 100 native creates (instead of 300), got {res['nativeCreates']}"
    b.close()
    print("PASS test_tex_pool_v42")
