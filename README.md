# LobsterDB client for JavaScript and TypeScript

The client talks to `lobster serve`. One package is for both languages. It is an ES module, needs no other package and
runs in Node.js 22.24 or a later 22, 24.24 or a later 24, or 26.15.1 or later.

**Use it only on a server. Never put a token into code for a browser**, because each visitor can read it there. The
package has no file for a browser, and the client refuses to start in one.

**There is no release yet.** The package is not published, and the names can change until then. The server needs version
1 of the [HTTP API](https://github.com/Alexander-Tyagunov/LobsterDB/blob/main/docs/api/README.md).

## Query

Make a token with the role `read`, see
[Tokens](https://github.com/Alexander-Tyagunov/LobsterDB/blob/main/docs/server.md#tokens). The program gets it from your
store for secrets, here in the variable `LOBSTER_TOKEN`.

```js
import { Client, LobsterError, Param } from "lobsterdb";

const db = new Client("http://127.0.0.1:7600", process.env.LOBSTER_TOKEN);
try {
  const result = await db.query(
    "products | where price > $least | sort -price | take 3 | select name, price",
    { least: new Param("decimal", "5.00") },
  );
  for (const [name, price] of result.rows) console.log(name, price);
} catch (error) {
  if (!(error instanceof LobsterError)) throw error;
  console.error(`No answer: ${error.message}`);
  process.exitCode = 1;
} finally {
  await db.close();
}
```

```text
White Mug 139.49
Blue Pot 137.99
White Desk 136.99
```

## Write

All changes of one call are saved, or none. This needs a token with the role `write`. **This example changes product 1
and deletes item 1.** Try it with the demo shop.

```js
import { Client, LobsterError, UnknownOutcomeError } from "lobsterdb";

const changes = [
  { op: "insert", collection: "products", record: { name: "Lamp", price: "24.50" } },
  { op: "update", collection: "products", id: 1, record: { price: "24.50" } },
  { op: "delete", collection: "items", id: 1 },
];
const db = new Client("http://127.0.0.1:7600", process.env.LOBSTER_TOKEN);
try {
  const preview = await db.dryRun(changes);
  for (const { id, before, after } of preview.records) {
    console.log(id, JSON.stringify(before), "->", JSON.stringify(after));
  }
  const saved = await db.write(changes, { reason: "new prices" });
  console.log("the new product has the id", saved.insertedIds[0]);
} catch (error) {
  if (!(error instanceof LobsterError)) throw error;
  const isUnknown = error instanceof UnknownOutcomeError;
  const text = isUnknown ? "Saved or not: look before you send it again" : "Not saved";
  console.error(`${text}: ${error.message}`);
  process.exitCode = 1;
} finally {
  await db.close();
}
```

```text
501 null -> {"name":"Lamp","category":null,"price":"24.5"}
1 {"price":"61.49"} -> {"price":"24.5"}
1 {"order":1,"product":22,"quantity":2,"price":"22.49"} -> null
the new product has the id 501
```

The client never sends a write again. After an `UnknownOutcomeError`, the changes can be saved or not. The
[guide](docs/guide.md#when-the-answer-is-lost) shows how to find out.

## Security

- Put each value into the second argument of `query`, and never into the text of the query.
- For another computer, the address needs `https`. The client connects to `localhost` as 127.0.0.1, never ::1.
- Use plain http only on the same computer, and start the server before the client. On a computer that other people use,
  don't leave a client running while the server is stopped.
- For a client shared by several users behind a proxy, turn on a new connection for every request with
  `reuseConnections: false`. The [guide](docs/guide.md#one-connection-for-several-requests) gives the reason.
- Give the client a token with the smallest role that is sufficient.

[SECURITY.md](SECURITY.md) says how to report a problem, and what the client does not protect.

## Documents

- [Guide](docs/guide.md): values, writes, files, errors, connections and limits
- [Compatibility](COMPATIBILITY.md): which versions the tests ran with, and what is not tested
- [Changes](CHANGELOG.md)
- [HTTP API](https://github.com/Alexander-Tyagunov/LobsterDB/blob/main/docs/api/README.md) and [query
  language](https://github.com/Alexander-Tyagunov/LobsterDB/blob/main/docs/lobsterquery.md) of LobsterDB

## Check a change

This needs `openssl`, the TypeScript compiler `tsc` and the program `lobster`, which `cargo build --release -p
lobster-cli` makes in the repository of LobsterDB. The script installs nothing and downloads nothing.

```bash
sh scripts/check.sh ../LobsterDB/target/release/lobster
```
