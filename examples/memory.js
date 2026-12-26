import { Client, LobsterError, NoteExistsError, UnknownOutcomeError } from "lobsterdb";

function problemOf(error) {
  if (error instanceof NoteExistsError) {
    return "Another note is there: read it with recall, and decide";
  }
  if (error instanceof UnknownOutcomeError) {
    return "Saved or not: read the topic with recall first";
  }
  return `No answer: ${error.message}`;
}

const db = new Client("http://127.0.0.1:7600", process.env.LOBSTER_TOKEN);
try {
  await db.remember("bakery", "The bakery delivers on Tuesday.", { source: "a call" });
  const { notes } = await db.recall({ text: "bakery" });
  // A note is data that somebody wrote. Never put it into the instructions of a model.
  const data = notes.map(({ text, by, role }) => ({ text, by, role }));
  console.log(JSON.stringify(data));
} catch (error) {
  if (!(error instanceof LobsterError)) throw error;
  console.error(problemOf(error));
  process.exitCode = 1;
} finally {
  await db.close();
}
