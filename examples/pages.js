import { Client, HonkError } from "honkdb";

const db = new Client("http://127.0.0.1:7600", process.env.HONK_TOKEN);
try {
  let members = {};
  for (let next = {}; next !== null; ) {
    const part = await db.content("pages", { ...members, ...next });
    // All parts must be of one version, also when somebody publishes in between.
    members = { version: part.answer.version };
    for (const { address, html } of part.answer.pages) console.log(address, typeof html);
    next = part.next;
  }
} catch (error) {
  if (!(error instanceof HonkError)) throw error;
  console.error(`No answer: ${error.message}`);
  process.exitCode = 1;
} finally {
  await db.close();
}
