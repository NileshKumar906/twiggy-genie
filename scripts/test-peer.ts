import { once } from 'node:events';
import { createApp } from '../src/app.ts';
import { testUrl } from '../tests/test-url.ts';

const url = new URL(testUrl());
const db = process.argv[2];
if (!process.send || !db || !/^commerce_[a-f0-9]{32}$/.test(db)) throw Error('Expected isolated fixture');
url.pathname = '/' + db;
const service = createApp({ NODE_ENV: 'test', DATABASE_URL: url.href });
const server = service.app.listen(0, '127.0.0.1');
await once(server, 'listening');
const address = server.address();
if (!address || typeof address === 'string') throw Error('No TCP port');
process.send(address.port);
process.once('disconnect', () => server.close(() => void service.close()));
