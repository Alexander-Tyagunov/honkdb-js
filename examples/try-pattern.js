import { Client, LobsterError } from "lobsterdb";

const db = new Client("http://127.0.0.1:7600", process.env.LOBSTER_TOKEN);
try {
  const { parts, values, column } = await db.tryPattern("[A-Z]{2}", {
    values: ["DE", "De", "D"],
    collection: "customers",
    field: "country",
  });
  for (const { level, text } of parts) console.log("  ".repeat(level) + text);
  for (const { fits, stopsAt } of values) console.log(fits, stopsAt);
  console.log(`${column.fits} fit, ${column.breaks} do not`);
} catch (error) {
  if (!(error instanceof LobsterError)) throw error;
  console.error(`No answer: ${error.message}`);
  process.exitCode = 1;
} finally {
  await db.close();
}
