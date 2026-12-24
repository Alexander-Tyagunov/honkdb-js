import { Client } from "lobsterdb";

const change = {
  op: "create_collection",
  collection: "documents",
  fields: [
    { name: "title", type: "string" },
    { name: "scan", type: "file" },
  ],
};
const db = new Client("http://127.0.0.1:7600", process.env.LOBSTER_TOKEN);
try {
  await db.write([change], { reason: "a place for documents" });
} finally {
  await db.close();
}
