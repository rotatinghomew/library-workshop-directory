// 场次与委任。
//
// 语义要点：
// - 委任属于 (场次, 组织, 人员)，seq 大的取代小的；迟到或重复的旧序号委任记为 stale，
//   不能重新撑开已经收窄的范围。
// - 有效资格 = 当前委任含该实验 ∧ 本组织的街道认可覆盖该实验 ∧ 人员当前在受认可的根组内。
//   认可只在本组织内查找，甲组织的培训资格不能借给乙组织的委任。
// - 运行事实只追加不修改：报告永远归属于提交时的身份，换组织后历史报告不归接班人。
// - 已开始的实验可由原身份报告停在什么环节；新的实操（解锁材料、开始/接手）需要当前资格。
// - release 面向整套实验，只有同一次有效委任能承担全部实验时才放行；
//   被拦下的安排只记录，不会因迟到的目录重复而自动重开。

import {invalid, notFound, denied} from './errors.mjs';

export const REASONS = {
  'not-appointed': '委任范围不含该实验',
  'no-recognition': '本组织没有覆盖该实验的培训认可',
  'not-a-member': '当前不在覆盖该实验的受认可小组内',
  'not-started': '实验尚未实际开始',
  'not-holder': '该实验当前由其他身份负责',
};

export class Workshops {
  constructor(directory, now = () => new Date().toISOString()) {
    this.directory = directory;
    this.now = now;
    this.sessions = new Map();
  }

  createSession(id, experiments) {
    if (typeof id !== 'string' || !id) throw invalid('场次需要 id');
    if (!Array.isArray(experiments) || experiments.length === 0 || !experiments.every(e => typeof e === 'string' && e)) {
      throw invalid('场次需要非空实验清单');
    }
    if (this.sessions.has(id)) throw invalid(`场次 ${id} 已存在`);
    const s = {
      id,
      experiments: [...new Set(experiments)],
      recognitions: [],      // 街道认可：{org, root, experiments, at}
      appointments: new Map(),// org:user -> 当前有效委任 {org, user, experiments, seq, at}
      appointmentLog: [],    // 全部委任到达记录（含 stale）
      run: [],               // 运行事实：start / report，只追加
      materials: [],         // 按实验解锁的材料：{experiment, org, user, at}
      arrangements: [],      // 安排决策记录（如 release 放行/拦下），只追加
      denials: [],           // 被拒操作记录，供回查说明原因
    };
    this.sessions.set(id, s);
    return {session: s.id, experiments: [...s.experiments]};
  }

  session(id) {
    const s = this.sessions.get(id);
    if (!s) throw notFound(`未知场次 ${id}`);
    return s;
  }

  requireExperiment(s, exp) {
    if (!s.experiments.includes(exp)) throw notFound(`场次 ${s.id} 没有实验 ${exp}`);
  }

  checkExperiments(s, experiments, {allowEmpty = false} = {}) {
    if (!Array.isArray(experiments) || (!allowEmpty && experiments.length === 0)) throw invalid('需要实验清单');
    for (const e of experiments) {
      if (typeof e !== 'string' || !s.experiments.includes(e)) throw invalid(`实验 ${e} 不在场次 ${s.id} 的计划内`);
    }
  }

  addRecognition(sessionId, rec) {
    const s = this.session(sessionId);
    if (!rec || typeof rec.org !== 'string' || !rec.org || typeof rec.root !== 'string' || !rec.root) {
      throw invalid('认可需要 org 与 root');
    }
    this.checkExperiments(s, rec.experiments);
    const entry = {org: rec.org, root: rec.root, experiments: [...new Set(rec.experiments)], at: this.now()};
    s.recognitions.push(entry);
    return entry;
  }

