// 目录：按来源组织分别维护人员与小组关系。
//
// 语义要点：
// - 每个来源的 seq 单调递增；乱序到达的通知按 seq 归并，重复通知去重，
//   同序号不同内容记为冲突且先到为准。
// - remove 是明确撤权，收到即生效，不等整批归并到齐。
// - 归并波次（revision + part/total）只用于汇报同步进度；
//   未收到的片段不产生任何"已删除"的推断。
// - 小组成员按"从根组可达"计算，visited 集合保证关系环既不能自我证成，
//   也不会把权限扩大给环外人员。

import {invalid} from './errors.mjs';

const MEMBER = /^(User|Group):(.+)$/;

export function validateUpdate(u) {
  if (!u || typeof u !== 'object') throw invalid('目录更新必须是对象');
  if (typeof u.org !== 'string' || !u.org) throw invalid('目录更新需要 org');
  if (!Number.isInteger(u.seq) || u.seq < 0) throw invalid('目录更新需要非负整数 seq');
  if (typeof u.revision !== 'string' || !u.revision) throw invalid('目录更新需要 revision');
  if (!Number.isInteger(u.part) || !Number.isInteger(u.total) || u.part < 1 || u.part > u.total) {
    throw invalid('目录更新的 part/total 不合法');
  }
  if (typeof u.group !== 'string' || !u.group) throw invalid('目录更新需要 group');
  if (u.op !== 'add' && u.op !== 'remove') throw invalid('目录更新的 op 须为 add 或 remove');
  if (typeof u.member !== 'string' || !MEMBER.test(u.member)) throw invalid('member 须为 User:… 或 Group:…');
}

const sameUpdate = (a, b) =>
  a.org === b.org && a.revision === b.revision && a.part === b.part && a.total === b.total &&
  a.group === b.group && a.op === b.op && a.member === b.member;

export class Directory {
  constructor() {
    this.orgs = new Map();
  }

  ensureOrg(org) {
    let o = this.orgs.get(org);
    if (!o) {
      o = {
        initialUsers: new Set(),
        initialGroups: new Map(),
        users: new Set(),
        groups: new Map(),
        updates: new Map(),   // seq -> 已去重的通知
        conflicts: [],        // 同 seq 不同内容的冲突通知
        revisions: new Map(), // revision -> {total, parts:Set}
      };
      this.orgs.set(org, o);
    }
    return o;
  }

  loadInitial(org, snapshot) {
    const o = this.ensureOrg(org);
    for (const u of snapshot.users ?? []) o.initialUsers.add(u);
    for (const [g, members] of Object.entries(snapshot.groups ?? {})) {
      o.initialGroups.set(g, new Set(members));
    }
    this.refold(org);
  }

  applyUpdate(u) {
    validateUpdate(u);
    const o = this.ensureOrg(u.org);
    const prior = o.updates.get(u.seq);
    if (prior) {
      if (sameUpdate(prior, u)) return {org: u.org, seq: u.seq, status: 'duplicate'};
      o.conflicts.push(u);
      return {org: u.org, seq: u.seq, status: 'conflict'};
    }
    o.updates.set(u.seq, u);
    const rev = o.revisions.get(u.revision) ?? {total: u.total, parts: new Set()};
    rev.total = u.total;
    rev.parts.add(u.part);
    o.revisions.set(u.revision, rev);
    this.refold(u.org);
    return {org: u.org, seq: u.seq, status: 'applied'};
  }

  // 以初始快照为底，按 seq 升序重放该来源的全部通知。
  // 乱序到达因此天然收敛；重复通知在进入这里之前已被去重。
  refold(org) {
    const o = this.ensureOrg(org);
    const users = new Set(o.initialUsers);
    const groups = new Map();
    for (const [g, members] of o.initialGroups) groups.set(g, new Set(members));
    const ordered = [...o.updates.values()].sort((a, b) => a.seq - b.seq);
    for (const u of ordered) {
      const members = groups.get(u.group) ?? new Set();
      if (u.op === 'add') members.add(u.member);
      else members.delete(u.member);
      groups.set(u.group, members);
      const m = MEMBER.exec(u.member);
      if (m) users.add(m[2]); // 出现过的人员登记为已知用户（撤权同样证明其存在过）
    }
    o.users = users;
    o.groups = groups;
  }

  hasUser(org, user) {
    return this.orgs.get(org)?.users.has(user) ?? false;
  }

  // user 是否在 org 的 root 组内：从根组出发可达即成员。
  // visited 集合让环上的关系无法被无限展开，环外的用户也不会被带进来。
  isMember(org, root, user) {
    const o = this.orgs.get(org);
    if (!o) return false;
    const target = `User:${user}`;
    const seen = new Set();
    const queue = [root];
    while (queue.length) {
      const g = queue.shift();
      if (seen.has(g)) continue;
      seen.add(g);
      for (const m of o.groups.get(g) ?? []) {
        if (m === target) return true;
        if (m.startsWith('Group:')) queue.push(m.slice('Group:'.length));
      }
    }
    return false;
  }

  // 同步进度：只含归并元数据，不含任何小组名单。
  status(org) {
    const o = this.orgs.get(org);
    if (!o) return null;
    return {
      org,
      appliedSeqs: [...o.updates.keys()].sort((a, b) => a - b),
      revisions: [...o.revisions.entries()].map(([revision, r]) => ({
        revision,
        total: r.total,
        received: [...r.parts].sort((a, b) => a - b),
        complete: r.parts.size === r.total,
      })),
      conflicts: o.conflicts.map(c => ({seq: c.seq, revision: c.revision})),
      groupCount: o.groups.size,
      userCount: o.users.size,
    };
  }
}
