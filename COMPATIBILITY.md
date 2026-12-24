# Compatibility

The client is for version 1 of the HTTP API of LobsterDB. The tests use a server of the commit
`7401795bf5b465b7a9fb5c663ffd70be5badb66570f80701c702d9911e048af9`, on macOS on a Mac with an Apple processor.

| Version | All tests with this code |
| --- | --- |
| Node.js 22.24.0 | not run yet |
| Node.js 24.24.0 | not run yet |
| Node.js 26.15.1 | not run yet |

## Not tested

- Some of the conformance cases of LobsterDB in `conformance`. The client has no way to send them, such as one with a
  damaged request. The test prints how many it leaves out, and why.
- Linux and Windows.
- A server of another commit of LobsterDB. An older one does not support `Lobster-Request-Check`, and the client refuses
  its answers.
- A TypeScript compiler of another version than 5.4.
- Deno, Bun and other programs that run JavaScript. The client refuses to start in a browser.
