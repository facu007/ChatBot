// Vercel sends every /api/* request to this serverless function. The same
// request handler is used by server.js when running locally.
const { handleRequest } = require('../server');

module.exports = handleRequest;
