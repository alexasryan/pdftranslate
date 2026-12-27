import http from "node:http";
import fs from "node:fs";
import { run } from "./engine.js";
import puppeteer from "puppeteer-core";
http
  .createServer(async (req, res) => {
    if (req.url != "/api") {
      let f = req.url === "/" ? "index.html" : req.url.slice(1);
      if (
        ![
          "index.html",
          "icon.svg",
          "manifest.webmanifest",
          "test.html",
        ].includes(f)
      )
        return res.writeHead(404).end();
      return res
        .writeHead(200, {
          "content-type": f.endsWith("html")
            ? "text/html"
            : f.endsWith("svg")
              ? "image/svg+xml"
              : "application/json",
        })
        .end(fs.readFileSync(f));
    }
    let body = "";
    for await (let c of req) body += c;
    let o = JSON.parse(body),
      a = new AbortController();
    res.on("close", () => a.abort());
    await run(
      o,
      () =>
        puppeteer.launch({
          executablePath: "/usr/bin/chromium",
          args: ["--no-sandbox"],
        }),
      async (data) =>
        (
          await fetch("http://127.0.0.1:7777/", {
            method: "POST",
            body: JSON.stringify(data),
          })
        ).json(),
      (x) => res.write(JSON.stringify(x) + "\n"),
      a.signal,
      o.url === "https://example.com/article"
        ? fs.readFileSync("test.html", "utf8")
        : null,
    );
    res.end();
  })
  .listen(8084, "127.0.0.1");
