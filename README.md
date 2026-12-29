<p align="center">
  <a href="https://honkdb.com/sdk/javascript"><img src="docs/banner.webp" width="880" alt="HonkDB for JavaScript and TypeScript, with the HonkDB goose"></a>
</p>

# HonkDB for JavaScript and TypeScript

<p align="center">
  <a href="https://honkdb.com/sdk/javascript"><b>Website</b></a> ·
  <a href="docs/guide.md"><b>Guide</b></a> ·
  <a href="https://honkdb.com/docs/honkquery"><b>Query language</b></a> ·
  <a href="https://github.com/Alexander-Tyagunov/HonkDB"><b>HonkDB</b></a> ·
  <a href="CHANGELOG.md"><b>Changes</b></a> ·
  <a href="SECURITY.md"><b>Security</b></a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/honkdb"><img src="https://img.shields.io/npm/v/honkdb?label=npm&color=2f8f5b" alt="The version on npm"></a>
  <a href="#compatibility"><img src="https://img.shields.io/badge/state-before%201.0-d98a1f" alt="State: before version 1.0"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/licence-Apache%202.0-3f70f2" alt="Licence: Apache 2.0"></a>
  <a href="#compatibility"><img src="https://img.shields.io/badge/Node.js-22.24%2C%2024.24%2C%2026.15.1-9c6b43" alt="Node.js 22.24, 24.24 or 26.15.1, or a later patch"></a>
  <a href="#install"><img src="https://img.shields.io/badge/other%20packages-none-262b42" alt="other packages: none"></a>
</p>

