# Compatibility

The client is for version 1 of the HTTP API of LobsterDB. The tests use a server of the commit
`ee6c5cc0e9d56a5d81ddc4c42de4628958a6f6ae848610cf1bf7281753acd209`, on macOS on a Mac with an Apple processor.

| Version | All tests with this code |
| --- | --- |
| Node.js 22.24.0 | not run yet |
| Node.js 24.24.0 | not run yet |
| Node.js 26.15.1 | not run yet |

## Not tested

- Some of the conformance cases of LobsterDB in `conformance`. The client has no way to send them, such as one with a
  damaged request. The test prints how many it leaves out, and why.
- Linux and Windows.
- A server of another commit of LobsterDB. One without `Lobster-Request-Check` does not work, because the client refuses
  its answers.
- A TypeScript compiler of another version than 5.4.
- Deno, Bun and other programs that run JavaScript. The client refuses to start in a browser.
