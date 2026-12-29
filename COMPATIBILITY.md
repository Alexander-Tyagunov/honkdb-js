# Compatibility

The client is for version 1 of the HTTP API of HonkDB. All tests ran with HonkDB 0.4.1, commit
`e3293df071407a8ef33d81de34f1b87ef18ac74fa86b739382afa2fae6274286`, on Linux on x86-64. The shared cases come from the
commit `4332b492988cf1ffb2a193590e5095aea196536ab8b3c69ce7508ddfd84cd887`. An earlier version also passed on macOS, on a
Mac with an Apple processor.

| Version | All tests with this code |
| --- | --- |
| Node.js 22.24.0 | passed |
| Node.js 24.24.0 | passed |
| Node.js 26.15.1 | passed |

## Not tested

- Some of the conformance cases of HonkDB in `conformance`. The client has no way to send them, such as one with a
  damaged request. The test prints how many it leaves out, and why.
- Windows.
- A server of another commit of HonkDB. One without `Honk-Request-Check` does not work, because the client refuses
  its answers.
- A TypeScript compiler of another version than 5.4.
- Deno, Bun and other programs that run JavaScript. The client refuses to start in a browser.
