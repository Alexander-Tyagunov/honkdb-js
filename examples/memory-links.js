import { Client, LobsterError, Vector } from "lobsterdb";

// Ask your model for the numbers here. These only count two words.
function meaning(text) {
  const words = text.toLowerCase().split(" ");
  const count = (wanted) => words.filter((word) => word === wanted).length;
  return new Vector("two-words", [count("bread") + 0.1, count("invoice") + 0.1]);
}

const db = new Client("http://127.0.0.1:7600", process.env.LOBSTER_TOKEN);
try {
  let rule = "The invoice comes by mail.";
  const first = await db.remember("payment", rule, { vector: meaning(rule) });
  rule = "Order bread before noon.";
  await db.remember("order", rule, { vector: meaning(rule), links: [first.id] });
  const question = "Until when can I get bread?";
  const { notes } = await db.recall({ text: question, vector: meaning(question) });
  for (const { topic, links } of notes) console.log(topic, links.includes(first.id));
} catch (error) {
  if (!(error instanceof LobsterError)) throw error;
  console.error(`No answer: ${error.message}`);
  process.exitCode = 1;
} finally {
  await db.close();
}
