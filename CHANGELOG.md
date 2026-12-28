# Changelog

## 0.1.1

- The README has the command `npm install honkdb`. The code is the same as in 0.1.0.

## 0.1.0

- The first version of the client: queries, writes, files, the history and backups, with types for TypeScript.
- `edit` changes a record without the loss of another program's change. `write` takes `expected`, and
  `RecordChangedError` tells that the record is another one now.
- `write` and `dryRun` refuse a change whose `expected` is empty or not an object, and send nothing.
- `writeKeys` is a new option, and it is off without a value. The client then sends a write again after a lost answer,
  with the same key, and the server saves it one time. `replayed` in the result tells that the answer came again.
- Before each request, the client looks at two clocks of its computer. When one of them says that the time of the call
  is over, for example after the computer slept, it sends nothing and gives a `RequestTimeout`.
- An error from the program's own signal object no longer replaces the result of a write or stops a call from ending.
- An answer with too many values, lists and objects, or bytes for the client has the code `answer_too_large`, and the
  text names the limit and what helps. Before, the code was `too_many_values` or `invalid_answer`. After a write, it is
  the `reason` of the `UnknownOutcomeError`.
- An answer can have 131 levels of lists and objects, which is the most that HonkDB sends. Before, the client
  refused an answer with a very deep value in a `json` field.
- The client reads the code and the message of an error only when the answer has at most 256 KiB. The errors of
  HonkDB are much shorter.
- `write` and `dryRun` take the operation `add_fields`. The results have `addedFields` and `secondLinks`, and a dry run
  tells which roles of the database could use a new field. `RolesCanUseError` is the error when a person must decide
  about them. The client refuses an empty `fill`, a `null` in it and an empty list of `fields`.
- `downloadFile` compares the bytes with the SHA-256 of the server. A difference is a `ProtocolError` with the code
  `file_hash_mismatch`. `sha256` is in the result, and in the value of a `file` field.
- `uploadFile` takes `expected`, a SHA-256 or `NO_FILE`, and then replaces only this file.
- `info` returns the version of the server and what it can do.
- `write` and `dryRun` take the operations `rename_field` and `rename_collection`. The results have `renamed`, and a dry
  run has the texts `outside`, `olderVersions` and `reuseRisk` for a person, and `rolesChanged`. The client refuses a
  `reuse_names` without a name.
- `schemaKept` tells that an undo left the schema as it is. `note` has the next steps after `purge` or `remove_history`.
- `SavedAnswerUnavailableError` is a new error. The write is saved, but the server cannot show its answer. It comes only
  with `writeKeys`.
- The results have the members of an answer that the client does not read in `other`.
- A number of a type that the client does not know is a value, as in a `json` field. Before, it was a `ProtocolError`.
- After `write`, `edit`, `uploadFile`, `backup`, `load`, `remember` or `forget`, an error with a code that the client
  does not know is an `UnknownOutcomeError`, with the code in `reason`.
- `remember`, `recall` and `forget` are for the memory for agents, which is a draft in HonkDB. A note can have
  `links` to other notes and a `Vector`. `write` and `dryRun` take the operations `remember`, `forget` and
  `create_memory`, and their results have `notes`. `NoteExistsError` tells that another note has the same topic. `info`
  tells in `memory` if the server can have one.
- `tryPattern` explains a pattern, and tries it on texts and on the values of a field. It is a draft in HonkDB.
- `export` gives all rows of a query one after the other, without a limit for their number. The loop has a normal end
  only when all rows came.
- `load` and `dryRunLoad` save many changes in one transaction, or check them. `create` makes a new collection in it,
  and `Ref` is a link to a record of the same load. `info` tells `requestBytes` and `loadBytes`.
- `schema` returns the collections, fields and rules that the token can see.
- After `dryRun`, an answer that is not the one of a dry run is an `UnknownOutcomeError`, and not a `ProtocolError`.
  Such a server can have saved the changes.
- The client knows the codes `already_used`, `role_in_use` and `wrong_signature` of HonkDB. A write with one of them
  saved nothing.
- `content` reads the content of a website, which is a draft in HonkDB. `write` and `dryRun` take its operations, and
  their results have `content`. Before, the client refused the `expected` of `publish`, `go_back` and `set_type`.
- The client knows the operations `set_settings` and `delete_settings` for the content of a website, and the codes
  `no_content` and `content_exists`. Before, it refused the `expected` of `delete_type`.
- A note can be about one record, with `about` and `record`, and name its proof in `cites`. `recall` takes `record`,
  `ids` and `steps`, and `steps` in the result tells how it came to each note.
- A number that is too large, such as `1e999`, is an error in the content of a website and in the `score` of a step.
  A `recall` can have 10,000 steps.
