import { createApp } from './api/app.js';

const port = Number(process.env.PORT ?? 8080);
const app = createApp();

const server = app.listen(port, () => {
  console.log(`twiggy-genie listening on :${port}`);
});

function shutdown(signal: string): void {
  console.log(`received ${signal}, shutting down`);
  server.close(() => process.exit(0));
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
