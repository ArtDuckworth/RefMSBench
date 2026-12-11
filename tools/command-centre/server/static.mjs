import fs from "node:fs";
import path from "node:path";
import { DIST } from "./config.mjs";
import { send } from "./http.mjs";
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".map": "application/json",
  ".woff2": "font/woff2",
};

function safeStatic(urlPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath.split("?")[0]);
  } catch {
    return null;
  }
  if (decoded === "/" || decoded === "") {
    decoded = "index.html";
  }
  decoded = decoded.replace(/^\/+/, "");
  const abs = path.normalize(path.join(DIST, decoded));
  if (!abs.startsWith(DIST + path.sep) && abs !== DIST) {
    return null;
  }
  return abs;
}

export function serveStatic(req, res) {
  const file = safeStatic(req.url || "/");
  if (!file) {
    send(res, 400, "bad path");
    return;
  }
  fs.stat(file, (err, st) => {
    const target =
      !err && st.isDirectory() ? path.join(file, "index.html") : file;
    fs.readFile(target, (e, data) => {
      if (e) {
        if (
          req.url &&
          !req.url.startsWith("/api") &&
          !path.extname(req.url.split("?")[0])
        ) {
          fs.readFile(path.join(DIST, "index.html"), (e2, html) => {
            if (e2) {
              send(res, 404, "build missing — run make command-centre");
              return;
            }
            res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
            res.end(html);
          });
          return;
        }
        send(res, 404, "not found");
        return;
      }
      const ext = path.extname(target);
      res.writeHead(200, {
        "content-type": MIME[ext] || "application/octet-stream",
      });
      res.end(data);
    });
  });
}
