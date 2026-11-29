import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {Service} from '../src/service.mjs';
import {createApp} from '../src/server.mjs';
import {loadDirectoryExchange, loadWorkshopsExchange} from '../src/exchange.mjs';
import {readSource} from '../support/sources.mjs';

const STAFF = {
  sync: ['gateway:scim'],
  librarians: ['venue:bao'],
  street: ['street:chen'],
  orgAdmins: {orchid: ['admin'], pines: ['admin']},
};

const boot = async () => {
  const service = new Service({staff: STAFF, secret: 'test-secret'});
  loadDirectoryExchange(service, await readSource('directory'));
  loadWorkshopsExchange(service, await readSource('workshops'));
  const server = createServer(createApp(service));
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return {server, base: `http://127.0.0.1:${server.address().port}`};
};

const api = async (base, method, path, {token, body} = {}) => {
  const res = await fetch(base + path, {
    method,
    headers: {
      ...(body ? {'content-type': 'application/json'} : {}),
      ...(token ? {authorization: `Bearer ${token}`} : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return {status: res.status, body: await res.json()};
};

const loginAs = async (base, org, user) =>
  (await api(base, 'POST', '/v1/login', {body: {org, user}})).body.token;

test('HTTP：登录、范围、操作与角色约束', async () => {
  const {server, base} = await boot();
  try {
    // 未登录
    assert.equal((await api(base, 'GET', '/v1/me/scope?session=science-11')).status, 401);

    // 讲师登录并查看当前身份范围
    const mei = await loginAs(base, 'orchid', 'mei');
    const scope = await api(base, 'GET', '/v1/me/scope?session=science-11', {token: mei});
    assert.equal(scope.status, 200);
    assert.deepEqual(scope.body.canStart, ['lamp']);
    assert.deepEqual(scope.body.canReport, []);

    // 委任不含 magnet：解锁被拒并说明原因
    const prep = await api(base, 'POST', '/v1/sessions/science-11/experiments/magnet/prepare', {token: mei});
    assert.equal(prep.status, 409);
    assert.equal(prep.body.error, 'denied');
    assert.match(prep.body.message, /委任范围不含/);

    // 解锁 lamp 材料并开始带班
    assert.equal((await api(base, 'POST', '/v1/sessions/science-11/experiments/lamp/prepare', {token: mei})).status, 200);
    const started = await api(base, 'POST', '/v1/sessions/science-11/experiments/lamp/start', {token: mei});
    assert.equal(started.body.status, 'started');

    // 讲师不能改派委任，馆员不能发街道认可
    const lib = await loginAs(base, 'venue', 'bao');
    const street = await loginAs(base, 'street', 'chen');
    assert.equal((await api(base, 'POST', '/v1/sessions/science-11/appointments', {token: mei, body: {org: 'orchid', user: 'mei', experiments: ['lamp'], seq: 50}})).status, 403);
    assert.equal((await api(base, 'POST', '/v1/sessions/science-11/recognitions', {token: lib, body: {org: 'orchid', root: 'root', experiments: ['mirror']}})).status, 403);

    // 街道补认可、馆员改派（seq 更大取代旧委任）
    assert.equal((await api(base, 'POST', '/v1/sessions/science-11/recognitions', {token: street, body: {org: 'orchid', root: 'root', experiments: ['mirror']}})).status, 200);
    assert.equal((await api(base, 'POST', '/v1/sessions/science-11/appointments', {token: lib, body: {org: 'orchid', user: 'mei', experiments: ['lamp', 'magnet', 'mirror'], seq: 50}})).status, 200);

    // 同一次有效委任覆盖整套实验 → 发布全场次方案
    const rel = await api(base, 'POST', '/v1/sessions/science-11/release', {token: mei});
    assert.equal(rel.status, 200);
    assert.equal(rel.body.status, 'released');

    // pines:mei 以原身份报告已开始的 mirror 停在什么环节
    const pm = await loginAs(base, 'pines', 'mei');
    const rep = await api(base, 'POST', '/v1/sessions/science-11/experiments/mirror/report', {token: pm, body: {stage: '停在透镜校准', ref: 'lesson-2-r2'}});
    assert.equal(rep.status, 200);

    // 回查：馆员看全量，讲师只看自己；任何视图都不含小组名单
    const exLib = await api(base, 'GET', '/v1/sessions/science-11/explain', {token: lib});
    assert.equal(exLib.body.appointments.length, 2);
    assert.equal(exLib.body.holders.mirror.org, 'pines');
    const exMei = await api(base, 'GET', '/v1/sessions/science-11/explain', {token: mei});
    assert.equal(exMei.body.appointments.length, 1);
    for (const view of [exLib.body, exMei.body]) {
      const json = JSON.stringify(view);
      assert.ok(!json.includes('User:') && !json.includes('Group:'));
    }

    // 同步网关推送目录更新，组织管理员查看本组织进度
    const gw = await loginAs(base, 'gateway', 'scim');
    const ing = await api(base, 'POST', '/v1/directory/updates', {token: gw, body: {updates: [{org: 'pines', seq: 91, revision: 'pines-3', part: 1, total: 1, group: 'root', op: 'add', member: 'Group:team'}]}});
    assert.equal(ing.status, 200);
    assert.equal(ing.body.results[0].status, 'applied');
    const admin = await loginAs(base, 'pines', 'admin');
    const st = await api(base, 'GET', '/v1/directory/status?org=pines', {token: admin});
    assert.deepEqual(st.body.appliedSeqs, [90, 91]);
    assert.equal((await api(base, 'GET', '/v1/directory/status?org=orchid', {token: admin})).status, 403);
  } finally {
    server.close();
  }
});
