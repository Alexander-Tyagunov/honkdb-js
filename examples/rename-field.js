import { Client, LobsterError, UnknownOutcomeError } from "lobsterdb";

const change = { op: "rename_field", collection: "customers", field: "language", to: "speaks" };
const db = new Client("http://127.0.0.1:7600", process.env.LOBSTER_TOKEN);
try {
  const { renamed, outside, olderVersions } = await db.dryRun([change]);
  if (!renamed?.length) {
    console.error("The server does not tell the new name: ask a person");
    process.exitCode = 1;
  } else {
    for (const { collection, field, to, rulesChanged, linksChanged } of renamed) {
      console.log(field, "becomes", to, "in", collection);
      console.log("changed rules:", rulesChanged, "and links:", linksChanged);
    }
    // Texts for a person: what keeps the old name, and which versions cannot open the file.
    for (const text of [outside, olderVersions]) if (text) console.log(text);
    if (process.argv[2] === "save") {
      await db.write([change], { reason: "a better name" });
      console.log("saved");
    } else {
      console.log("Nothing is saved yet. To save it, add the word save");
    }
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
