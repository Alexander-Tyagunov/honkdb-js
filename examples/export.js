import { open, rename, rm } from "node:fs/promises";

import { Client, LobsterError } from "lobsterdb";

const lineOf = (row) =>
  `${row.map((value) => `"${String(value ?? "").replaceAll('"', '""')}"`).join()}\n`;

const db = new Client("http://127.0.0.1:7600", process.env.LOBSTER_TOKEN);
const file = await open("orders.csv.new", "w");
try {
  const orders = await db.export("orders | sort id | select id, status, total");
  await file.appendFile(lineOf(orders.columns));
  let count = 0;
  for await (const row of orders) {
    await file.appendFile(lineOf(row));
    count += 1;
  }
  await file.close();
  // Only a complete file gets its name.
  await rename("orders.csv.new", "orders.csv");
  console.log(count ? "rows were saved" : "there are no orders");
} catch (error) {
  await file.close();
  await rm("orders.csv.new", { force: true });
  if (!(error instanceof LobsterError)) throw error;
  console.error(`Not complete: ${error.message}`);
  process.exitCode = 1;
} finally {
  await db.close();
}
