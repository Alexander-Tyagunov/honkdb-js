import { Client, LobsterError, Ref, UnknownOutcomeError } from "lobsterdb";

const create = {
  collection: "staff",
  fields: [
    { name: "name", type: "string" },
    { name: "boss", type: "link staff" },
  ],
};
const changes = [
  { op: "insert", collection: "staff", ref: "ada", record: { name: "Ada" } },
  { op: "insert", collection: "staff", record: { name: "Bo", boss: new Ref("ada") } },
];
const db = new Client("http://127.0.0.1:7600", process.env.LOBSTER_TOKEN);
try {
  await db.dryRunLoad(changes, { create });
  const saved = await db.load(changes, { create, reason: "the staff list" });
  console.log(saved.inserted, "records");
  const { rows } = await db.query("staff | sort id | select name, boss.name");
  for (const [name, boss] of rows) console.log(name, boss);
} catch (error) {
  if (!(error instanceof LobsterError)) throw error;
  const isOpen = error instanceof UnknownOutcomeError;
  const text = isOpen ? "Saved or not: look before you send it again" : "There was an error";
  console.error(`${text}: ${error.message}`);
  process.exitCode = 1;
} finally {
  await db.close();
}