  appoint(sessionId, appt) {
    const s = this.session(sessionId);
    if (!appt || typeof appt.org !== 'string' || !appt.org || typeof appt.user !== 'string' || !appt.user) {
      throw invalid('委任需要 org 与 user');
    }
    this.checkExperiments(s, appt.experiments, {allowEmpty: true}); // 空清单即收回全部委任
    if (!Number.isInteger(appt.seq)) throw invalid('委任需要整数 seq');
    const key = `${appt.org}:${appt.user}`;
    const current = s.appointments.get(key);
    const entry = {org: appt.org, user: appt.user, experiments: [...new Set(appt.experiments)], seq: appt.seq, at: this.now()};
    if (current && current.seq >= appt.seq) {
      s.appointmentLog.push({...entry, status: 'stale'}); // 迟到/重复的旧序号不能覆盖新范围
      return {status: 'stale', current};
    }
    s.appointments.set(key, entry);
    s.appointmentLog.push({...entry, status: 'applied'});
    return {status: 'applied', current: entry};
  }

  // 单个实验的资格判定：委任 → 本组织认可 → 当前小组成员身份，逐级给出原因。
  check(s, appt, org, user, exp) {
    if (!appt || !appt.experiments.includes(exp)) return {ok: false, reason: 'not-appointed'};
    const recs = s.recognitions.filter(r => r.org === org && r.experiments.includes(exp));
    if (recs.length === 0) return {ok: false, reason: 'no-recognition'};
    const member = recs.some(r => this.directory.isMember(org, r.root, user));
    return member ? {ok: true} : {ok: false, reason: 'not-a-member'};
  }

  coverage(sessionId, org, user) {
    const s = this.session(sessionId);
    const appt = s.appointments.get(`${org}:${user}`) ?? null;
    return Object.fromEntries(s.experiments.map(exp => [exp, this.check(s, appt, org, user, exp)]));
  }

  holderOf(s, exp) {
    for (let i = s.run.length - 1; i >= 0; i--) {
      const f = s.run[i];
      if (f.experiment === exp && f.operation === 'start') {
        return {org: f.org, user: f.user, ref: f.ref ?? null, at: f.at};
      }
    }
    return null;
  }

  deny(s, kind, principal, experiment, reason) {
    s.denials.push({kind, experiment: experiment ?? null, org: principal.org, user: principal.user, reason, at: this.now()});
  }

  currentCoverage(s, principal, exp) {
    const appt = s.appointments.get(`${principal.org}:${principal.user}`) ?? null;
    return this.check(s, appt, principal.org, principal.user, exp);
  }

  // 按实验解锁课程材料。
  prepare(sessionId, principal, exp) {
    const s = this.session(sessionId);
    this.requireExperiment(s, exp);
    const cov = this.currentCoverage(s, principal, exp);
    if (!cov.ok) {
      this.deny(s, 'prepare', principal, exp, cov.reason);
      throw denied(`不能解锁 ${exp} 的课程材料：${REASONS[cov.reason]}`);
    }
    const existing = s.materials.find(m => m.experiment === exp && m.org === principal.org && m.user === principal.user);
    if (existing) return {...existing, status: 'already-unlocked'};
    const entry = {experiment: exp, org: principal.org, user: principal.user, at: this.now()};
    s.materials.push(entry);
    return {...entry, status: 'unlocked'};
  }

  // 开始实验；若已由其他身份负责，则以当前资格接手（原记录保留，归属不转移）。
  start(sessionId, principal, exp) {
    const s = this.session(sessionId);
    this.requireExperiment(s, exp);
    const cov = this.currentCoverage(s, principal, exp);
    if (!cov.ok) {
      this.deny(s, 'start', principal, exp, cov.reason);
      throw denied(`不能开始 ${exp}：${REASONS[cov.reason]}`);
    }
    const holder = this.holderOf(s, exp);
    if (holder && holder.org === principal.org && holder.user === principal.user) {
      return {status: 'already-started', holder};
    }
    s.run.push({operation: 'start', experiment: exp, org: principal.org, user: principal.user, ref: null, stage: null, at: this.now()});
    return {status: holder ? 'taken-over' : 'started', holder: {org: principal.org, user: principal.user}};
  }

