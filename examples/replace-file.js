import { Client, RecordChangedError } from "lobsterdb";

const db = new Client("http://127.0.0.1:7600", process.env.LOBSTER_TOKEN);
try {
  const { name, content: old, sha256 } = await db.downloadFile("documents", 1, "scan");
  if (sha256 === null) throw new Error("This server does not tell the hash of a file");
  const content = Buffer.concat([old, Buffer.from("paid\n")]);
  await db.uploadFile("documents", 1, "scan", { name, content, expected: sha256 });
  console.log("the file has", content.length, "bytes now");
} catch (error) {
  if (!(error instanceof RecordChangedError)) throw error;
  console.error("Another program changed the file: read it again");
  process.exitCode = 1;
} finally {
  await db.close();
}
