import { createConnection, createServer } from 'node:net';

// Docker's Linux network namespace owns this abstract socket. It leaves no file
// after a crash and cannot be reached through a published TCP port.
const address = '\0sotto-worker-health';
const deadline = 3000;

export function serveWorkerHealth(check: () => Promise<boolean>, path = address) {
  let busy = false;
  const server = createServer(async (socket) => {
    socket.on('error', () => socket.destroy());
    if (busy) {
      socket.end();
      return;
    }
    // Keep one Redis check in flight even if the caller times out first.
    busy = true;
    socket.setTimeout(deadline, () => socket.destroy());
    try {
      const ready = await check();
      socket.end(ready && server.listening ? '1' : '0');
    } catch {
      socket.end('0');
    } finally {
      busy = false;
    }
  });
  return server.listen(path).unref();
}

export function probeWorker(path = address, timeout = deadline): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection(path);
    const timer = setTimeout(() => socket.destroy(), timeout);
    socket.on('error', () => socket.destroy());
    socket.once('data', (data) => {
      resolve(data.toString() === '1');
      socket.destroy();
    });
    socket.once('close', () => {
      clearTimeout(timer);
      resolve(false);
    });
  });
}
