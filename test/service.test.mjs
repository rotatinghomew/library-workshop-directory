import test from 'node:test';
import assert from 'node:assert/strict';
import {Service} from '../src/service.mjs';
import {loadDirectoryExchange, loadWorkshopsExchange} from '../src/exchange.mjs';
import {readSource} from '../support/sources.mjs';

const STAFF = {
  sync: ['gateway:scim'],
  librarians: ['venue:bao'],
  street: ['street:chen'],
  orgAdmins: {orchid: ['admin'], pines: ['admin']},
};

const makeService = () => new Service({staff: STAFF, secret: 'test-secret', now: () => '2026-11-29T09:00:00.000Z'});

const seeded = async () => {
  const svc = makeService();
  loadDirectoryExchange(svc, await readSource('directory'));
  loadWorkshopsExchange(svc, await readSource('workshops'));
  return svc;
};

const login = (svc, org, user) => svc.login({org, user}).principal;

test('目录拆分乱序到达：撤权立即生效，补齐后按 seq 归并恢复', () => {
  const svc = makeService();
  svc.directory.loadInitial('willow', {users: ['ivy'], groups: {root: ['Group:old'], old: ['User:ivy']}});
  svc.workshops.createSession('s1', ['lamp']);
  svc.workshops.addRecognition('s1', {org: 'willow', root: 'root', experiments: ['lamp']});
  svc.workshops.appoint('s1', {org: 'willow', user: 'ivy', experiments: ['lamp'], seq: 1});
  assert.equal(svc.workshops.coverage('s1', 'willow', 'ivy').lamp.ok, true);

  // 拆分第一步：删除旧小组引用（归并波次 1/3，整批未到齐）
  svc.directory.applyUpdate({org: 'willow', seq: 1, revision: 'w-1', part: 1, total: 3, group: 'root', op: 'remove', member: 'Group:old'});
  assert.equal(svc.workshops.coverage('s1', 'willow', 'ivy').lamp.reason, 'not-a-member'); // 撤权不等整批

  // 中间夹着另一个部门的移除通知，互不影响
  svc.directory.loadInitial('oaks', {users: ['oak'], groups: {root: ['Group:t'], t: ['User:oak']}});
  svc.directory.applyUpdate({org: 'oaks', seq: 5, revision: 'o-1', part: 1, total: 1, group: 'root', op: 'remove', member: 'Group:t'});

  // 人员加入新组（3/3）先于新组挂到根下（2/3）到达
  svc.directory.applyUpdate({org: 'willow', seq: 3, revision: 'w-1', part: 3, total: 3, group: 'new', op: 'add', member: 'User:ivy'});
  assert.equal(svc.workshops.coverage('s1', 'willow', 'ivy').lamp.reason, 'not-a-member'); // 新组尚未挂到根下
  svc.directory.applyUpdate({org: 'willow', seq: 2, revision: 'w-1', part: 2, total: 3, group: 'root', op: 'add', member: 'Group:new'});
  assert.equal(svc.workshops.coverage('s1', 'willow', 'ivy').lamp.ok, true); // 乱序按 seq 归并后恢复

  const st = svc.directory.status('willow');
  assert.deepEqual(st.revisions.find(r => r.revision === 'w-1'), {revision: 'w-1', total: 3, received: [1, 2, 3], complete: true});
  assert.equal(svc.directory.isMember('oaks', 'root', 'oak'), false);
});

test('归并片段未收齐时不把缺席当作删除', () => {
  const svc = makeService();
  svc.directory.loadInitial('willow', {users: ['ivy', 'fern'], groups: {root: ['Group:a', 'Group:b'], a: ['User:ivy'], b: ['User:fern']}});
  // 波次共两片，只到第一片
  svc.directory.applyUpdate({org: 'willow', seq: 1, revision: 'w-2', part: 1, total: 2, group: 'a2', op: 'add', member: 'User:ivy'});
  assert.equal(svc.directory.isMember('willow', 'root', 'fern'), true); // fern 未在片段出现，不代表被移除
  assert.equal(svc.directory.isMember('willow', 'root', 'ivy'), true);
  const st = svc.directory.status('willow');
  assert.deepEqual(st.revisions[0], {revision: 'w-2', total: 2, received: [1], complete: false});
});

