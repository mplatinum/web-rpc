# Vanilla example

Minimal TypeScript + webpack demo using the same RPC surface as the React example (Msgpack over HTTP and WebSocket).

Run the server (Express + ws on port 3000):

```bash
cd examples/vanilla/server
npm install
npm run start
```

Open http://localhost:3000 via your browser.

Dependencies include `@mplatinum/web-rpc`, `@msgpack/msgpack`, `express`, and `ws`.
