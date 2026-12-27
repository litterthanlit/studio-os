import http from "node:http";
import fs from "node:fs";
http
  .createServer((req, res) => {
    if (
      !["/", "/Studio-Layout.html", "/index.html"].includes(
        req.url.split("?")[0],
      )
    ) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, {
      "Content-type": "text/html;charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.end(fs.readFileSync("Studio-Layout.html"));
  })
  .listen(Number(process.env.PORT || 3000), "0.0.0.0");
