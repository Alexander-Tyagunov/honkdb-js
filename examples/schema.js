import { Client, LobsterError } from "lobsterdb";

const db = new Client("http://127.0.0.1:7600", process.env.LOBSTER_TOKEN);
try {
  const { collections } = await db.schema();
  const customers = collections.find(({ name }) => name === "customers");
  console.log(customers?.access === "write" ? "can be changed" : "read only");
  for (const { name, type } of customers?.fields ?? []) console.log(`${name}: ${type}`);
} catch (error) {
  if (!(error instanceof LobsterError)) throw error;
  console.error(`No answer: ${error.message}`);
  process.exitCode = 1;
} finally {
  await db.close();
}