The client connects a program in Node.js to a [HonkDB](https://honkdb.com) server. One package is for JavaScript and
TypeScript, with its types. It is an ES module and needs no other package.

**Use it only on a server. Never put a token into code for a browser**, because each visitor can read it there. The
client refuses to start in a browser.

## Install

```bash
npm install honkdb
```

The package is on [npm](https://www.npmjs.com/package/honkdb). To use the source code instead, get it beside your project
and install the folder:

```bash
git clone https://github.com/Alexander-Tyagunov/honkdb-js.git
```

```bash
npm install ./honkdb-js
```

## Start a server

The examples work with the demo shop. Make it with the program `honk` from
[honkdb.com/download](https://honkdb.com/download):

```bash
honk demo shop.honk
```

Make a token that can only read, and put it into the variable `HONK_TOKEN` of this terminal. It is not on the screen and
not in the history of the shell:

```bash
HONK_TOKEN="$(honk user add shop.honk my-app --role read)" && export HONK_TOKEN
```

Start the server in a second terminal:

```bash
honk serve shop.honk
```

## Query

```js
import { Client, HonkError, Param } from "honkdb";

const db = new Client("http://127.0.0.1:7600", process.env.HONK_TOKEN);
try {
  const result = await db.query(
    "products | where price > $least | sort -price | take 3 | select name, price",
    { least: new Param("decimal", "5.00") },
  );
  for (const [name, price] of result.rows) console.log(name, price);
} catch (error) {
  if (!(error instanceof HonkError)) throw error;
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

**Never set the variable `NODE_DEBUG` where real tokens are in use.** Node.js can then write the headers of requests,
and so a token, to the output of the program.

## Change a record

`edit` reads the fields that you name, gives them to your function and saves what it returns. When another program
changed one of these fields in the meantime, the client reads them again and runs the function again, so no change gets
lost. This needs a token with the role `write`. **This example changes item 2** of the demo shop.

```js
import { Client, HonkError, UnknownOutcomeError } from "honkdb";

const db = new Client("http://127.0.0.1:7600", process.env.HONK_TOKEN);
try {
  await db.edit("items", 2, ["quantity"], ({ quantity }) => ({ quantity: quantity + 1 }));
  console.log("item 2 has one more");
} catch (error) {
  if (!(error instanceof HonkError)) throw error;
  const isUnknown = error instanceof UnknownOutcomeError;
  const text = isUnknown ? "Saved or not: look before you do it again" : "Not saved";
  console.error(`${text}: ${error.message}`);
  process.exitCode = 1;
} finally {
  await db.close();
}
```

```text
item 2 has one more
```

**The function can run up to 5 times.** So it must not send a mail, charge money or do anything else outside the
database. The [guide](docs/guide.md#change-a-record) has the rules.

## Write

All changes of one call are saved, or none. This needs a token with the role `write`. **This example changes product 1
and deletes item 1.** Try it with the demo shop.

```js
import { Client, HonkError, UnknownOutcomeError } from "honkdb";

const changes = [
  { op: "insert", collection: "products", record: { name: "Lamp", price: "24.50" } },
  { op: "update", collection: "products", id: 1, record: { price: "24.50" } },
  { op: "delete", collection: "items", id: 1 },
];
const db = new Client("http://127.0.0.1:7600", process.env.HONK_TOKEN);
try {
  const preview = await db.dryRun(changes);
  for (const { id, before, after } of preview.records) {
    console.log(id, JSON.stringify(before), "->", JSON.stringify(after));
  }
  const saved = await db.write(changes, { reason: "new prices" });
  console.log("the new product has the id", saved.insertedIds[0]);
} catch (error) {
  if (!(error instanceof HonkError)) throw error;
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

The client sends each write one time. After an `UnknownOutcomeError`, the changes can be saved or not. The
[guide](docs/guide.md#when-the-answer-is-lost) shows how to find out, and how the client can [send a write again with a
key](docs/guide.md#send-a-write-again-with-a-key).

## What the client can do

| Task | In JavaScript | Guide |
| --- | --- | --- |
| Ask a query, with values apart from the text | `query` | [Query](docs/guide.md#query) |
| Change a record without a lost change | `edit` | [Change a record](docs/guide.md#change-a-record) |
| Insert, update and delete in one transaction, or try it first | `write`, `dryRun` | [Write](docs/guide.md#write) |
| Get all rows of a large query | `export` | [Export](docs/guide.md#read-all-rows) |
| Load many records in one transaction | `load`, `dryRunLoad` | [Load](docs/guide.md#load-many-records) |
| Save and read files | `uploadFile`, `downloadFile` | [Files](docs/guide.md#files) |
| Add fields to a collection | `add_fields` | [New fields](docs/guide.md#add-fields-to-a-collection) |
| Rename a field or a collection | `rename_field`, `rename_collection` | [New names](docs/guide.md#rename-a-field-or-a-collection) |
| Look at the collections and fields | `schema`, `describe` | [Schema](docs/guide.md#look-at-the-schema) |
| Try a regular expression on your data | `tryPattern` | [Patterns](docs/guide.md#try-a-pattern) |
| Keep notes for agents and people | `remember`, `recall`, `forget` | [Memory](docs/guide.md#memory-for-agents) |
| Read and publish the content of a website | `content`, `write` | [Website content](docs/guide.md#content-of-a-website) |

The server marks some of these parts as drafts, so their form can still change: new fields, renames, loads, exports,
patterns, memory and website content. [COMPATIBILITY.md](COMPATIBILITY.md) says what an older server does with them.

## Keep the token and the data safe

- Put each value into the second argument of `query`, and never into the text of the query.
- For another computer, the address needs `https`. The client always checks the certificate, and no option turns this
  off.
- Use plain http only on the same computer, and start the server before the client. On a computer that other people use,
  don't leave a client running while the server is stopped.
- Give the client a token with the smallest role that is sufficient, and never write the token into code.
- A connection that you saved in the app of HonkDB or with `honk connection` is only for the programs of HonkDB. Make a
  token of its own for your program, so that you can remove one without the other.
- After a lost answer to a write, the change can be saved or not. Catch `UnknownOutcomeError`, and
  look at the data before you send it again.

[SECURITY.md](SECURITY.md) says how to report a problem.

## Compatibility

The client runs in Node.js 22.24 or a later 22, 24.24 or a later 24, or 26.15.1 or later.
[COMPATIBILITY.md](COMPATIBILITY.md) has the versions in the tests, and what is not tested.

The client needs HonkDB 0.2.0 or later. It checks the header `Honk-Request-Check` of each answer, and refuses a server
that does not send it back. The names in the client can change before its version 1.0.

## Documents

- [Guide](docs/guide.md): each call with its rules, limits and errors. A test compares its examples with programs that
  the tests build.
- [honkdb.com/sdk/javascript](https://honkdb.com/sdk/javascript): the short page, with the command to install a release.
- [The server](https://honkdb.com/docs/server) and [People and apps](https://honkdb.com/docs/users): tokens, roles and TLS.
- [HonkQuery](https://honkdb.com/docs/honkquery): the query language.
- [HTTP API](https://honkdb.com/docs/api): what the client sends.
- The other SDKs: [Python](https://github.com/Alexander-Tyagunov/honkdb-python), [Go](https://github.com/Alexander-Tyagunov/honkdb-go), [Java](https://github.com/Alexander-Tyagunov/honkdb-java), [Rust](https://github.com/Alexander-Tyagunov/honkdb-rust).

## Tests

This needs `openssl`, the TypeScript compiler `tsc` and the program `honk`, which `cargo build --release -p
honk-cli` makes in the repository of HonkDB. The script installs nothing and downloads nothing.

```bash
sh scripts/check.sh ../HonkDB/target/release/honk
```

## Licence

[Apache 2.0](LICENSE)
