// HTTP 服务：node:http 实现，无第三方依赖。
// 运行：node src/server.mjs [--seed]   （--seed 加载 data/ 下的交换资料；PORT 指定端口，默认 8080）
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {Service} from './service.mjs';
import {ServiceError} from './errors.mjs';
import {loadDirectoryExchange, loadWorkshopsExchange} from './exchange.mjs';

const MAX_BODY = 1024 * 1024;

const DEFAULT_STAFF = {
  sync: ['gateway:scim'],
  librarians: ['venue:bao'],
  street: ['street:chen'],
  orgAdmins: {orchid: ['admin'], pines: ['admin']},
};

function send(res, status, body) {
  res.writeHead(status, {'content-type': 'application/json; charset=utf-8'});
  res.end(JSON.stringify(body) + '\n');
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > MAX_BODY) throw new ServiceError('too-large', '请求体过大', 413);
    chunks.push(c);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new ServiceError('invalid', '请求体不是合法 JSON', 400);
  }
}

export function createApp(service) {
  const routes = [];
  const route = (method, pattern, handler, auth = true) => {
    const keys = [];
    const rx = new RegExp('^' + pattern.replace(/:[^/]+/g, m => (keys.push(m.slice(1)), '([^/]+)')) + '$');
    routes.push({method, rx, keys, handler, auth});
  };

  route('POST', '/v1/login', ({body}) => ({status: 200, body: service.login(body)}), false);
  route('GET', '/v1/health', () => ({status: 200, body: {ok: true}}), false);

  route('POST', '/v1/directory/updates', ({principal, body}) => ({status: 200, body: service.ingestDirectory(principal, body)}));
  route('GET', '/v1/directory/status', ({principal, query}) => ({status: 200, body: service.directoryStatus(principal, query.get('org'))}));

  route('POST', '/v1/sessions', ({principal, body}) => ({status: 200, body: service.createSession(principal, body)}));
  route('GET', '/v1/sessions', ({principal}) => ({status: 200, body: service.listSessions(principal)}));
  route('POST', '/v1/sessions/:sid/recognitions', ({principal, params, body}) => ({status: 200, body: service.addRecognition(principal, params.sid, body)}));
  route('POST', '/v1/sessions/:sid/appointments', ({principal, params, body}) => ({status: 200, body: service.appoint(principal, params.sid, body)}));
  route('GET', '/v1/sessions/:sid/explain', ({principal, params}) => ({status: 200, body: service.explain(principal, params.sid)}));
  route('POST', '/v1/sessions/:sid/release', ({principal, params}) => {
    const arrangement = service.release(principal, params.sid);
    return {status: arrangement.status === 'released' ? 200 : 409, body: arrangement};
  });
  route('POST', '/v1/sessions/:sid/experiments/:exp/prepare', ({principal, params}) => ({status: 200, body: service.prepare(principal, params.sid, params.exp)}));
  route('POST', '/v1/sessions/:sid/experiments/:exp/start', ({principal, params}) => ({status: 200, body: service.start(principal, params.sid, params.exp)}));
  route('POST', '/v1/sessions/:sid/experiments/:exp/report', ({principal, params, body}) => ({status: 200, body: service.report(principal, params.sid, params.exp, body)}));

  route('GET', '/v1/me/scope', ({principal, query}) => ({status: 200, body: service.scope(principal, query.get('session'))}));

  return async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      for (const r of routes) {
        if (r.method !== req.method) continue;
        const m = r.rx.exec(url.pathname);
        if (!m) continue;
        const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
        let principal = null;
        if (r.auth) {
          const h = /^Bearer\s+(.+)$/.exec(req.headers.authorization ?? '');
          if (!h) throw new ServiceError('unauthorized', '缺少登录凭证', 401);
          principal = service.authenticate(h[1]);
        }
        const body = req.method === 'POST' || req.method === 'PUT' ? await readBody(req) : {};
        const out = await r.handler({principal, params, query: url.searchParams, body});
        send(res, out.status, out.body);
        return;
      }
      send(res, 404, {error: 'not-found', message: '未知接口'});
    } catch (err) {
      if (err instanceof ServiceError) {
        send(res, err.status, {error: err.code, message: err.message});
      } else {
        console.error(err);
        send(res, 500, {error: 'internal', message: '服务内部错误'});
      }
    }
  };
}

export async function main(argv = process.argv.slice(2)) {
  const port = Number(process.env.PORT ?? 8080);
  let staff = DEFAULT_STAFF;
  try {
    staff = JSON.parse(await readFile(new URL('../config/staff.json', import.meta.url), 'utf8'));
  } catch { /* 没有配置文件时使用内置默认角色 */ }
  const service = new Service({staff, secret: process.env.SESSION_SECRET ?? 'dev-secret'});
  if (argv.includes('--seed')) {
    const directory = JSON.parse(await readFile(new URL('../data/directory.json', import.meta.url), 'utf8'));
    const workshops = JSON.parse(await readFile(new URL('../data/workshops.json', import.meta.url), 'utf8'));
    loadDirectoryExchange(service, directory);
    loadWorkshopsExchange(service, workshops);
  }
  const server = createServer(createApp(service));
  await new Promise(resolve => server.listen(port, resolve));
  console.log(`workshop-directory 服务已启动，端口 ${server.address().port}`);
  return server;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main();
}
