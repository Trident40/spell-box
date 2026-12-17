import path from 'node:path';
import { startSpellBox } from './app.js';
import { createArcaneHost } from './host.js';

// dist/server.js -> resource root
const resourceDir = path.resolve(__dirname, '..');

startSpellBox(createArcaneHost(resourceDir)).then((sb) => {
  // Errors nothing caught. The monitor only watches: it changes nothing about how they are handled.
  process.on('uncaughtExceptionMonitor', (e) => { sb.errors.report(e, { context: 'uncaught exception' }); });
  // Only when something already handles rejections; adding the first listener would change what Node does with them.
  if (process.listenerCount('unhandledRejection') > 0) {
    process.on('unhandledRejection', (reason) => { sb.errors.report(reason, { context: 'unhandled promise rejection' }); });
  }
  Events.on('resourceStop', (name) => { if (name === 'sb-core') void sb.stop(); });
}).catch((e: Error) => {
  console.error(`[sb-core] failed to start: ${e.message}`);
  throw e;
});