test('小组关系环不能自我证成，有独立依据的委任仍然可用', async () => {
  const svc = await seeded();
  // 种子数据末条把 root 挂进 next，形成 root <-> next 的环
  assert.equal(svc.directory.isMember('orchid', 'root', 'mei'), true);  // root→direct→mei，与环无关
  assert.equal(svc.directory.isMember('orchid', 'root', 'wen'), false); // 环不会把 wen 带进 root
  assert.equal(svc.directory.isMember('orchid', 'next', 'mei'), true);  // next 直接含 mei
  assert.equal(svc.directory.isMember('orchid', 'next', 'wen'), false);

  // 纯环（a<->b，无任何人员）不能证成任何成员身份
  svc.directory.loadInitial('loop', {users: ['u1'], groups: {a: ['Group:b'], b: ['Group:a']}});
  svc.workshops.createSession('s2', ['lamp']);
  svc.workshops.addRecognition('s2', {org: 'loop', root: 'a', experiments: ['lamp']});
  svc.workshops.appoint('s2', {org: 'loop', user: 'u1', experiments: ['lamp'], seq: 1});
  assert.equal(svc.workshops.coverage('s2', 'loop', 'u1').lamp.reason, 'not-a-member');
  svc.directory.applyUpdate({org: 'loop', seq: 1, revision: 'l-1', part: 1, total: 1, group: 'b', op: 'add', member: 'User:u1'});
  assert.equal(svc.workshops.coverage('s2', 'loop', 'u1').lamp.ok, true); // 有了可证成的成员身份才扩大
});

test('同一人员被两家组织排进同一场次：身份不合并、资格不外借', async () => {
  const svc = await seeded();
  const orchidMei = svc.scope(login(svc, 'orchid', 'mei'), 'science-11');
  const pinesMei = svc.scope(login(svc, 'pines', 'mei'), 'science-11');

  assert.equal(orchidMei.appointment.seq, 22); // 收窄后的委任
  assert.deepEqual(orchidMei.canStart, ['lamp']);
  assert.equal(orchidMei.coverage.magnet.reason, 'not-appointed');
  assert.equal(orchidMei.coverage.mirror.reason, 'not-appointed');

  assert.equal(pinesMei.appointment.seq, 21);
  assert.equal(pinesMei.coverage.mirror.reason, 'not-a-member'); // pines 已把 team 移出 root
  assert.equal(pinesMei.coverage.magnet.reason, 'not-a-member');
  assert.equal(pinesMei.coverage.lamp.reason, 'not-appointed');
  assert.equal(pinesMei.canStart.length, 0); // orchid 对 lamp/magnet 的认可借不到 pines 的委任上
});

test('同一轮里培训组补齐与委任收窄同时到达时按实际交集判定', () => {
  const svc = makeService();
  svc.directory.loadInitial('orchid', {users: ['mei'], groups: {root: ['Group:team'], team: ['User:mei']}});
  svc.workshops.createSession('s3', ['lamp', 'magnet']);
  svc.workshops.addRecognition('s3', {org: 'orchid', root: 'root', experiments: ['lamp', 'magnet']});
  svc.workshops.appoint('s3', {org: 'orchid', user: 'mei', experiments: ['lamp', 'magnet'], seq: 1});

  // 同一轮：目录拆分完成（team 换下、next 挂上、人员入新组）+ 馆点把委任收窄到 lamp
  svc.directory.applyUpdate({org: 'orchid', seq: 1, revision: 'o-7', part: 1, total: 2, group: 'root', op: 'remove', member: 'Group:team'});
  svc.directory.applyUpdate({org: 'orchid', seq: 2, revision: 'o-7', part: 2, total: 2, group: 'root', op: 'add', member: 'Group:next'});
  svc.directory.applyUpdate({org: 'orchid', seq: 3, revision: 'o-8', part: 1, total: 1, group: 'next', op: 'add', member: 'User:mei'});
  svc.workshops.appoint('s3', {org: 'orchid', user: 'mei', experiments: ['lamp'], seq: 2});

  const scope = svc.scope({org: 'orchid', user: 'mei', roles: ['instructor']}, 's3');
  assert.deepEqual(scope.canStart, ['lamp']); // 认可与成员身份都覆盖 magnet，但委任已收窄
  assert.equal(scope.coverage.magnet.reason, 'not-appointed');
});

