import { Client, HonkError } from "honkdb";

const db = new Client("http://127.0.0.1:7600", process.env.HONK_TOKEN);
try {
  const text = "orders | sort id | take 1 | select id, customer";
  const [{ id, customer }] = (await db.query(text)).records();
  const habit = "Pays each invoice after the first reminder.";
  await db.remember("habit", habit, {
    about: "customers",
    record: customer,
    cites: [`orders/${id}`],
  });
  // An agent that works on the order finds the note about its customer, without a word of it.
  const found = await db.recall({ about: "orders", record: id, limit: 1, steps: true });
  for (const note of found.notes) console.log(note.text, note.cites.join());
  for (const { record, by, from } of found.steps) console.log(record ?? "a note", by, from);
} catch (error) {
  if (!(error instanceof HonkError)) throw error;
  console.error(`No answer: ${error.message}`);
  process.exitCode = 1;
} finally {
  await db.close();
}
