import assert from 'node:assert/strict'
import { FREEZE_ENABLED, timestamp, time_range, time_ticks, format_time } from '../src/index'
import type { TimeUnit } from '../src/index'

const tests: Record<string, () => void> = {
  'timestamps parse strict ISO fields consistently and preserve caller values'() {
    const date = new Date('2024-02-29T12:34:56.789Z'), value = date.getTime()
    assert.equal(timestamp('2024-02-29T12:34:56.789'), value)
    assert.equal(timestamp('2024-02-29T12:34:56.789Z'), value)
    assert.equal(timestamp(date), value)
    assert.equal(timestamp(value), value)
    assert.equal(timestamp('1970-01-01'), 0)
    assert.equal(timestamp('1970-01-01T00:00:00.1'), 100)
    assert.equal(format_time(timestamp('0099-01-01')), '0099-01-01')
    assert.equal(date.getTime(), value)
    assert.ok(!Object.isFrozen(date))
    for (const invalid of ['2023-02-29', '2024-04-31', '2024-00-01', '2024-01-00',
      '2024-01-01T24:00', '2024-01-01T12:60', '2024-01-01T12:00:60',
      '01/02/2024', '2024-01', '2024-01-01T12:00+01:00', '2024-01-01junk']) {
      assert.throws(() => timestamp(invalid), /Invalid ISO/)
    }
    for (const invalid of [NaN, Infinity, 8640000000000001, new Date(NaN)]) {
      assert.throws(() => timestamp(invalid), /Timestamp/)
    }
  },

  'time ranges align calendar months, quarters, leap days, and Monday weeks'() {
    const months = time_range('2024-01-15', '2024-05-01', 'month')
    assert.deepEqual(months.map(value => format_time(value)), ['2024-02-01', '2024-03-01', '2024-04-01'])
    assert.equal((months[1] - months[0]) / 86400000, 29)
    assert.deepEqual(time_range('2023-12-15', '2024-08-01', 'month', 3).map(value => format_time(value)),
      ['2024-01-01', '2024-04-01', '2024-07-01'])
    assert.deepEqual(time_range('2024-02-28', '2024-03-02', 'day').map(value => format_time(value)),
      ['2024-02-28', '2024-02-29', '2024-03-01'])
    assert.deepEqual(time_range('2024-02-28', '2024-03-12', 'week').map(value => format_time(value)),
      ['2024-03-04', '2024-03-11'])
    assert.deepEqual(time_range('2024-03-01', '2024-01-01', 'month', -1).map(value => format_time(value)),
      ['2024-03-01', '2024-02-01'])
    assert.deepEqual(time_range('2024-03-15', '2024-01-15', 'month', -1).map(value => format_time(value)),
      ['2024-03-01', '2024-02-01'])
    assert.equal(Object.isFrozen(months), FREEZE_ENABLED)
  },

  'time ranges align clock boundaries, exclude stops, and bound generated work'() {
    const values = time_range('2026-01-01T23:47', '2026-01-02T00:31', 'minute', 15)
    assert.deepEqual(values.map(value => format_time(value, '%F %H:%M')),
      ['2026-01-02 00:00', '2026-01-02 00:15', '2026-01-02 00:30'])
    assert.deepEqual(time_range(10, 0, 'millisecond', -3), [9, 6, 3])
    assert.deepEqual(time_range(-3, 3, 'millisecond', 2), [-2, 0, 2])
    assert.deepEqual(time_range(1, 0, 'day'), [])
    assert.deepEqual(time_range(0, 0, 'day'), [])
    for (const step of [0, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      assert.throws(() => time_range(0, 1, 'day', step), /step/)
    }
    assert.throws(() => time_range(0, 1, 'fortnight' as TimeUnit), /unit/)
    assert.throws(() => time_range(0, 100001, 'millisecond'), /range length/)
  },

  'time ticks select readable intervals and preserve directed inclusive limits'() {
    const start = timestamp('2026-01-01'), stop = timestamp('2026-07-01')
    const months = time_ticks([start, stop], 7)
    assert.deepEqual(months.map(value => format_time(value, '%b')), ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul'])
    assert.deepEqual(time_ticks([stop, start], 7), [...months].reverse())
    assert.deepEqual(time_ticks([0, 1000], 5), [0, 200, 400, 600, 800, 1000])
    assert.deepEqual(time_ticks(['2026-01-01T08:00', '2026-01-01T09:00'], 5)
      .map(value => format_time(value, '%H:%M')), ['08:00', '08:15', '08:30', '08:45', '09:00'])
    assert.deepEqual(time_ticks(['2001-01-01', '2024-12-31'], 6).map(value => format_time(value, '%Y')),
      ['2005', '2010', '2015', '2020'])
    assert.deepEqual(time_ticks([0, 10], 0), [])
    assert.deepEqual(time_ticks([0, 10], 1), [5])
    assert.deepEqual(time_ticks([10, 10]), [10])
    assert.equal(Object.isFrozen(months), FREEZE_ENABLED)
    for (const count of [-1, 1.5, NaN, 10001]) assert.throws(() => time_ticks([0, 10], count), /count/)
  },

  'time formatting supplies deterministic date and clock labels with literal percent escapes'() {
    const value = '2024-02-29T13:04:05.006'
    assert.equal(format_time(value), '2024-02-29')
    assert.equal(format_time(value, '%Y %y %m %b %B %d %a %A'), '2024 24 02 Feb February 29 Thu Thursday')
    assert.equal(format_time(value, '%H:%M:%S.%L | %F %T | %%'), '13:04:05.006 | 2024-02-29 13:04:05 | %')
    assert.equal(format_time('0000-02-29', '%Y'), '0000')
    assert.equal(format_time('-000001-01-01', '%Y'), '-000001')
    assert.throws(() => format_time(value, '%Q'), /token/)
    assert.throws(() => format_time(value, '%'), /token/)
  },
}

for (const [name, test] of Object.entries(tests)) { test(); console.log(`ok - ${name}`); }
console.log(`${Object.keys(tests).length} date/time checks passed.`)
