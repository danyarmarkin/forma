import { spawn } from 'node:child_process';
import { once } from 'node:events';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));

export async function startServer(temp) {
  const child = spawn(process.execPath, ['server/index.mjs'], {
    cwd: root,
    env: { ...process.env, PORT: '0', TYPST_STUDIO_STATE_DIR: path.join(temp, 'state') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const closed = once(child, 'close');
  let output = '';
  try {
    const base = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Сервер не запустился. ' + output)), 15000);
      for (const stream of [child.stderr, child.stdout]) {
        stream.setEncoding('utf8');
        stream.on('data', (chunk) => {
          output += chunk;
          const address = output.match(/http:\/\/(?:127\.0\.0\.1|localhost):\d+/);
          if (address) {
            clearTimeout(timer);
            resolve(address[0]);
          }
        });
      }
      closed.then(() => {
        clearTimeout(timer);
        reject(new Error('Сервер завершился. ' + output));
      }, reject);
    });
    return {
      base,
      async stop() {
        child.kill();
        await closed;
      },
    };
  } catch (error) {
    child.kill();
    await closed;
    throw error;
  }
}
