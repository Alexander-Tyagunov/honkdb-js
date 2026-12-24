# Compatibility

The client is for version 1 of the HTTP API of LobsterDB. The tests use a server of the commit
`53f76d83ab85d01c16a49db8d714403e9bb116c5e588160e3fbdf5682c4ffc3b`, on macOS on a Mac with an Apple processor.

| Version | All tests with this code |
| --- | --- |
| Node.js 22.24.0 | pass, one waits for a newer server |
| Node.js 24.24.0 | pass, one waits for a newer server |
| Node.js 26.15.1 | pass, one waits for a newer server |

## Not tested

- Some of the conformance cases of LobsterDB in `conformance`. The client has no way to send them, such as one with a
  damaged request. The test prints how many it leaves out, and why.
- Linux and Windows.
- A server of another commit of LobsterDB. An older one does not support `Lobster-Request-Check`, and the client refuses
  its answers.
- A TypeScript compiler of another version than 5.4.
- Deno, Bun and other programs that run JavaScript. The client refuses to start in a browser.
