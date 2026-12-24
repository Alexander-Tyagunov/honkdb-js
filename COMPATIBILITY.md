# Compatibility

The client is for version 1 of the HTTP API of LobsterDB. The tests use a server of the commit
`74d095e0aa5919ca8b28f1647ce701feb037b0a99406daeccd40a968667dfac8`, on macOS on a Mac with an Apple processor.

| Version | All tests with this code |
| --- | --- |
| Node.js 22.24.0 | not run yet |
| Node.js 24.24.0 | not run yet |
| Node.js 26.15.1 | not run yet |

## Not tested

- The conformance cases of LobsterDB. The folder `conformance` does not have them yet.
- Linux and Windows.
- A server of another commit of LobsterDB.
- A TypeScript compiler of another version than 5.4.
- Deno, Bun and other programs that run JavaScript. The client refuses to start in a browser.
