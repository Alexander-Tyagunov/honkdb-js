import { Client, LobsterError, UnknownOutcomeError } from "lobsterdb";

const change = {
  op: "add_fields",
  collection: "customers",
  fields: [{ name: "language", type: "string" }],
  fill: { language: "en" },
};
const db = new Client("http://127.0.0.1:7600", process.env.LOBSTER_TOKEN);
try {
  const { addedFields } = await db.dryRun([change]);
  if (addedFields === null) throw new Error("The server does not tell the new fields");
  const [added] = addedFields;
  console.log(added.field, "gets a value in", added.filled, "records");
  const seen = [added.visibleToRoles, added.writableByRoles].flat();
  if (seen.some(Boolean)) {
    console.log("Roles of the database could use the field: ask a person");
  } else {
    await db.write([change], { reason: "the language of a customer" });
    console.log("saved");
  }
} catch (error) {
  if (!(error instanceof LobsterError)) throw error;
  const isOpen = error instanceof UnknownOutcomeError;
  const open = "Saved or not: look before you send it again";
  console.error(isOpen ? open : `Not saved: ${error.message}`);
  process.exitCode = 1;
} finally {
  await db.close();
}