  // 报告面向已实际开始的实验，且只能由当前负责身份提交——
  // 因此切换带班组织前，原身份仍能报告停在什么环节；一旦被接手则不能再报。
  report(sessionId, principal, exp, {stage = null, ref = null} = {}) {
    const s = this.session(sessionId);
    this.requireExperiment(s, exp);
    const holder = this.holderOf(s, exp);
    if (!holder) {
      this.deny(s, 'report', principal, exp, 'not-started');
      throw denied(`不能报告 ${exp}：${REASONS['not-started']}`);
    }
    if (holder.org !== principal.org || holder.user !== principal.user) {
      this.deny(s, 'report', principal, exp, 'not-holder');
      throw denied(`不能报告 ${exp}：${REASONS['not-holder']}（${holder.org}:${holder.user}）`);
    }
    const fact = {operation: 'report', experiment: exp, org: principal.org, user: principal.user, stage, ref, at: this.now()};
    s.run.push(fact);
    return {status: 'reported', fact};
  }

  // 发布全场次课程方案：同一次有效委任必须承担整套实验。
  release(sessionId, principal) {
    const s = this.session(sessionId);
    const appt = s.appointments.get(`${principal.org}:${principal.user}`) ?? null;
    const missing = [];
    for (const exp of s.experiments) {
      const cov = this.check(s, appt, principal.org, principal.user, exp);
      if (!cov.ok) missing.push({experiment: exp, reason: cov.reason});
    }
    const arrangement = {
      kind: 'release',
      session: sessionId,
      by: {org: principal.org, user: principal.user},
      appointmentSeq: appt?.seq ?? null,
      status: missing.length ? 'blocked' : 'released',
      missing,
      at: this.now(),
    };
    s.arrangements.push(arrangement);
    return arrangement;
  }

  // 灌入工作台保留的历史运行事实（旧组织开始或提交的实验）。
  recordFact(sessionId, fact) {
    const s = this.session(sessionId);
    if (!fact || (fact.operation !== 'start' && fact.operation !== 'report')) {
      throw invalid('运行事实的 operation 须为 start 或 report');
    }
    this.requireExperiment(s, fact.experiment);
    if (typeof fact.org !== 'string' || !fact.org || typeof fact.user !== 'string' || !fact.user) {
      throw invalid('运行事实需要 org 与 user');
    }
    s.run.push({
      operation: fact.operation,
      experiment: fact.experiment,
      org: fact.org,
      user: fact.user,
      ref: fact.ref ?? null,
      stage: fact.stage ?? null,
      at: fact.at ?? this.now(),
    });
  }

  releaseCandidates(s) {
    const out = [];
    for (const a of s.appointments.values()) {
      if (s.experiments.every(exp => this.check(s, a, a.org, a.user, exp).ok)) {
        out.push({org: a.org, user: a.user, seq: a.seq});
      }
    }
    return out;
  }

  // 完整回查视图：哪项实验由谁领取、哪些委任覆盖哪些实验、哪些安排被拦下及原因。
  // 只含身份与判定结果，不含任何小组名单。
  explain(sessionId) {
    const s = this.session(sessionId);
    return {
      session: s.id,
      experiments: [...s.experiments],
      holders: Object.fromEntries(s.experiments.map(exp => [exp, this.holderOf(s, exp)])),
      reports: s.run.filter(f => f.operation === 'report'),
      materials: [...s.materials],
      appointments: [...s.appointments.values()].map(a => ({
        org: a.org,
        user: a.user,
        seq: a.seq,
        experiments: [...a.experiments],
        coverage: Object.fromEntries(s.experiments.map(exp => [exp, this.check(s, a, a.org, a.user, exp)])),
      })),
      appointmentLog: [...s.appointmentLog],
      release: {feasible: this.releaseCandidates(s).length > 0, candidates: this.releaseCandidates(s)},
      arrangements: [...s.arrangements],
      denials: [...s.denials],
    };
  }
}
