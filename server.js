// MD AI entry point. No dependencies: uses only Node's built-in modules.
const http = require("http");
const config = require("./src/config");
const { handle } = require("./src/router");

http.createServer((req, res) => {
  handle(req, res).catch((err) => {
    const client = err.status >= 400 && err.status < 500; // expected problems like bad JSON or oversize body
    if (!client) console.error("Unhandled error:", err.message);
    if (!res.headersSent) {
      res.writeHead(client ? err.status : 500, { "Content-Type": "application/json", "Connection": "close" });
    }
    res.end(JSON.stringify({ error: client ? err.message : "Unexpected server error." }));
  });
}).listen(config.port, () => {
  console.log(`MD AI listening on port ${config.port}`);
  config.problems().forEach((p) => console.warn("CONFIG:", p));
});
