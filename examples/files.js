import { Client, ConfigError } from "lobsterdb";

const db = new Client("http://127.0.0.1:7600", process.env.LOBSTER_TOKEN);
try {
  const record = { title: "Bill of March" };
  const saved = await db.write([{ op: "insert", collection: "documents", record }]);
  const [id] = saved.insertedIds;
  if (id === null) throw new Error("It is saved, but the server gives no id");
  const content = new TextEncoder().encode("24.50 EUR\n");
  await db.uploadFile("documents", id, "scan", { name: "march.txt", content });
  const file = await db.downloadFile("documents", id, "scan", { to: "bill.txt" });
  console.log(file.size, "bytes are in bill.txt");
} catch (error) {
  if (!(error instanceof ConfigError)) throw error;
  console.error(`Nothing was written: ${error.message}`);
  process.exitCode = 1;
} finally {
  await db.close();
}
