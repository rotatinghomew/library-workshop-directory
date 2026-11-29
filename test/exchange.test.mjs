import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash, createPublicKey, verify, scryptSync, X509Certificate} from 'node:crypto';
import {readSource} from '../support/sources.mjs';

test('目录包含相同局部编号和不同来源的修订', async () => {
  const {initial, updates} = await readSource('directory');
  assert(initial.orchid.users.includes('mei') && initial.pines.users.includes('mei'));
  assert.equal(updates[0].group, updates[1].group);
  assert.notEqual(updates[0].org, updates[1].org);
  assert(updates[2].part > updates[3].part);
  assert.equal(initial.orchid.groups.direct[0], initial.orchid.groups.team[0]);
});
test('课程和两家机构登记引用同一组实验', async () => {
  const {experiments, recognized, appointments, run} = await readSource('workshops');
  assert(recognized.every(r => r.experiments.every(e => experiments.includes(e))));
  assert(appointments.some(a => a.org === run[0].org && a.experiments.includes(run[0].experiment)));
  assert(appointments[2].experiments.length < appointments[0].experiments.length);
});
