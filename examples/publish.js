import { Client, HonkError, UnknownOutcomeError } from "honkdb";

const db = new Client("http://127.0.0.1:7600", process.env.HONK_TOKEN);
try {
  const { live } = (await db.content("versions")).answer;
  const { document } = (await db.content("outline", { path: "index" })).answer;
  const change = { op: "publish", documents: [document], expected: live };
  const [tried] = (await db.dryRun([change])).content;
  for (const { path, change } of tried.changes) console.log(path, change);
  // Show the changes to a person here. The hash stops the publish when a draft changed since then.
  const [done] = (await db.write([{ ...change, sha256: tried.sha256 }])).content;
  console.log(`version ${done.version}`);
} catch (error) {
  if (!(error instanceof HonkError)) throw error;
  const isUnclear = error instanceof UnknownOutcomeError;
  console.error(isUnclear ? "Published or not: ask for the versions first" : error.message);
  process.exitCode = 1;
} finally {
  await db.close();
}
