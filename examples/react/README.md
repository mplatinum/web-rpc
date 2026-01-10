# React example

React + Vite demo that calls the Msgpack RPC server over HTTP and WebSocket. The server exposes ping, sum, echo, set-user, and whoami routes and sends a server-ready notification on connect.

Run the server (Express + ws on port 3000, endpoint /rpc):

```bash
cd examples/react/server
npm install
npm run start
```

Run the client (Vite dev server, defaults to http://localhost:5173):

```bash
cd examples/react/client
npm install
npm run dev
```

The UI defaults to http://localhost:3000 endpoints but fields are editable. Dependencies include `@mplatinum/web-rpc`, `@mplatinum/react-web-rpc`, `@msgpack/msgpack`, `express`, and `ws`.
