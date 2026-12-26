import { createApp } from './app.ts';
import { ConfigError } from './config/env.ts';

function start() {
  const { app, host, port, close, stopGenie } = createApp(process.env);
  const server = app.listen(port, host);
  server.once('listening', () => {
    console.log(`Twiggy Genie listening on ${host}:${port}`);
  });
  server.once('error', () => {
    console.error('HTTP server failed. Check PORT and whether it is in use.');
    process.exitCode = 1;
  });

  let stopping = false;
  function shutdown() {
    if (stopping) return;
    stopping = true;
    stopGenie();
    // Drain active requests, but don't wait indefinitely on a stalled socket.
    const deadline = setTimeout(() => server.closeAllConnections(), 5000);
    deadline.unref();
    server.close(() => {
      clearTimeout(deadline);
      close().catch(() => {
        console.error('Server shutdown failed.');
        process.exitCode = 1;
      });
    });
  }
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

try {
  start();
} catch (error) {
  // ConfigError messages name variables, never their values.
  console.error('Cannot start server. ' + (error instanceof ConfigError ? error.message
    : 'Check application and database configuration.'));
  process.exitCode = 1;
}
