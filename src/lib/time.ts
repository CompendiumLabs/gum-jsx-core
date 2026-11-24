import { count_limit } from './checks'
import { freeze_owned } from './immutable'

type TimeValue = number | string | Date
type TimeUnit = 'millisecond' | 'second' | 'minute' | 'hour' | 'day' | 'week' | 'month' | 'year'
type TimeLimit = readonly [TimeValue, TimeValue]
type Interval = Readonly<{
  duration: number
  index: (value: number) => number
  value: (index: number) => number
}>

const day = 86400000, max_time = 8640000000000000
const months = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December']
const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

// Parse a deliberately small ISO grammar, checking fields before accepting rollover.
function parse_time(value: string): number {
  const match = /^(\d{4}|[+-]\d{6})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?Z?)?$/.exec(value)
  if (!match || match[1] === '-000000') throw new RangeError('Invalid ISO date/time')
  const [, year, month, date, hour = '0', minute = '0', second = '0', fraction = '0'] = match
  const fields = [+year, +month - 1, +date, +hour, +minute, +second, +fraction.padEnd(3, '0')]
  const result = new Date(0)
  result.setUTCFullYear(fields[0], fields[1], fields[2])
  result.setUTCHours(fields[3], fields[4], fields[5], fields[6])
  const actual = [result.getUTCFullYear(), result.getUTCMonth(), result.getUTCDate(),
    result.getUTCHours(), result.getUTCMinutes(), result.getUTCSeconds(), result.getUTCMilliseconds()]
  if (fields.some((field, i) => field !== actual[i])) throw new RangeError('Invalid ISO date/time')
  return result.getTime()
}

// Numeric timestamps are milliseconds; bare strings use the same calendar as Z strings.
function timestamp(value: TimeValue): number {
  const result = typeof value === 'string' ? parse_time(value)
    : value instanceof Date ? value.getTime() : value
  if (typeof result !== 'number') throw new TypeError('Time value must be a number, ISO string, or Date')
  if (!Number.isFinite(result) || Math.abs(result) > max_time) {
    throw new RangeError('Timestamp must be finite and within the JavaScript Date range')
  }
  return result
}

// Fixed units share epoch alignment; weeks use the first Monday after the epoch.
function fixed_interval(duration: number, origin = 0): Interval {
  return { duration, index: value => Math.floor((value - origin) / duration),
    value: index => origin + index * duration }
}

// Full-year setters preserve years 0–99 and let month indices cross year boundaries.
function calendar_time(year: number, month = 0): number {
  const date = new Date(0)
  date.setUTCFullYear(year, month, 1)
  return date.getTime()
}

// Calendar fields use the containing millisecond, including just before the epoch.
function calendar_date(value: number): Date {
  return new Date(Math.floor(value))
}

const intervals: Record<TimeUnit, Interval> = {
  millisecond: fixed_interval(1), second: fixed_interval(1000), minute: fixed_interval(60000),
  hour: fixed_interval(3600000), day: fixed_interval(day), week: fixed_interval(7 * day, 4 * day),
  month: {
    duration: 365.2425 * day / 12,
    index: value => {
      const date = calendar_date(value)
      return date.getUTCFullYear() * 12 + date.getUTCMonth()
    },
    value: index => calendar_time(0, index),
  },
  year: { duration: 365.2425 * day, index: value => calendar_date(value).getUTCFullYear(), value: calendar_time },
}

// Generate indexed boundaries so month lengths and reversed ranges cannot accumulate drift.
function time_values(start: number, stop: number, unit: TimeUnit, step: number,
  inclusive: boolean, max: number): readonly number[] {
  if (!Object.hasOwn(intervals, unit)) throw new RangeError(`Unknown time unit: ${unit}`)
  if (!Number.isSafeInteger(step) || step === 0) throw new RangeError('Time step must be a nonzero safe integer')
  const interval = intervals[unit], size = Math.abs(step), forward = step > 0
  if (forward ? start > stop : start < stop) return freeze_owned([])

  // Align the first boundary in the requested direction, including an aligned start.
  let index = Math.floor(interval.index(start) / size) * size
  const first = interval.value(index)
  if (forward ? !Number.isFinite(first) || first < start : first > start) index += step
  const result: number[] = []
  for (;; index += step) {
    const value = interval.value(index)
    if (!Number.isFinite(value) || Math.abs(value) > max_time) break
    if (forward ? value > stop : value < stop) break
    if (!inclusive && value === stop) break
    count_limit(result.length + 1, 'Time range length', max)
    result.push(value)
  }
  return freeze_owned(result)
}

