// 把交换资料（data/*.json）灌入服务：
// 目录初始快照 + 按到达顺序的更新；场次认可、按 seq 归并的委任、既有运行事实。
export function loadDirectoryExchange(service, doc) {
  for (const [org, snap] of Object.entries(doc.initial ?? {})) {
    service.directory.loadInitial(org, snap);
  }
  const results = [];
  for (const u of doc.updates ?? []) results.push(service.directory.applyUpdate(u));
  return results;
}

export function loadWorkshopsExchange(service, doc) {
  service.workshops.createSession(doc.session, doc.experiments);
  for (const r of doc.recognized ?? []) service.workshops.addRecognition(doc.session, r);
  const results = [];
  for (const a of [...(doc.appointments ?? [])].sort((x, y) => x.seq - y.seq)) {
    results.push(service.workshops.appoint(doc.session, a));
  }
  for (const f of doc.run ?? []) service.workshops.recordFact(doc.session, f);
  return results;
}
