// The app has no Node typings; only the offline runner imports these built-ins.
const assert = require('node:assert/strict') as {
  deepEqual(actual: unknown, expected: unknown): void;
  equal(actual: unknown, expected: unknown): void;
  ok(value: unknown, message?: string): void;
};
const { test } = require('node:test') as { test(name: string, fn: () => void): void };
import { parseWeekExpression, parseZfScheduleResponse } from '../../src/services/scheduleParser';
import { parseZfGradesResponse } from '../../src/services/gradeParser';
import { parseZfExamResponse } from '../../src/services/examParser';
import { computeScheduleDiff } from '../../src/services/scheduleDiff';

const row = { kcmc: '模拟课程', kch: 'K01', xqj: '1', jcs: '1-2', zcd: '1-2周', cdmc: 'A' };

test('sync parsers skip incomplete rows without discarding valid records', () => {
  assert.deepEqual(parseZfScheduleResponse({ kbList: [null, row] }).courses.map(c => c.code), ['K01']);
  assert.deepEqual(parseZfGradesResponse({ items: [null, row] }).map(g => g.courseCode), ['K01']);
  assert.deepEqual(parseZfExamResponse({ rows: [row, null] }).map(e => e.courseCode), ['K01']);
});

test('split rows merge by course code and slot without discarding similarly named courses', () => {
  const r = parseZfScheduleResponse({ kbList: [row, row, { ...row, kch: 'K02' }, { ...row, zcd: '5-7周(单)' }] });
  assert.deepEqual(r.courses.map(c => [c.code, c.weeks]), [['K01', [1, 2, 5, 7]], ['K02', [1, 2]]]);
  assert.deepEqual(r.warnings, []);
});

test('weeks and odd/even filters stay within the supported semester', () => {
  assert.deepEqual(parseWeekExpression('0-4周(单)，27-90周(双)，30周'), [1, 3, 28, 30]);
  assert.deepEqual(parseWeekExpression('33-60周'), []);
});

test('diff keeps occurrence counts, report ordering and first-candidate tie breaking', () => {
  const b = parseZfScheduleResponse({ kbList: [row] }).courses[0];
  const from = [b, { ...b }, { ...b, name: '旧课程 A' }, { ...b, name: '旧课程 B' }];
  const to = [b, { ...b, location: 'B' }, { ...b, location: 'C' }, { ...b, name: '新课程' }];
  const entries = computeScheduleDiff(from, to, '测试学期')!.entries;
  assert.deepEqual(entries.map(e => [e.kind, e.courseName, e.afterText]), [
    ['room_changed', b.name, 'B'],
    ['removed', '旧课程 A', undefined], ['removed', '旧课程 B', undefined],
    ['added', b.name, '周一 第1-2节 @C'], ['added', '新课程', '周一 第1-2节 @A'],
  ]);
  assert.deepEqual(computeScheduleDiff(from, [...from].reverse(), '测试学期'), null);
});

test('a separator in room/teacher text cannot hide an actual change', () => {
  const b = parseZfScheduleResponse({ kbList: [row] }).courses[0];
  const old = { ...b, location: 'A|B', teacher: 'C' };
  const next = { ...b, location: 'A', teacher: 'B|C' };
  assert.deepEqual(computeScheduleDiff([old], [next], '测试学期')?.entries.map(e => e.kind),
    ['room_changed', 'teacher_changed']);
});

test('unchanged-schedule comparison avoids re-reading each next signature per previous slot', () => {
  const b = parseZfScheduleResponse({ kbList: [row] }).courses[0];
  let reads = 0;
  const make = (i: number) => ({ ...b, code: String(i), get weeks() { reads++; return b.weeks; } });
  const prev = Array.from({length: 100}, (_,i) => make(i));
  const next = Array.from({length: 100}, (_,i) => make(i));
  assert.equal(computeScheduleDiff(prev, next, '测试学期'), null);
  assert.ok(reads <= 6 * prev.length, 'unchanged-schedule week accesses should be linear');
});