// Stop is excluded, and a negative step generates descending calendar boundaries.
function time_range(start: TimeValue, stop: TimeValue, unit: TimeUnit, step = 1): readonly number[] {
  return time_values(timestamp(start), timestamp(stop), unit, step, false, 100000)
}

// Use 1/2/5 intervals for subsecond scales and for spans longer than a year.
function nice_step(value: number): number {
  const power = 10 ** Math.floor(Math.log10(value)), error = value / power
  return Math.max(1, power * (error >= Math.sqrt(50) ? 10
    : error >= Math.sqrt(10) ? 5 : error >= Math.sqrt(2) ? 2 : 1))
}

const tick_intervals: readonly (readonly [TimeUnit, number])[] = [
  ['second', 1], ['second', 5], ['second', 15], ['second', 30],
  ['minute', 1], ['minute', 5], ['minute', 15], ['minute', 30],
  ['hour', 1], ['hour', 3], ['hour', 6], ['hour', 12],
  ['day', 1], ['day', 2], ['week', 1], ['month', 1], ['month', 3], ['month', 6], ['year', 1],
]

// Counts are targets: select readable intervals, then include aligned domain endpoints.
function time_ticks(limit: TimeLimit, count = 5): readonly number[] {
  if (!Array.isArray(limit) || limit.length !== 2) throw new RangeError('Time limits need two endpoints')
  const start = timestamp(limit[0]), stop = timestamp(limit[1])
  count_limit(count, 'Time tick count', 10000)
  if (!count) return freeze_owned([])
  if (count === 1 || start === stop) return freeze_owned([start + (stop - start) / 2])
  const raw = Math.abs(stop - start) / (count - 1)
  let unit: TimeUnit, step: number

  // Nominal durations only choose the interval; actual boundaries use calendar arithmetic.
  if (raw < 1000) { unit = 'millisecond'; step = nice_step(raw); }
  else if (raw > intervals.year.duration) { unit = 'year'; step = nice_step(raw / intervals.year.duration); }
  else {
    const distance = ([name, n]: readonly [TimeUnit, number]) =>
      Math.abs(Math.log(intervals[name].duration * n / raw))
    const chosen = tick_intervals.reduce((best, candidate) =>
      distance(candidate) < distance(best) ? candidate : best)
    unit = chosen[0]; step = chosen[1]
  }
  return time_values(start, stop, unit, start > stop ? -step : step, true, 10000)
}

// Format deterministic English labels with a compact strftime-style token set.
function format_time(value: TimeValue, pattern = '%Y-%m-%d'): string {
  const date = calendar_date(timestamp(value))
  const [date_text, clock_text] = date.toISOString().split('T')
  const pad = (n: number, width = 2) => String(n).padStart(width, '0')
  const month = months[date.getUTCMonth()], weekday = weekdays[date.getUTCDay()]
  const tokens: Record<string, string> = {
    Y: date_text.slice(0, -6), y: pad((date.getUTCFullYear() % 100 + 100) % 100),
    m: pad(date.getUTCMonth() + 1), b: month.slice(0, 3), B: month, d: pad(date.getUTCDate()),
    a: weekday.slice(0, 3), A: weekday, H: pad(date.getUTCHours()), M: pad(date.getUTCMinutes()),
    S: pad(date.getUTCSeconds()), L: pad(date.getUTCMilliseconds(), 3),
    F: date_text, T: clock_text.slice(0, 8), '%': '%',
  }
  if (typeof pattern !== 'string') throw new TypeError('Time format must be a string')
  return pattern.replace(/%([\s\S]|$)/g, (_, token: string) => {
    if (!Object.hasOwn(tokens, token)) throw new RangeError(`Unknown time format token: %${token}`)
    return tokens[token]
  })
}

export { timestamp, time_range, time_ticks, format_time }
export type { TimeValue, TimeUnit, TimeLimit }
