import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import fs from "node:fs";
import path from "node:path";
import { createApp } from "./app";
import { openDatabase } from "./db";

const dataFile = path.resolve(process.env.DATA_FILE || path.join(process.cwd(), "data", "app.sqlite"));
const db = await openDatabase(dataFile);
const app = createApp(db);
const legacyRoot = path.resolve(process.cwd(), "../legacy");

app.use("/kalkulyator/*", serveStatic({
  root: legacyRoot,
  rewriteRequestPath: (requestPath) => requestPath.replace(/^\/kalkulyator/, "") || "/"
}));

if (fs.existsSync(path.join(process.cwd(), "dist", "index.html"))) {
  app.use("/*", serveStatic({ root: path.join(process.cwd(), "dist") }));
  app.get("*", serveStatic({ root: path.join(process.cwd(), "dist"), path: "index.html" }));
}

const port = Number(process.env.PORT || 8787);
const hostname = process.env.HOST || "127.0.0.1";
serve({ fetch: app.fetch, port, hostname }, (info) => {
  console.log(`Портал «Дом с самоваром» слушает http://${info.address}:${info.port}`);
});
