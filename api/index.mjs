// Vercel entry point: runs the Express API as one serverless function (same origin as the static client, so cookies and client IPs work).
// Not available in this mode: Socket.IO live updates, the MQTT bridge and BullMQ workers (jobs run inline). The analytics/CV service is a separate Python
// service; without AI_SERVICE_URL the API reports it as not configured. Startup lives in server/src/serverless.ts.
let app;
let starting;

async function start() {
  // Dynamic import so a bad environment (e.g. missing JWT_ACCESS_SECRET) is returned as a readable 503 instead of crashing the function.
  const { createServerlessApp } = await import('../server/dist/serverless.js');
  app = await createServerlessApp();
}

export default async function handler(req, res) {
  try {
    starting ??= start().catch((err) => { starting = undefined; throw err; });
    await starting;
  } catch (err) {
    res.statusCode = 503;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ error: { code: 'not_configured', message: String(err?.message ?? err).slice(0, 600) } }));
    return;
  }
  return app(req, res);
}
