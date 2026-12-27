import { test } from "node:test";
import assert from "node:assert/strict";
import puppeteer from "puppeteer-core";
import { extract, restore } from "./dom.js";

test("DOM translation retains markup, identifiers, code, addresses and handles overflow", async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || "/usr/bin/chromium",
    args: ["--no-sandbox"],
  });
  try {
    const page = await browser.newPage();
    await page.setJavaScriptEnabled(false);
    await page.setContent(
      '<p>Это <b>текст</b> документа № 231-РФ.</p><p id="box" style="width:60px;height:20px;overflow:hidden">Книга</p><p hidden>Скрыто</p><a href="/">Назад</a> <code>var</code> <p>Почта: hello@example.org</p>',
    );
    assert.deepEqual(await page.evaluate(extract), {
      texts: ["Это текст документа", "Книга", "Назад", "Почта:"],
      skipped: 0,
    });
    assert.equal(
      await page.evaluate(
        restore,
        [
          "Voici le texte du document",
          "Un livre très intéressant",
          "Retour",
          "Courriel:",
        ],
        "fr",
      ),
      0,
    );
    const result = await page.evaluate(() => ({
      legal: document.querySelector("p").textContent.replace(/\s+/gu, " "),
      code: document.querySelector("code").textContent,
      email: document.querySelector("p:last-child").textContent,
      link: document.querySelector("a").getAttribute("href"),
      bold: document.querySelector("b").textContent.trim(),
      height: document.querySelector("#box").clientHeight,
    }));
    assert.equal(result.legal, "Voici le texte du document № 231-РФ.");
    assert.equal(result.code, "var");
    assert.equal(result.email, "Courriel: hello@example.org");
    assert.equal(result.link, "/");
    assert.match(result.bold, /texte/);
    assert.ok(result.height > 20);
  } finally {
    await browser.close();
  }
});
