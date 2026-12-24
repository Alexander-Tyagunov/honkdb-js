import { Client, type Change } from "lobsterdb";

interface Product {
  name: string;
  price: string;
}

const db = new Client("http://127.0.0.1:7600", process.env.LOBSTER_TOKEN ?? "");
try {
  const result = await db.query<Product>("products | sort id | take 1 | select name, price");
  for (const { name, price } of result.records()) console.log(name.toUpperCase(), price);
  const change: Change = { op: "update", collection: "products", id: 1, record: { price: "9.00" } };
  const preview = await db.dryRun([change]);
  console.log(preview.records[0]?.after?.price);
} finally {
  await db.close();
}