test('迟到的目录重复与旧委任不能重开已定安排', async () => {
  const svc = await seeded();
  const mei = login(svc, 'orchid', 'mei');
  const before = svc.workshops.explain('science-11').arrangements.length;

  const blocked = svc.release(mei, 'science-11');
  assert.equal(blocked.status, 'blocked');
  assert.deepEqual(blocked.missing, [
    {experiment: 'magnet', reason: 'not-appointed'},
    {experiment: 'mirror', reason: 'not-appointed'},
  ]);

  // 目录通知重复到达：去重，不产生任何变化
  const dup = svc.directory.applyUpdate({org: 'orchid', seq: 10, revision: 'orchid-7', part: 1, total: 3, group: 'root', op: 'remove', member: 'Group:team'});
  assert.equal(dup.status, 'duplicate');
  // 旧序号的委任迟到：记为 stale，不能重新撑开已收窄的范围
  const stale = svc.workshops.appoint('science-11', {org: 'orchid', user: 'mei', experiments: ['lamp', 'magnet', 'mirror'], seq: 20});
  assert.equal(stale.status, 'stale');

  const after = svc.workshops.explain('science-11');
  assert.equal(after.arrangements.length, before + 1); // 只有显式请求才会新增安排
  assert.equal(svc.scope(mei, 'science-11').appointment.seq, 22);
  assert.equal(svc.release(mei, 'science-11').status, 'blocked'); // 结论没有被重复通知改变
});

test('同序号不同内容的目录通知记为冲突且先到为准', () => {
  const svc = makeService();
  svc.directory.loadInitial('o', {users: ['u'], groups: {g: []}});
  svc.directory.applyUpdate({org: 'o', seq: 1, revision: 'r1', part: 1, total: 1, group: 'g', op: 'add', member: 'User:u'});
  const c = svc.directory.applyUpdate({org: 'o', seq: 1, revision: 'r1', part: 1, total: 1, group: 'g', op: 'remove', member: 'User:u'});
  assert.equal(c.status, 'conflict');
  assert.equal(svc.directory.isMember('o', 'g', 'u'), true);
  assert.equal(svc.directory.status('o').conflicts.length, 1);
});

test('已开始的实验可由原身份报告，接手需要当前资格，报告归属不转移', async () => {
  const svc = await seeded();
  const pinesMei = login(svc, 'pines', 'mei');

  // mirror 已由 pines:mei 开始；其资格已失效，但仍可用原身份报告停在什么环节
  const rep = svc.report(pinesMei, 'science-11', 'mirror', {stage: '透镜校准完成', ref: 'lesson-2-r2'});
  assert.equal(rep.status, 'reported');
  // 但新的实操需要当前资格
  assert.throws(() => svc.prepare(pinesMei, 'science-11', 'mirror'), /不能解锁/);
  assert.throws(() => svc.start(pinesMei, 'science-11', 'magnet'), /受认可小组/);

  // orchid 的 wen 具备 mirror 的当前资格（other 组获街道认可），接手该实验
  svc.workshops.appoint('science-11', {org: 'orchid', user: 'wen', experiments: ['mirror'], seq: 30});
  const wen = login(svc, 'orchid', 'wen');
  const take = svc.start(wen, 'science-11', 'mirror');
  assert.equal(take.status, 'taken-over');

  // 原身份不再是负责人，不能再报；已提交的报告仍归 pines:mei，不归接班人
  assert.throws(() => svc.report(pinesMei, 'science-11', 'mirror', {stage: '收尾'}), /其他身份负责/);
  const ex = svc.explain(login(svc, 'venue', 'bao'), 'science-11');
  assert.deepEqual(ex.holders.mirror.org, 'orchid');
  assert.deepEqual(ex.reports.map(r => `${r.org}:${r.user}`), ['pines:mei']);
});

