import { Client, UnknownOutcomeError } from "lobsterdb";

const changes = [{ op: "insert", collection: "products", record: { name: "Lamp" } }];
const options = { writeKeys: true };
const db = new Client("http://127.0.0.1:7600", process.env.LOBSTER_TOKEN, options);
try {
  const saved = await db.write(changes);
  console.log(saved.replayed ? "saved, and the answer came again" : "saved");
} catch (error) {
  if (!(error instanceof UnknownOutcomeError)) throw error;
  console.log("Saved or not: look before you send it again");
} finally {
  await db.close();
}
