"""v0.7.0 redesign & enhancement real-browser Chromium regression."""
import asyncio
import base64
import threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from playwright.async_api import async_playwright

ROOT = Path(__file__).resolve().parents[1]


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


async def check_no_overflow(page, label):
    overflow = await page.evaluate("() => document.documentElement.scrollWidth - document.documentElement.clientWidth")
    assert overflow <= 1, f"{label} horizontal overflow: {overflow}px"


async def main():
    server = ThreadingHTTPServer(("127.0.0.1", 0), partial(Quiet, directory=str(ROOT)))
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    url = f"http://127.0.0.1:{server.server_port}/"
    errors = []
    try:
        async with async_playwright() as p:
            browser = await p.chromium.launch(headless=True, args=["--no-sandbox", "--disable-dev-shm-usage"])
            try:
                page = await browser.new_page(viewport={"width": 1440, "height": 900})
                page.on("pageerror", lambda e: errors.append(str(e)))
                await page.goto(url, wait_until="networkidle")
                await page.wait_for_function('document.querySelector("#visibleCount")?.textContent === "6건"')
                await check_no_overflow(page, "desktop-1440-orders")

                # 1. Persistent patient context strip across views
                banner = await page.locator("#patientBannerMeta").inner_text()
                assert "김가온" in banner and "서지훈 MD" in banner and "알레르기 미확인" in banner, banner

                # 2. Search clear & sorting
                await page.locator("#searchInput").fill("온단세트론")
                assert await page.locator("#visibleCount").inner_text() == "1건"
                assert await page.locator("#clearSearch").is_visible()
                await page.locator("#clearSearch").click()
                assert await page.locator("#visibleCount").inner_text() == "6건"

                await page.locator("#sortSelect").select_option("name")
                first_by_name = await page.locator("tbody tr[data-order-id] .drug-name").first.inner_text()
                assert first_by_name == "비사코딜", first_by_name
                await page.locator("#sortSelect").select_option("default")

                # 3. Teaching guide checklist & jump-to-order (ephemeral on reload)
                await page.locator(".teaching-guide-summary").click()
                assert await page.locator(".teaching-task-item").count() == 3
                await page.locator(".teaching-task-check input").first.check()
                assert "1 / 3 확인" in await page.locator(".guide-progress-pill").inner_text()
                await page.locator(".guide-jump-btn").first.click()
                assert "SIM-ORD-000001" in await page.locator("#detailContent").inner_text()

                # 4. Detail -> History direct jump & timeline
                await page.locator("#detailOpenHistory").click()
                assert await page.locator("#historyOrder").input_value() == "SIM-ORD-000001"
                await page.locator("#historyAction").select_option("hold")
                await page.locator("#historyWhen").fill("2026-10-10T11:15")
                await page.locator("#historyReason").fill("v0.7.0 timeline check")
                await page.locator("#historyForm button[type=submit]").click()
                assert await page.locator(".history-timeline .history-record").count() >= 1

                # 5. Kardex fold persistence for same patient, reset on patient switch
                await page.locator('[data-nav="handoff"]').click()
                await page.locator('.kardex-type-fold[data-kind="prn"] .kardex-order-item').first.wait_for()
                first_item = page.locator('.kardex-type-fold[data-kind="prn"] .kardex-order-item').first
                await first_item.locator("summary").click()
                assert await first_item.evaluate("el => el.open") is True
                await page.locator('[data-nav="patient"]').click()
                await page.locator('[data-nav="handoff"]').click()
                await page.locator('.kardex-type-fold[data-kind="prn"] .kardex-order-item').first.wait_for()
                assert await page.locator('.kardex-type-fold[data-kind="prn"] .kardex-order-item').first.evaluate("el => el.open") is True

                # Jump from Kardex back to orders detail
                await page.locator('.kardex-type-fold[data-kind="prn"] .kardex-order-item .kardex-jump-btn').first.click()
                assert await page.locator("#ordersTable").is_visible()
                assert await page.locator("#detailContent .detail-title").is_visible()

                # Switch patient resets Kardex fold
                await page.locator("#patientSelect").select_option("DEMO-P003")
                banner_p3 = await page.locator("#patientBannerMeta").inner_text()
                assert "최다온" in banner_p3 and "조현서 MD" in banner_p3, banner_p3

                # 6. Roster UI: partial month warning, no Charge/seniority labels, month mismatch notice
                await page.locator('[data-nav="roster"]').click()
                await page.locator("#micuRosterDate").fill("2026-10-02")
                await page.locator("#micuRosterDuty").select_option("D")
                partial_wb = await page.evaluate("""() => {
                  const rows = [['번호','이름',1,2,3], [1,'정하늘','D','D','N'], [2,'이서연','E','D','NC']];
                  const wb = XLSX.utils.book_new();
                  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), '2026년10월');
                  return XLSX.write(wb, {bookType:'xlsx', type:'base64'});
                }""")
                await page.locator("#teachingRosterFile").set_input_files({
                    "name": "2026_10_partial.xlsx",
                    "mimeType": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    "buffer": base64.b64decode(partial_wb),
                })
                await page.wait_for_function('document.querySelector("#teachingRosterMessage").textContent.includes("Excel을 읽었습니다")')
                await page.locator("#teachingRosterAnalyze").click()
                await page.wait_for_timeout(400)
                preview_text = await page.locator("#teachingRosterPreview").inner_text()
                assert "부분 근무표 주의" in preview_text, preview_text
                assert "Charge" not in preview_text and "저연차" not in preview_text, preview_text
                await page.locator("#teachingRosterVerify").check()
                await page.locator("#teachingRosterSave").click()
                await page.wait_for_function('document.querySelector("#teachingRosterMessage").textContent.includes("저장을 확인")')
                await page.locator('.teaching-roster-entry[data-roster-id="2026-10"] button').first.click()
                await page.wait_for_function('document.querySelector("#teachingRosterOnDuty").textContent.includes("활성")')
                active_text = await page.locator("#teachingRosterOnDuty").inner_text()
                assert "Charge" not in active_text and "저연차" not in active_text, active_text

                # Change lookup date to a different month -> month mismatch warning
                await page.locator("#micuRosterDate").fill("2026-11-02")
                await page.wait_for_function('document.querySelector("#teachingRosterOnDuty").textContent.includes("월 불일치")')

                # Clean up IndexedDB record
                page.once("dialog", lambda d: asyncio.create_task(d.accept()))
                await page.locator('.teaching-roster-entry[data-roster-id="2026-10"] button').last.click()
                await page.wait_for_function('document.querySelector("#teachingRosterList").textContent.includes("저장된 교육용 근무표가 없습니다")')

                # 7. Reload resets ephemeral teaching checklist
                await page.reload(wait_until="networkidle")
                await page.wait_for_function('document.querySelector("#visibleCount")?.textContent === "6건"')
                assert "0 / 3 확인" in await page.locator(".guide-progress-pill").inner_text()

                # 8. Tablet (900px) & Mobile (390px) responsive checks
                for label, width, height in [("tablet-900", 900, 1024), ("mobile-390", 390, 844)]:
                    vp = await browser.new_page(viewport={"width": width, "height": height})
                    vp.on("pageerror", lambda e: errors.append(str(e)))
                    await vp.goto(url, wait_until="networkidle")
                    await vp.wait_for_function('document.querySelector("#visibleCount")?.textContent === "6건"')
                    await check_no_overflow(vp, label)
                    await vp.close()

                assert not errors, errors
                print("PASS v0.7.0 Chromium: patient banner, sort/clear, teaching guide, detail->history timeline, Kardex fold persistence, roster safety/mismatch, tablet/mobile responsive.")
            finally:
                await browser.close()
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)


if __name__ == "__main__":
    asyncio.run(main())