test('发布全场次方案要求同一次有效委任覆盖整套实验', async () => {
  const svc = await seeded();
  const mei = login(svc, 'orchid', 'mei');
  assert.equal(svc.release(mei, 'science-11').status, 'blocked'); // 委任只有 lamp

  svc.workshops.appoint('science-11', {org: 'orchid', user: 'mei', experiments: ['lamp', 'magnet', 'mirror'], seq: 40});
  let r = svc.release(mei, 'science-11');
  assert.equal(r.status, 'blocked');
  assert.deepEqual(r.missing, [{experiment: 'mirror', reason: 'not-a-member'}]); // mirror 的认可在 other 组，mei 不在其中

  svc.workshops.addRecognition('science-11', {org: 'orchid', root: 'root', experiments: ['mirror']});
  r = svc.release(mei, 'science-11');
  assert.equal(r.status, 'released');
  assert.equal(r.appointmentSeq, 40);
});

test('解释接口按角色裁剪，且不暴露任何小组名单', async () => {
  const svc = await seeded();
  const full = svc.explain(login(svc, 'venue', 'bao'), 'science-11');
  assert.equal(full.appointments.length, 2);

  const adminView = svc.explain(login(svc, 'orchid', 'admin'), 'science-11');
  assert.equal(adminView.appointments.length, 1);
  assert.equal(adminView.appointments[0].org, 'orchid');

  const selfView = svc.explain(login(svc, 'pines', 'mei'), 'science-11');
  assert.equal(selfView.appointments.length, 1);
  assert.equal(selfView.appointments[0].org, 'pines');

  for (const view of [full, adminView, selfView]) {
    const json = JSON.stringify(view);
    assert.ok(!json.includes('User:') && !json.includes('Group:'), '视图不得包含小组成员引用');
    assert.ok(!json.includes('"wen"'), '视图不得带出未涉入的其他组织人员');
  }

  // 组织管理员只能看本组织的同步进度
  assert.throws(() => svc.directoryStatus(login(svc, 'orchid', 'admin'), 'pines'), /只能查看本组织/);
  const st = svc.directoryStatus(login(svc, 'orchid', 'admin'), 'orchid');
  assert.deepEqual(st.appliedSeqs, [10, 11, 12, 13]);
  assert.ok(!JSON.stringify(st).includes('User:'));
});

test('登录入口按组织内身份发证，联系方式不是身份', () => {
  const svc = makeService();
  svc.directory.loadInitial('orchid', {users: ['mei'], groups: {}});
  const a = svc.login({org: 'orchid', user: 'mei'});
  assert.deepEqual(a.principal.roles, ['instructor']);
  // 同一个用户标识在另一个组织里没有目录登记，就不是那里的讲师
  assert.throws(() => svc.login({org: 'pines', user: 'mei'}), /未知身份/);
  assert.throws(() => svc.login({org: 'orchid', user: 'nobody'}), /未知身份/);

  const lib = svc.login({org: 'venue', user: 'bao'});
  assert.ok(lib.principal.roles.includes('librarian'));
  const round = svc.authenticate(a.token);
  assert.equal(round.user, 'mei');
  assert.throws(() => svc.authenticate(a.token.replace(/.$/, c => (c === 'A' ? 'B' : 'A'))), /凭证/);
});

test('目录接入与同步进度的角色约束', async () => {
  const svc = await seeded();
  const instructor = login(svc, 'orchid', 'mei');
  const mk = (org, seq) => ({org, seq, revision: 'x', part: 1, total: 1, group: 'root', op: 'add', member: 'User:x'});
  assert.throws(() => svc.ingestDirectory(instructor, [mk('orchid', 99)]), /只能推送本组织/);
  assert.throws(() => svc.ingestDirectory(login(svc, 'orchid', 'admin'), [mk('pines', 99)]), /只能推送本组织/);

  const sync = login(svc, 'gateway', 'scim');
  const res = svc.ingestDirectory(sync, [mk('pines', 91)]);
  assert.equal(res.results[0].status, 'applied');
  assert.deepEqual(res.status.pines.appliedSeqs, [90, 91]);
});
