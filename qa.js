import { chromium } from "playwright";
const browser = await chromium.launch({
  executablePath: "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
for (const mobile of [false, true]) {
  let page = await browser.newPage({
    viewport: mobile
      ? { width: 390, height: 844 }
      : { width: 1440, height: 940 },
    isMobile: mobile,
    hasTouch: mobile,
  });
  page.on("pageerror", console.error);
  page.on("console", (m) => {
    if (m.type() === "error") console.error(m.text());
  });
  await page.goto("http://127.0.0.1:8084");
  let name = mobile ? "mobile" : "desktop";
  await page.screenshot({ path: "shared/" + name + ".png", fullPage: true });
  await page.fill("#url", "https://example.com/article");
  if (mobile) await page.click("#mobile");
  await page.click("#submit");
  await page.waitForSelector("#download:visible", { timeout: 35000 });
  await page.screenshot({ path: "shared/" + name + "-result.png" });
  let d = page.waitForEvent("download");
  await page.click("#download");
  let file = await d;
  console.log(file.suggestedFilename());
  await file.saveAs("shared/" + name + "_FR.pdf");
  await page.close();
}
await browser.close();
