import { randomUUID } from "node:crypto";

import { Client, UnknownOutcomeError } from "lobsterdb";

const changes = [{ op: "insert", collection: "products", record: { name: "Lamp" } }];
const reason = `a new lamp, ${randomUUID()}`;
const db = new Client("http://127.0.0.1:7600", process.env.LOBSTER_TOKEN);

async function isInHistory() {
  let count = 0;
  for await (const entry of db.iterateHistory()) {
    if (entry.reason === reason) return true;
    count += 1;
    if (count === 1000) break;
  }
  return false;
}

try {
  await db.write(changes, { reason });
  console.log("saved");
} catch (error) {
  if (!(error instanceof UnknownOutcomeError)) throw error;
  console.log("no clear answer:", error.reason);
  console.log((await isInHistory()) ? "it is saved" : "it is not in the history");
} finally {
  await db.close();
}
