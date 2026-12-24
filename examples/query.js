import { Client, LobsterError, Param } from "lobsterdb";

const db = new Client("http://127.0.0.1:7600", process.env.LOBSTER_TOKEN);
try {
  const result = await db.query(
    "products | where price > $least | sort -price | take 3 | select name, price",
    { least: new Param("decimal", "5.00") },
  );
  for (const [name, price] of result.rows) console.log(name, price);
} catch (error) {
  if (!(error instanceof LobsterError)) throw error;
  console.error(`No answer: ${error.message}`);
  process.exitCode = 1;
} finally {
  await db.close();
}
