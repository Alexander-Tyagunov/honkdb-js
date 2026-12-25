# Compatibility

The client is for version 1 of the HTTP API of LobsterDB. The tests use a server of the commit
`aaf901aabf015ad8914a84c245e9c054a3597d2352df72631345b62edba7997c`, on macOS on a Mac with an Apple processor.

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
  its answers. One without `add_fields` refuses this operation and an upload with `expected`, saves nothing then, and
  tells no hash of a file.
- A TypeScript compiler of another version than 5.4.
- Deno, Bun and other programs that run JavaScript. The client refuses to start in a browser.
