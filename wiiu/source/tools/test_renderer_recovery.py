"""Crash only a disposable Chromium tab and verify PocketConsole report recovery."""
import asyncio
from contextlib import suppress
from pathlib import Path
from playwright.async_api import Error, async_playwright

SITE = Path(__file__).resolve().parents[2]
ORIGIN = "http://127.0.0.1:38117"
HTML = """<!doctype html><button id=pcCopyRun></button>
<button id=pcDownloadRun></button><script src=/pc-run-report.js></script>"""


async def main():
    async with async_playwright() as playwright:
        browser = await playwright.chromium.launch()
        try:
            context = await browser.new_context(service_workers="block")

            async def serve(route):
                if route.request.url == ORIGIN + "/":
                    await route.fulfill(body=HTML, content_type="text/html")
                elif route.request.url == ORIGIN + "/pc-run-report.js":
                    await route.fulfill(path=SITE / "pc-run-report.js")
                else:
                    await route.abort()

            await context.route("**/*", serve)
            page = await context.new_page()
            await page.goto(ORIGIN + "/")
            started = await page.evaluate("""()=>{
              pcRunStart();
              pcRunStats({frames:6400,fps:36,draws:42000});
              pcRunGpu('gpuActivity',{texturesCreated:600,textureBytesEstimated:104857600,
                textureBytesDestroyed:0,pipelinesCreated:234,submits:12000});
              flush();
              const saved = ['run','emergency','history'].map(key => `pc.wiiu.${key}.v1`);
              const previous = saved.map(key => localStorage.getItem(key));
              pcRunStopPrompt('opened');
              if(saved.some((key,i) => localStorage.getItem(key)!==previous[i])) {
                throw Error('Stop prompt rewrote a full report snapshot');
              }
              return pcRunReport().current.started;
            }""")
            session = await context.new_cdp_session(page)
            # The renderer may die before the command can acknowledge receipt.
            async with page.expect_event("crash", timeout=15000):
                request = asyncio.create_task(session.send("Page.crash"))
            request.cancel()
            with suppress(asyncio.CancelledError, Error):
                await request
            restored = await context.new_page()
            await restored.goto(ORIGIN + "/")
            recovered = await restored.evaluate("pcRunReport().previous")
            assert recovered["started"] == started
            assert recovered["state"] == "interrupted"
            assert recovered["peaks"]["frames"] == 6400
            assert recovered["emergency"]["gpuActivity"]["data"]["pipelinesCreated"] == 234
            assert recovered["history"]["recent"]
            assert recovered["events"][-1]["type"] == "stopPrompt"
            print("PASS real Chromium renderer crash, fresh-tab recovery, GPU counters and Stop checkpoint")
        finally:
            await browser.close()


if __name__ == "__main__":
    asyncio.run(asyncio.wait_for(main(), timeout=75))
