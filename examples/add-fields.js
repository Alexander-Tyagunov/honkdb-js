import { Client, LobsterError, UnknownOutcomeError } from "lobsterdb";

const change = {
  op: "add_fields",
  collection: "customers",
  fields: [{ name: "language", type: "string" }],
  fill: { language: "en" },
};
function problemOf(addedFields) {
  if (!addedFields?.length) return "The server does not tell the new fields";
  // Each is a list of names, or true or false, or null when the server does not tell it.
  const roles = addedFields.flatMap((one) => [one.visibleToRoles, one.writableByRoles]);
  if (roles.includes(null)) return "The server does not tell the roles";
  return roles.flat().some(Boolean) ? "Roles of the database could use the field" : null;
}

const db = new Client("http://127.0.0.1:7600", process.env.LOBSTER_TOKEN);
try {
  const { addedFields } = await db.dryRun([change]);
  const problem = problemOf(addedFields);
  if (problem) {
    console.error(`${problem}: ask a person`);
    process.exitCode = 1;
  } else {
    for (const { field, filled } of addedFields) {
      console.log(field, "gets a value in", filled, "records");
    }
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
