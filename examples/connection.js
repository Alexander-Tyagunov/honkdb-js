import { readFileSync } from "node:fs";

import { Client, HonkError } from "honkdb";

const db = new Client(
  "https://db.example.com:7600",
  readFileSync(process.env.HONK_TOKEN_FILE, "utf8").trim(),
  { ca: "company-ca.pem", timeout: 10_000, connectTimeout: 2_000, maxConnections: 4 },
);
try {
  const [[count]] = (await db.query("products | agg count()")).rows;
  console.log(count, "products");
} catch (error) {
  if (!(error instanceof HonkError)) throw error;
  console.error(`No answer: ${error.message}`);
  process.exitCode = 1;
} finally {
  await db.close();
}
