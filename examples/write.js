import { Client, LobsterError, UnknownOutcomeError } from "lobsterdb";

const changes = [
  { op: "insert", collection: "products", record: { name: "Lamp", price: "24.50" } },
  { op: "update", collection: "products", id: 1, record: { price: "24.50" } },
  { op: "delete", collection: "items", id: 1 },
];
const db = new Client("http://127.0.0.1:7600", process.env.LOBSTER_TOKEN);
try {
  const preview = await db.dryRun(changes);
  for (const { id, before, after } of preview.records) {
    console.log(id, JSON.stringify(before), "->", JSON.stringify(after));
  }
  const saved = await db.write(changes, { reason: "new prices" });
  console.log("the new product has the id", saved.insertedIds[0]);
} catch (error) {
  if (!(error instanceof LobsterError)) throw error;
  const isUnknown = error instanceof UnknownOutcomeError;
  const text = isUnknown ? "Saved or not: look before you send it again" : "Not saved";
  console.error(`${text}: ${error.message}`);
  process.exitCode = 1;
} finally {
  await db.close();
}
