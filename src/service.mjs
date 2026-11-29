// 服务门面：登录发证、角色鉴权、按角色裁剪回查视图。
//
// 角色：sync（目录同步网关）、librarian（书屋馆员）、street（街道）、
// org-admin（本组织管理员）、instructor（目录中登记的人员，即讲师）。
import {Directory, validateUpdate} from './directory.mjs';
import {Workshops} from './workshops.mjs';
import {signToken, verifyToken} from './tokens.mjs';
import {unauthorized, forbidden, invalid, notFound} from './errors.mjs';

const hasRole = (p, r) => p.roles.includes(r);
const requireRole = (p, r) => {
  if (!hasRole(p, r)) throw forbidden();
};

// 回查视图裁剪：只保留与谓词匹配的行；现场负责人与报告是回查必需的事实，保留。
// 任何视图都不含小组名单——目录侧从不向外输出成员列表。
function filterExplain(full, pred) {
  const appointments = full.appointments.filter(a => pred(a.org, a.user));
  const candidates = full.release.candidates.filter(c => pred(c.org, c.user));
  return {
    ...full,
    appointments,
    appointmentLog: full.appointmentLog.filter(a => pred(a.org, a.user)),
    materials: full.materials.filter(m => pred(m.org, m.user)),
    denials: full.denials.filter(d => pred(d.org, d.user)),
    release: {feasible: candidates.length > 0, candidates},
  };
}

export class Service {
  constructor({staff = {}, secret = 'dev-secret', now} = {}) {
    this.staff = {sync: [], librarians: [], street: [], orgAdmins: {}, ...staff};
    this.secret = secret;
    this.directory = new Directory();
    this.workshops = new Workshops(this.directory, now);
  }

  rolesFor(org, user) {
    const id = `${org}:${user}`;
    const roles = [];
    if (this.directory.hasUser(org, user)) roles.push('instructor');
    if (this.staff.librarians.includes(id)) roles.push('librarian');
    if (this.staff.street.includes(id)) roles.push('street');
    if (this.staff.sync.includes(id)) roles.push('sync');
    if ((this.staff.orgAdmins?.[org] ?? []).includes(user)) roles.push('org-admin');
    return roles;
  }

  // 登录入口：以 (org, user) 实际组织身份发证；同名人员在不同组织是不同身份。
  login({org, user} = {}) {
    if (typeof org !== 'string' || !org || typeof user !== 'string' || !user) {
      throw invalid('登录需要 org 与 user');
    }
    const roles = this.rolesFor(org, user);
    if (roles.length === 0) throw unauthorized('未知身份');
    const principal = {org, user, roles};
    return {token: signToken(principal, this.secret), principal};
  }

  authenticate(token) {
    const payload = verifyToken(token, this.secret);
    if (!payload) throw unauthorized();
    return {org: payload.org, user: payload.user, roles: payload.roles ?? []};
  }

  // 目录更新接入：网关可推任何来源，组织管理员只能推本组织。
  // 先整体校验再逐条归并；响应附带来源的同步进度。
  ingestDirectory(principal, body) {
    const updates = Array.isArray(body) ? body
      : Array.isArray(body?.updates) ? body.updates
      : body && typeof body === 'object' && 'org' in body ? [body]
      : null;
    if (!updates || updates.length === 0) throw invalid('需要至少一条目录更新');
    for (const u of updates) validateUpdate(u);
    const isSync = hasRole(principal, 'sync');
    for (const u of updates) {
      if (!isSync && !(hasRole(principal, 'org-admin') && u.org === principal.org)) {
        throw forbidden('只能推送本组织的目录更新');
      }
    }
    const results = updates.map(u => this.directory.applyUpdate(u));
    const orgs = [...new Set(updates.map(u => u.org))];
    const status = Object.fromEntries(orgs.map(o => [o, this.directory.status(o)]));
    return {results, status};
  }

  directoryStatus(principal, org) {
    if (typeof org !== 'string' || !org) throw invalid('需要 org 参数');
    const privileged = hasRole(principal, 'librarian') || hasRole(principal, 'street') || hasRole(principal, 'sync');
    if (!privileged && !(hasRole(principal, 'org-admin') && org === principal.org)) {
      throw forbidden('只能查看本组织的同步进度');
    }
    const st = this.directory.status(org);
    if (!st) throw notFound(`未知组织 ${org}`);
    return st;
  }

  createSession(principal, body) {
    requireRole(principal, 'librarian');
    return this.workshops.createSession(body?.session, body?.experiments);
  }

  listSessions(principal) {
    const all = [...this.workshops.sessions.values()];
    const visible = all.filter(s => {
      if (hasRole(principal, 'librarian') || hasRole(principal, 'street')) return true;
      if (hasRole(principal, 'org-admin')) {
        return s.recognitions.some(r => r.org === principal.org)
          || [...s.appointments.values()].some(a => a.org === principal.org);
      }
      return s.appointments.has(`${principal.org}:${principal.user}`);
    });
    return visible.map(s => ({session: s.id, experiments: [...s.experiments]}));
  }

  addRecognition(principal, sessionId, rec) {
    requireRole(principal, 'street');
    return this.workshops.addRecognition(sessionId, rec);
  }

  appoint(principal, sessionId, appt) {
    requireRole(principal, 'librarian');
    return this.workshops.appoint(sessionId, appt);
  }

  // 讲师查看当前身份可准备、实际带班和提交报告的范围。
  scope(principal, sessionId) {
    if (typeof sessionId !== 'string' || !sessionId) throw invalid('需要 session 参数');
    const s = this.workshops.session(sessionId);
    const appt = s.appointments.get(`${principal.org}:${principal.user}`) ?? null;
    const coverage = this.workshops.coverage(sessionId, principal.org, principal.user);
    const holding = s.experiments.filter(exp => {
      const h = this.workshops.holderOf(s, exp);
      return h && h.org === principal.org && h.user === principal.user;
    });
    const ok = s.experiments.filter(exp => coverage[exp].ok);
    return {
      identity: {org: principal.org, user: principal.user},
      session: sessionId,
      appointment: appt ? {seq: appt.seq, experiments: [...appt.experiments]} : null,
      coverage,
      canPrepare: ok,
      canStart: ok,
      canReport: holding, // 已开始的实验可由原负责身份报告进度
      holding,
    };
  }

  prepare(principal, sessionId, exp) {
    requireRole(principal, 'instructor');
    return this.workshops.prepare(sessionId, principal, exp);
  }

  start(principal, sessionId, exp) {
    requireRole(principal, 'instructor');
    return this.workshops.start(sessionId, principal, exp);
  }

  report(principal, sessionId, exp, payload = {}) {
    requireRole(principal, 'instructor');
    return this.workshops.report(sessionId, principal, exp, payload);
  }

  release(principal, sessionId) {
    requireRole(principal, 'instructor');
    return this.workshops.release(sessionId, principal);
  }

  explain(principal, sessionId) {
    const full = this.workshops.explain(sessionId);
    if (hasRole(principal, 'librarian') || hasRole(principal, 'street')) return full;
    if (hasRole(principal, 'org-admin')) return filterExplain(full, org => org === principal.org);
    return filterExplain(full, (org, user) => org === principal.org && user === principal.user);
  }
}
