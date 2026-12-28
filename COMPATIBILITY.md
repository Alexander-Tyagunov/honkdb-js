# Compatibility

The client is for version 1 of the HTTP API of HonkDB. The shared cases come from the commit
`0b3d48dad8311a0af79af78004641af5276a948796ba4181f2dfb8cfe4fa3041`. The tests ran with a server of it on
Linux, without those that need IPv6. The last complete run was before the rename to HonkDB, on macOS on a Mac with an
Apple processor, with a server of the commit `ee6c5cc0e9d56a5d81ddc4c42de4628958a6f6ae848610cf1bf7281753acd209`.

| Version | All tests with this code |
| --- | --- |
| Node.js 22.24.0 | not run yet |
| Node.js 24.24.0 | not run yet |
| Node.js 26.15.1 | not run yet |

## Not in this client yet

- The content of a website: the address `/v1/content`. A write can have the operations for it.
- In a recall: `record`, `ids` and `steps`. In a note of an answer: `record` and `cites`.

## Not tested

- Some of the conformance cases of HonkDB in `conformance`. The client has no way to send them, such as one with a
  damaged request. The test prints how many it leaves out, and why.
- Windows.
- A server of another commit of HonkDB. One without `Honk-Request-Check` does not work, because the client refuses
  its answers.
- A TypeScript compiler of another version than 5.4.
- Deno, Bun and other programs that run JavaScript. The client refuses to start in a browser.
