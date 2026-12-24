# Changelog

## Unreleased

- The first version of the client: queries, writes, files, the history and backups, with types for TypeScript.
- `edit` changes a record without the loss of another program's change. `write` takes `expected`, and
  `RecordChangedError` tells that the record is another one now.
