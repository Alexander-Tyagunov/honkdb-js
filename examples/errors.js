import { AuthError, BusyError, Client, LobsterError } from "lobsterdb";

const query = "products | where prise > 100";
const db = new Client("http://127.0.0.1:7600", process.env.LOBSTER_TOKEN);
try {
  await db.query(query);
} catch (error) {
  if (error instanceof AuthError) {
    console.log("The token is not valid, or its role is too small");
  } else if (error instanceof BusyError) {
    console.log("The server is busy. Try it again later");
  } else if (error instanceof LobsterError) {
    console.log(error.message);
    // The text of the server is for the screen of a developer, and not for a log.
    const said = error.serverMessage();
    const place = said?.placeIn(query);
    if (place) {
      console.log(said.message, "at", query.slice(...place));
      console.log(said.hint);
    }
  } else {
    throw error;
  }
} finally {
  await db.close();
}
