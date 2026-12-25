# Changelog

## Unreleased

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
- An answer can have 131 levels of lists and objects, which is the most that LobsterDB sends. Before, the client
  refused an answer with a very deep value in a `json` field.
- The client reads the code and the message of an error only when the answer has at most 256 KiB. The errors of
  LobsterDB are much shorter.
- `write` and `dryRun` take the operation `add_fields`. The results have `addedFields` and `secondLinks`, and a dry run
  tells which roles of the database could use a new field. `RolesCanUseError` is the error when a person must decide
  about them. The client refuses an empty `fill`, a `null` in it and an empty list of `fields`.
- `downloadFile` compares the bytes with the SHA-256 of the server. A difference is a `ProtocolError` with the code
  `file_hash_mismatch`. `sha256` is in the result, and in the value of a `file` field.
- `uploadFile` takes `expected`, a SHA-256 or `NO_FILE`, and then replaces only this file.
- `info` returns the version of the server and what it can do.
- The results have the members of an answer that the client does not read in `other`.
- A number of a type that the client does not know is a value, as in a `json` field. Before, it was a `ProtocolError`.
- After `write`, `edit`, `uploadFile` or `backup`, an error with a code that the client does not know is an
  `UnknownOutcomeError`, with the code in `reason`.
