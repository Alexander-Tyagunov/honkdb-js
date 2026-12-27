import { Client, HonkError, UnknownOutcomeError } from "honkdb";

const db = new Client("http://127.0.0.1:7600", process.env.HONK_TOKEN);
try {
  await db.edit("items", 2, ["quantity"], ({ quantity }) => ({ quantity: quantity + 1 }));
  console.log("item 2 has one more");
} catch (error) {
  if (!(error instanceof HonkError)) throw error;
  const isUnknown = error instanceof UnknownOutcomeError;
  const text = isUnknown ? "Saved or not: look before you do it again" : "Not saved";
  console.error(`${text}: ${error.message}`);
  process.exitCode = 1;
} finally {
  await db.close();
}
