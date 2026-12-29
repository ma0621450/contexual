import net from 'node:net';

const host = process.env.API_WAIT_HOST ?? '127.0.0.1';
const port = Number(process.env.API_WAIT_PORT ?? 3001);
const timeoutMs = Number(process.env.API_WAIT_TIMEOUT_MS ?? 60_000);
const started = Date.now();

function canConnect() {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const finish = (ok) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(500, () => finish(false));
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

while (Date.now() - started < timeoutMs) {
  if (await canConnect()) {
    process.exit(0);
  }
  await new Promise((resolve) => setTimeout(resolve, 250));
}

console.error(
  `API did not accept connections on ${host}:${port} within ${timeoutMs}ms.`,
);
process.exit(1);
